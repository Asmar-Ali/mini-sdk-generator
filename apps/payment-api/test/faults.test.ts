import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, createStore, type FaultInput, type Store } from "../src/app.js";
import { isLoopback } from "../src/faults.js";
import { apiKey, authorized } from "./helpers.js";

let store: Store;
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  store = createStore();
  app = createApp({ store, faultsEnabled: true });
});

const queue = (fault: FaultInput | object) => request(app).post("/__faults").send(fault);
const get = (url = "/v1/payments") => authorized(app).get(url);
const paymentUrl = () => `/v1/payments/${store.payments[0]!.id}`;
const newPayment = () => ({ customerId: store.customers[0]!.id, amount: 100, currency: "EUR" });

describe("the control endpoint", () => {
  it("does not exist unless faults are enabled", async () => {
    const plain = createApp({ store });
    await request(plain).post("/__faults").send({ scenario: "http-500" }).expect(404);
    await request(plain).delete("/__faults").expect(404);
    await authorized(plain).get("/v1/payments").expect(200);
  });

  it("answers with the queued fault, defaults filled in", async () => {
    const response = await queue({ scenario: "latency" }).expect(201);
    expect(response.body).toEqual({ scenario: "latency", count: 1, delayMs: 15_000 });
  });

  it.each([
    ["an unknown scenario", { scenario: "meteor-strike" }],
    ["a missing scenario", {}],
    ["a count of zero", { scenario: "http-500", count: 0 }],
    ["a relative match", { scenario: "http-500", match: "v1" }],
    ["an option the scenario ignores", { scenario: "http-500", retryAfter: "2" }],
    ["an unsendable header value", { scenario: "http-429", retryAfter: "a\nb" }],
  ])("rejects %s", async (_label, fault) => {
    await queue(fault).expect(400);
    await get().expect(200);
  });

  it("clears the queue", async () => {
    await queue({ scenario: "http-500", count: 5 }).expect(201);
    await request(app).delete("/__faults").expect(204);
    await get().expect(200);
  });

  it("treats only loopback addresses as local", () => {
    expect(["127.0.0.1", "::1", "::ffff:127.0.0.1"].every(isLoopback)).toBe(true);
    expect(["10.0.0.5", "::ffff:192.168.1.2", undefined].some(isLoopback)).toBe(false);
  });
});

describe("matching", () => {
  it("applies to the next N matching requests", async () => {
    await queue({ scenario: "http-503", count: 2 }).expect(201);
    await get().expect(503);
    await get().expect(503);
    await get().expect(200);
  });

  it("matches a path prefix on whole segments", async () => {
    await queue({ scenario: "http-500", match: "/v1/payments", count: 2 }).expect(201);
    await get("/v1/customers").expect(200);
    await request(app).get("/health").expect(200);
    await get("/v1/paymentsx").expect(404);
    await get().expect(500);
    await get(paymentUrl()).expect(500);
  });

  it("matches a method", async () => {
    await queue({ scenario: "http-500", method: "POST" }).expect(201);
    await get().expect(200);
    await authorized(app).post("/v1/payments").send(newPayment()).expect(500);
    expect(store.payments).toHaveLength(2);
  });

  it("takes the oldest matching fault first", async () => {
    await queue({ scenario: "http-500", match: "/v1/customers" }).expect(201);
    await queue({ scenario: "http-503" }).expect(201);
    await get().expect(503);
    await get("/v1/customers").expect(500);
  });

  it("is never consumed by the control endpoint", async () => {
    await queue({ scenario: "http-500" }).expect(201);
    await request(app).get("/__faults").expect(404);
    await get().expect(500);
  });
});

describe("responses", () => {
  it.each([
    ["http-500", 500, "internal_error"],
    ["http-503", 503, "service_unavailable"],
    ["http-429", 429, "rate_limited"],
  ] as const)("%s answers with the error envelope", async (scenario, status, type) => {
    await queue({ scenario }).expect(201);
    const response = await get().expect(status);
    expect(response.body.error).toMatchObject({ type, requestId: response.headers["x-request-id"] });
  });

  it("sends Retry-After as given, or not at all", async () => {
    await queue({ scenario: "http-429", retryAfter: "soon" }).expect(201);
    await queue({ scenario: "http-429" }).expect(201);
    expect((await get().expect(429)).headers["retry-after"]).toBe("soon");
    expect((await get().expect(429)).headers["retry-after"]).toBeUndefined();
  });

  it("strikes before authentication", async () => {
    await queue({ scenario: "http-503" }).expect(201);
    await request(app).get("/v1/payments").expect(503);
  });

  it("sends an HTML error page", async () => {
    await queue({ scenario: "html-body" }).expect(201);
    const response = await get().expect(502).expect("content-type", /text\/html/);
    expect(response.text).toContain("<h1>502 Bad Gateway</h1>");
  });

  it("truncates JSON", async () => {
    await queue({ scenario: "malformed-json" }).expect(201);
    const response = await get()
      .buffer(true)
      .parse((res, done) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => done(null, text));
      })
      .expect(200)
      .expect("content-type", /application\/json/);
    expect(() => JSON.parse(response.body)).toThrow();
  });

  it("mislabels JSON as text", async () => {
    await queue({ scenario: "wrong-content-type" }).expect(201);
    const response = await get().expect(200).expect("content-type", /text\/plain/);
    expect(JSON.parse(response.text).data).toHaveLength(2);
  });

  it("serializes every amount as a string, without touching the store", async () => {
    await queue({ scenario: "amount-as-string" }).expect(201);
    const page = await get().expect(200);
    expect(page.body.data.map((payment: { amount: unknown }) => payment.amount)).toEqual(["2500", "9900"]);
    expect(store.payments[0]!.amount).toBe(2500);
    expect((await get(paymentUrl())).body.amount).toBe(2500);
  });

  it.each([
    ["null-field", (body: any) => expect(body.currency).toBeNull()],
    ["missing-field", (body: any) => expect(body).not.toHaveProperty("createdAt")],
    ["extra-field", (body: any) => expect(body.riskScore).toBe("unexpected")],
    ["unknown-enum", (body: any) => expect(body.status).toBe("disputed")],
  ] as const)("%s alters one field", async (scenario, check) => {
    await queue({ scenario }).expect(201);
    check((await get(paymentUrl()).expect(200)).body);
  });

  it("alters only the first record of a page", async () => {
    await queue({ scenario: "unknown-enum" }).expect(201);
    const { data } = (await get().expect(200)).body;
    expect(data.map((payment: { status: string }) => payment.status)).toEqual(["disputed", "pending"]);
  });

  it("does not add a field that was never there", async () => {
    await queue({ scenario: "null-field", field: "nickname" }).expect(201);
    expect((await get(paymentUrl())).body).not.toHaveProperty("nickname");
  });

  it("leaves error responses alone", async () => {
    await queue({ scenario: "extra-field" }).expect(201);
    const response = await get("/v1/payments/unknown").expect(404);
    expect(response.body).not.toHaveProperty("riskScore");
  });

  it("corrupts a replayed idempotent response only while the fault is queued", async () => {
    const create = () => authorized(app).post("/v1/payments").set("idempotency-key", "k1").send(newPayment());
    await queue({ scenario: "amount-as-string" }).expect(201);
    expect((await create().expect(201)).body.amount).toBe("100");
    expect((await create().expect(201)).body.amount).toBe(100);
    expect(store.payments).toHaveLength(3);
  });
});

describe("network faults", () => {
  const servers: Server[] = [];
  let baseUrl: string;
  beforeEach(async () => {
    const server = app.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      server.close();
    }
  });

  const send = (init: RequestInit = {}) =>
    fetch(`${baseUrl}/v1/payments`, {
      ...init,
      headers: { "x-api-key": apiKey("full"), "content-type": "application/json", "idempotency-key": "k1" },
    });
  const create = (signal?: AbortSignal) =>
    send({ method: "POST", body: JSON.stringify(newPayment()), ...(signal ? { signal } : {}) });

  it("drops the connection before doing any work", async () => {
    await queue({ scenario: "drop-connection" }).expect(201);
    await expect(create()).rejects.toThrow("fetch failed");
    expect(store.payments).toHaveLength(2);
  });

  it("commits, then drops the connection; the key replays the result", async () => {
    await queue({ scenario: "commit-then-drop" }).expect(201);
    await expect(create()).rejects.toThrow("fetch failed");
    expect(store.payments).toHaveLength(3);
    const replay = await create();
    expect(replay.status).toBe(201);
    expect(((await replay.json()) as { id: string }).id).toBe(store.payments[2]!.id);
    expect(store.payments).toHaveLength(3);
  });

  it("delays the response, not the work", async () => {
    await queue({ scenario: "latency", delayMs: 5_000 }).expect(201);
    await expect(create(AbortSignal.timeout(500))).rejects.toThrow();
    expect(store.payments).toHaveLength(3);
  });

  it("delivers a delayed response", async () => {
    await queue({ scenario: "latency", delayMs: 100 }).expect(201);
    const started = performance.now();
    expect((await send()).status).toBe(200);
    expect(performance.now() - started).toBeGreaterThanOrEqual(90);
  });
});
