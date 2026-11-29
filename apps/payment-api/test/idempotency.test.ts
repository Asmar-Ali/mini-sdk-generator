import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp, createStore, type Store } from "../src/app.js";
import { accessToken, apiKey, authorized } from "./helpers.js";

let store: Store;
let time: number;
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  store = createStore();
  time = Date.parse("2026-03-01T00:00:00Z");
  app = createApp({ store, now: () => time });
});

const payment = () => ({ customerId: store.customers[0]!.id, amount: 100, currency: "EUR" });
const create = (key: string | undefined, body: object = payment(), credential = apiKey("full")) => {
  const pending = authorized(app, credential).post("/v1/payments");
  return (key === undefined ? pending : pending.set("idempotency-key", key)).send(body);
};

describe("idempotency", () => {
  it("returns the stored response for the same key and request", async () => {
    const first = await create("k1").expect(201);
    const second = await create("k1").expect(201);
    expect(second.body).toEqual(first.body);
    expect(store.payments).toHaveLength(3);
  });

  it("ignores the order of body keys", async () => {
    const { customerId, amount, currency } = payment();
    await create("k1").expect(201);
    await create("k1", { currency, amount, customerId }).expect(201);
    expect(store.payments).toHaveLength(3);
  });

  it("answers 422 when the key is reused with a different body", async () => {
    await create("k1").expect(201);
    const response = await create("k1", { ...payment(), amount: 999 }).expect(422);
    expect(response.body.error.type).toBe("idempotency_key_reused");
    expect(store.payments).toHaveLength(3);
  });

  it("includes the path in the fingerprint", async () => {
    const [first, second] = store.payments;
    second!.status = "completed";
    const refund = (id: string) => authorized(app).post(`/v1/payments/${id}/refund`).set("idempotency-key", "r1").send({});
    await refund(first!.id).expect(201);
    await refund(second!.id).expect(422);
  });

  it("answers 409 while the original is still being processed", async () => {
    app = createApp({ store, faultsEnabled: true });
    const server = request.agent(app);
    // Both requests are slowed, so it does not matter which of them arrives first.
    await server.post("/__faults").send({ scenario: "slow-write", delayMs: 100, count: 2 }).expect(201);
    const send = () => server.post("/v1/payments").set("x-api-key", apiKey("full")).set("idempotency-key", "k1").send(payment());
    const responses = await Promise.all([send(), send()]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(responses.find((response) => response.status === 409)!.body.error.type).toBe("idempotency_in_progress");
    expect(store.payments).toHaveLength(3);
  });

  it("replays the original response even after the record changed", async () => {
    const created = await create("k1").expect(201);
    store.payments.at(-1)!.status = "completed";
    expect((await create("k1").expect(201)).body).toEqual(created.body);
  });

  it("scopes keys to the caller", async () => {
    await create("k1").expect(201);
    const token = await accessToken(app, "lab-other");
    await request(app).post("/v1/payments").auth(token, { type: "bearer" }).set("idempotency-key", "k1").send(payment()).expect(201);
    expect(store.payments).toHaveLength(4);
  });

  it("releases the key when the request fails", async () => {
    await create("k1", { ...payment(), amount: -1 }).expect(400);
    await create("k1").expect(201);
  });

  it("expires records after 24 hours", async () => {
    await create("k1").expect(201);
    time += 24 * 60 * 60 * 1000 - 1;
    await create("k1").expect(201);
    expect(store.payments).toHaveLength(3);
    time += 1;
    await create("k1").expect(201);
    expect(store.payments).toHaveLength(4);
  });

  it("treats requests without a key as independent", async () => {
    await create(undefined).expect(201);
    await create(undefined).expect(201);
    expect(store.payments).toHaveLength(4);
  });

  it.each(["", "k".repeat(256)])("rejects an unusable key", async (key) => {
    await create(key).expect(400);
  });

  it("does not replay to a caller who is not authorized", async () => {
    await create("k1").expect(201);
    await create("k1", payment(), apiKey("readonly")).expect(403);
  });
});

describe("refunds", () => {
  const refund = (id: string, body: object = {}) => authorized(app).post(`/v1/payments/${id}/refund`).send(body);

  it("refunds a completed payment in full", async () => {
    const original = store.payments[0]!;
    const response = await refund(original.id, { reason: "duplicate" }).expect(201);
    expect(response.body).toMatchObject({ paymentId: original.id, amount: 2500, currency: "EUR", reason: "duplicate" });
    expect(original.status).toBe("refunded");
  });

  it("answers 409 for a second refund", async () => {
    await refund(store.payments[0]!.id).expect(201);
    expect((await refund(store.payments[0]!.id).expect(409)).body.error.type).toBe("already_refunded");
    expect(store.refunds).toHaveLength(1);
  });

  it("answers 409 for a payment that is not completed", async () => {
    expect((await refund(store.payments[1]!.id).expect(409)).body.error.type).toBe("payment_not_refundable");
  });

  it("answers 404 for an unknown payment and 400 for a bad body", async () => {
    await refund("00000000-0000-4000-8000-000000000000").expect(404);
    await refund(store.payments[0]!.id, { amount: 1 }).expect(400);
    await authorized(app).post(`/v1/payments/${store.payments[0]!.id}/refund`).expect(400);
  });
});
