// What every scenario shares: an API with faults enabled, a client, and the timeline.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { analyzeDocument, renderSdk, writeSdk } from "@mini/generator";
import { createApp, createStore, loadSeedCredentials, type FaultInput, type Store } from "@mini/payment-api";
import { PaymentClient, type PaymentClientConfig, type SdkEvent } from "payment-sdk";
import { parse } from "yaml";

const credentials = loadSeedCredentials();
export const apiKey = (id: string) => credentials.apiKeys.find((key) => key.id === id)!.key;
export const oauthClient = (id: string) => {
  const client = credentials.clients.find((candidate) => candidate.id === id)!;
  return { clientId: client.id, clientSecret: client.secret };
};

/** The API in this process, on a random port, with fault injection enabled. */
export async function startApi(options: Parameters<typeof createApp>[0] = {}) {
  const store = options.store ?? createStore();
  const server = createApp({ faultsEnabled: true, ...options, store }).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    store,
    baseUrl,
    /** Queues a fault through the control endpoint, as you would with cURL. */
    async inject(fault: FaultInput) {
      const response = await fetch(`${baseUrl}/__faults`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(fault),
      });
      assert.equal(response.status, 201, await response.text());
      console.log(`fault queued: ${JSON.stringify(fault)}`);
    },
    close() {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** A client with the full-access API key, so a timeline shows no token requests. */
export const createClient = (baseUrl: string, config: PaymentClientConfig = {}) =>
  new PaymentClient({ baseUrl, auth: { apiKeyAuth: { apiKey: apiKey("full") } }, ...config });

export const newPayment = (store: Store) => ({ customerId: store.customers[0]!.id, amount: 5000, currency: "EUR" });

/** Collects lifecycle events and prints them. */
export function recorder() {
  const events: SdkEvent[] = [];
  const of = <Type extends SdkEvent["type"]>(type: Type) =>
    events.filter((event): event is Extract<SdkEvent, { type: Type }> => event.type === type);
  return {
    events,
    onEvent: (event: SdkEvent) => void events.push(event),
    of,
    attempts: () => of("attempt.start").length,
    /** Prints everything recorded since the last print, then forgets it. */
    print() {
      console.log(timeline(events.splice(0)));
    },
  };
}

/** One block per call, with times relative to its first event. */
export function timeline(events: SdkEvent[]): string {
  const calls = new Map<string, SdkEvent[]>();
  for (const event of events) calls.set(event.callId, [...(calls.get(event.callId) ?? []), event]);
  return [...calls.values()]
    .map((call) => {
      const start = call[0]!.t;
      const lines = call.map(({ type, t, callId: _, ...details }) => {
        const text = Object.entries(details)
          .map(([key, value]) => `${key}=${value}`)
          .join(" ");
        return `    +${String(t - start).padStart(4)} ms  ${type.padEnd(18)} ${text}`.trimEnd();
      });
      return lines.join("\n");
    })
    .join("\n\n");
}

/** Asserts that a call fails with the given error class, prints it and returns it. */
export async function rejection<T extends Error>(call: Promise<unknown>, type: abstract new (...args: never[]) => T): Promise<T> {
  try {
    await call;
  } catch (error) {
    assert.ok(error instanceof type, `expected ${type.name}, got ${String(error)}`);
    console.log(`${error.name}: ${error.message}`);
    return error;
  }
  assert.fail(`expected ${type.name}, but the call succeeded`);
}

export const done = () => console.log("\nScenario behaved as expected.");

/** A fetch that records what actually went on the wire. */
export function recordingFetch() {
  const requests: { url: URL; method: string; headerNames: string[]; idempotencyKey: string | null; status?: number }[] = [];
  const fetchAndRecord: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const record: (typeof requests)[number] = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      headerNames: [...headers.keys()],
      idempotencyKey: headers.get("idempotency-key"),
    };
    requests.push(record);
    const response = await fetch(input, init);
    record.status = response.status;
    return response;
  };
  return { requests, fetch: fetchAndRecord };
}

const LAB = new URL("../../", import.meta.url);

/**
 * Generates and compiles an SDK from a deliberately altered copy of the spec, so that a
 * "wrong spec" experiment never edits the real one.
 */
export async function generateVariantSdk(name: string, alter: (document: any) => void): Promise<typeof import("payment-sdk")> {
  const document = parse(await readFile(new URL("../specs/payment-api.yaml", LAB), "utf8"));
  alter(document);
  const { api, diagnostics } = await analyzeDocument(document);
  if (!api) throw new Error(JSON.stringify(diagnostics));
  const directory = fileURLToPath(new URL(`.generated/${name}/`, LAB));
  await writeSdk(directory, renderSdk(api, { packageName: name }));
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  execFileSync(process.execPath, [tsc, "-p", directory], { stdio: "inherit" });
  return import(new URL(`.generated/${name}/dist/index.js`, LAB).href);
}
