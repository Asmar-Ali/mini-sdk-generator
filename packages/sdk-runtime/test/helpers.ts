import { afterEach, beforeEach, vi } from "vitest";
import { z } from "zod";
import { HttpClient, objectFor, schemaFactory, type ClientConfig, type RequestDescriptor, type SdkEvent, type SecurityScheme } from "../src/index.js";

export const thing = schemaFactory((mode) => objectFor(mode, { id: z.string() }));

export const get: RequestDescriptor = {
  operationId: "getThing",
  method: "GET",
  path: "/things/{id}",
  pathParams: { id: "1" },
  security: [],
  idempotent: "always",
  successStatus: 200,
  responseSchema: thing,
};
export const createWithKey: RequestDescriptor = {
  operationId: "createThing",
  method: "POST",
  path: "/things",
  body: { name: "thing" },
  security: [],
  idempotent: "with-key",
  successStatus: 201,
  responseSchema: thing,
};
export const createWithoutKey: RequestDescriptor = { ...createWithKey, idempotent: "never" };

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-request-id": "req-1", ...headers } });
export const ok = () => json({ id: "1" });
export const failure = (status: number, headers: Record<string, string> = {}) =>
  json({ error: { type: "some_type", message: "why" } }, status, headers);

/** Rejects the way Node's fetch does. */
export const networkError = (code: string, message = `connect ${code}`) =>
  new TypeError("fetch failed", { cause: Object.assign(new Error(message), { code }) });

/** "hang" never responds and rejects only when the request's signal aborts, like real fetch. */
export type Step = Response | Error | "hang" | ((url: string, init: RequestInit) => Response | Promise<Response>);

/** A fetch that plays the steps in order; the last one repeats. */
export function script(...steps: Step[]) {
  return vi.fn(async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const step = steps.length > 1 ? steps.shift()! : steps[0]!;
    if (step instanceof Error) throw step;
    if (step === "hang") {
      return new Promise<Response>((_, reject) => {
        const abort = () => reject(init.signal!.reason);
        if (init.signal!.aborted) abort();
        else init.signal!.addEventListener("abort", abort, { once: true });
      });
    }
    if (typeof step === "function") return step(String(input), init);
    return step.clone();
  });
}

export function setup(
  fetch: ReturnType<typeof script>,
  config: ClientConfig = {},
  securitySchemes: Record<string, SecurityScheme> = {},
) {
  const events: SdkEvent[] = [];
  const client = new HttpClient(
    { fetch, random: () => 1, onEvent: (event) => events.push(event), ...config },
    { baseUrl: "http://api.test", securitySchemes },
  );
  const delays = () => events.flatMap((event) => (event.type === "retry.scheduled" ? [event.delayMs] : []));
  return { client, events, delays };
}

export function useFakeClock() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"], now: Date.parse("2026-03-01T00:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

/** Runs all pending timers and returns what the call resolved or rejected with. */
export async function settle(promise: Promise<unknown>): Promise<any> {
  const result = promise.catch((error: unknown) => error);
  await vi.runAllTimersAsync();
  return result;
}
