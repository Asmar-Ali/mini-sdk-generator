// The generated SDK against the real API, started in-process on a random port.
import { rm } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createApp,
  createStore,
  loadSeedCredentials,
  type AppOptions,
  type FaultInput,
  type Store,
} from "../../../apps/payment-api/src/app.js";
import { analyzeSpec } from "../src/pipeline.js";
import { generateInto, PAYMENT_SPEC, tempDir } from "./helpers.js";

const credentials = loadSeedCredentials();
const apiKey = (id: string) => ({ apiKeyAuth: { apiKey: credentials.apiKeys.find((key) => key.id === id)!.key } });
const oauth = (id: string, extra: object = {}) => ({
  oauth2: { clientId: id, clientSecret: credentials.clients.find((client) => client.id === id)!.secret, ...extra },
});
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";

let dir: string;
let sdk: any;
beforeAll(async () => {
  dir = await tempDir();
  await generateInto(dir, (await analyzeSpec(PAYMENT_SPEC)).api!);
  sdk = await import(/* @vite-ignore */ pathToFileURL(join(dir, "src/index.ts")).href);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const servers: Server[] = [];
let store: Store;
let baseUrl: string;
/** Every request that left the SDK, as "METHOD /path". */
let sent: string[];

async function inject(url: string, fault: FaultInput) {
  const response = await fetch(`${url}/__faults`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(fault),
  });
  expect(response.status).toBe(201);
}

async function start(options: AppOptions = {}) {
  const server = createApp({ store, faultsEnabled: true, ...options }).listen(0);
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
beforeEach(async () => {
  store = createStore();
  sent = [];
  baseUrl = await start();
});
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

const recording: typeof fetch = (input, init) => {
  sent.push(`${init?.method} ${new URL(String(input)).pathname}`);
  return fetch(input, init);
};
/** Strict mode: any drift between the API and the spec fails these tests. */
const clientWith = (config: Record<string, unknown> = {}) =>
  new sdk.PaymentClient({
    baseUrl,
    validation: "strict",
    auth: apiKey("full"),
    retry: { initialDelayMs: 10 },
    fetch: recording,
    ...config,
  });
const newPayment = () => ({ customerId: store.customers[0]!.id, amount: 100, currency: "EUR" });

describe("happy path", () => {
  it.each([
    ["an API key", apiKey("full")],
    ["OAuth", oauth("lab-client")],
  ])("covers every operation with %s", async (_label, auth) => {
    const client = clientWith({ auth });
    await expect(client.health.getHealth()).resolves.toEqual({ status: "ok" });
    const customer = await client.customers.createCustomer({ name: "Katherine", email: "k@example.com" });
    await expect(client.customers.getCustomer(customer.id)).resolves.toEqual(customer);

    const body = { ...newPayment(), customerId: customer.id };
    const first = await client.payments.createPayment(body);
    const second = await client.payments.createPayment({ ...body, amount: 200 });
    await expect(client.payments.getPayment(first.id)).resolves.toEqual(first);

    const page = await client.payments.listPayments({ customerId: customer.id, status: ["pending", "failed"], limit: 1 });
    expect(page.data).toEqual([first]);
    const next = await client.payments.listPayments({ customerId: customer.id, limit: 1, cursor: page.nextCursor });
    expect(next).toEqual({ data: [second], nextCursor: null });
    expect((await client.customers.listCustomers()).data).toHaveLength(3);

    const refund = await client.payments.refundPayment(store.payments[0]!.id, { reason: "duplicate" });
    expect(refund).toMatchObject({ amount: 2500, reason: "duplicate" });
  });

  it("maps API errors to typed errors with the request ID", async () => {
    const client = clientWith();
    const error = await client.payments.getPayment(UNKNOWN_ID).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(sdk.NotFoundError);
    expect(error).toMatchObject({
      statusCode: 404,
      body: { error: { type: "not_found" } },
      context: { operationId: "getPayment", path: "/v1/payments/{id}", requestId: expect.any(String), attempt: 1 },
    });
    await expect(client.payments.listPayments({ limit: 0 })).rejects.toMatchObject({ name: "ApiError", statusCode: 400 });
  });
});

describe("auth outcomes", () => {
  it("calls a public operation with no credentials", async () => {
    await expect(clientWith({ auth: undefined }).health.getHealth()).resolves.toEqual({ status: "ok" });
  });

  it("sends nothing when credentials are missing", async () => {
    await expect(clientWith({ auth: undefined }).payments.listPayments()).rejects.toBeInstanceOf(sdk.ConfigurationError);
    expect(sent).toEqual([]);
  });

  it("prefers OAuth when both are configured, as the spec orders them", async () => {
    await clientWith({ auth: { ...apiKey("full"), ...oauth("lab-client") } }).payments.listPayments();
    expect(sent).toEqual(["POST /oauth/token", "GET /v1/payments"]);
  });

  it.each(["revoked", "unknown"])("throws AuthenticationError once for the %s key", async (id) => {
    const auth = id === "revoked" ? apiKey("revoked") : { apiKeyAuth: { apiKey: "lab_key_unknown" } };
    await expect(clientWith({ auth }).payments.listPayments()).rejects.toMatchObject({
      name: "AuthenticationError",
      statusCode: 401,
    });
    expect(sent).toHaveLength(1);
  });

  it.each([
    ["a wrong client secret", { oauth2: { clientId: "lab-client", clientSecret: "wrong-secret" } }, 401, "invalid_client"],
    ["a scope the client lacks", oauth("lab-readonly", { scopes: ["refunds:write"] }), 400, "invalid_scope"],
  ])("throws AuthenticationError from the token endpoint for %s", async (_label, auth, statusCode, type) => {
    const error = await clientWith({ auth }).payments.listPayments().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(sdk.AuthenticationError);
    expect(error).toMatchObject({ statusCode });
    expect(error.message).toContain(type);
    expect(sent).toEqual(["POST /oauth/token"]);
  });

  it.each([
    ["OAuth", oauth("lab-readonly")],
    ["an API key", apiKey("readonly")],
  ])("throws AuthorizationError for a missing scope with %s", async (_label, auth) => {
    await expect(clientWith({ auth }).payments.createPayment(newPayment())).rejects.toBeInstanceOf(sdk.AuthorizationError);
    expect(store.payments).toHaveLength(2);
  });

  it("refreshes an expired token once", async () => {
    let offset = 0;
    baseUrl = await start({ now: () => Date.now() + offset });
    const client = clientWith({ auth: oauth("lab-client") });
    await client.payments.listPayments();
    offset = 3_600_000;
    await client.payments.listPayments();
    expect(sent).toEqual([
      "POST /oauth/token",
      "GET /v1/payments",
      "GET /v1/payments",
      "POST /oauth/token",
      "GET /v1/payments",
    ]);
  });

  it("makes one token request for 100 concurrent calls", async () => {
    const client = clientWith({ auth: oauth("lab-client") });
    await Promise.all(Array.from({ length: 100 }, () => client.payments.listPayments()));
    expect(sent.filter((request) => request === "POST /oauth/token")).toHaveLength(1);
  });
});

describe("idempotency outcomes", () => {
  /** Delivers the first write to the server, then loses the response. */
  const losingFirstResponse = (): typeof fetch => {
    let lost = false;
    return async (input, init) => {
      const response = await recording(input, init);
      if (lost || init?.method !== "POST") return response;
      lost = true;
      await response.arrayBuffer();
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) });
    };
  };

  it("creates exactly one payment when the first response is lost", async () => {
    const payment = await clientWith({ fetch: losingFirstResponse() }).payments.createPayment(newPayment());
    expect(sent).toEqual(["POST /v1/payments", "POST /v1/payments"]);
    expect(store.payments).toHaveLength(3);
    expect(payment.id).toBe(store.payments[2]!.id);
  });

  it("refunds exactly once when the first response is lost", async () => {
    await clientWith({ fetch: losingFirstResponse() }).payments.refundPayment(store.payments[0]!.id, {});
    expect(store.refunds).toHaveLength(1);
  });

  it("does not retry a create that has no idempotency key", async () => {
    const client = clientWith({ fetch: losingFirstResponse() });
    await expect(client.customers.createCustomer({ name: "K", email: "k@example.com" })).rejects.toBeInstanceOf(sdk.NetworkError);
    expect(sent).toHaveLength(1);
    expect(store.customers).toHaveLength(3);
  });

  it("returns the original payment when the caller reuses a key", async () => {
    const client = clientWith();
    const first = await client.payments.createPayment(newPayment(), { idempotencyKey: "order-1" });
    await expect(client.payments.createPayment(newPayment(), { idempotencyKey: "order-1" })).resolves.toEqual(first);
    expect(store.payments).toHaveLength(3);
  });

  it("throws ApiError 422 when a key is reused for a different body", async () => {
    const client = clientWith();
    await client.payments.createPayment(newPayment(), { idempotencyKey: "order-1" });
    await expect(
      client.payments.createPayment({ ...newPayment(), amount: 999 }, { idempotencyKey: "order-1" }),
    ).rejects.toMatchObject({ name: "ApiError", statusCode: 422, body: { error: { type: "idempotency_key_reused" } } });
  });

  it("hits 409 when it retries a write that is still running, and recovers with the key", async () => {
    await inject(baseUrl, { scenario: "slow-write", delayMs: 300 });
    const client = clientWith({ timeoutMs: 100 });
    const error = await client.payments.createPayment(newPayment()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(sdk.ConflictError);
    expect(error.body.error.type).toBe("idempotency_in_progress");
    await new Promise((resolve) => setTimeout(resolve, 400));
    const { idempotencyKey } = error.context;
    const recovered = await clientWith().payments.createPayment(newPayment(), { idempotencyKey });
    expect(store.payments).toHaveLength(3);
    expect(recovered.id).toBe(store.payments[2]!.id);
  });

  it("throws ConflictError for a second refund with a new key", async () => {
    const client = clientWith();
    await client.payments.refundPayment(store.payments[0]!.id, {});
    await expect(client.payments.refundPayment(store.payments[0]!.id, {})).rejects.toMatchObject({
      name: "ConflictError",
      body: { error: { type: "already_refunded" } },
    });
  });
});

describe("failures", () => {
  it("catches a contract break that the types cannot", async () => {
    await inject(baseUrl, { scenario: "amount-as-string", count: 2 });
    const id = store.payments[0]!.id;
    const unchecked = await clientWith({ validation: "off" }).payments.getPayment(id);
    expect(unchecked.amount + 100).toBe("2500100");
    await expect(clientWith({ validation: "compatible" }).payments.getPayment(id)).rejects.toMatchObject({
      kind: "schema_mismatch",
      context: { issues: [{ path: "amount" }] },
    });
  });

  it("reports an unreachable server as NetworkError after bounded retries", async () => {
    // Nothing listens on a port that was just closed.
    const server = createApp().listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const port = (server.address() as AddressInfo).port;
    await new Promise((resolve) => server.close(resolve));
    const client = clientWith({ baseUrl: `http://127.0.0.1:${port}` });
    await expect(client.payments.listPayments()).rejects.toMatchObject({
      name: "NetworkError",
      code: "ECONNREFUSED",
      context: { attempt: 3, retryable: true },
    });
  });

  it("rethrows the caller's AbortError", async () => {
    await inject(baseUrl, { scenario: "slow-write", delayMs: 300 });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    await expect(clientWith().payments.createPayment(newPayment(), { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(sent).toHaveLength(1);
  });
});
