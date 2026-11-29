import { beforeEach, describe, expect, it } from "vitest";
import { createApp, createStore, type Store } from "../src/app.js";
import { authorized } from "./helpers.js";

let store: Store;
let api: ReturnType<typeof authorized>;
beforeEach(() => {
  store = createStore();
  api = authorized(createApp({ store }));
});

const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";
const envelope = (type: string) => ({ error: { type, message: expect.any(String), requestId: expect.any(String) } });

describe("conventions", () => {
  it("answers health checks", async () => {
    await api.get("/health").expect(200, { status: "ok" });
  });

  it("puts a request ID on every response, matching the error envelope", async () => {
    const response = await api.get("/nope").expect(404);
    expect(response.body).toEqual(envelope("not_found"));
    expect(response.body.error.requestId).toBe(response.headers["x-request-id"]);
  });

  it("uses the envelope for malformed JSON", async () => {
    const response = await api.post("/v1/customers").set("content-type", "application/json").send("{oops").expect(400);
    expect(response.body).toEqual(envelope("invalid_request"));
  });
});

describe("customers", () => {
  it("creates and fetches", async () => {
    const created = await api.post("/v1/customers").send({ name: "K", email: "k@example.com" }).expect(201);
    await api.get(`/v1/customers/${created.body.id}`).expect(200, created.body);
  });

  it.each([{}, { name: "", email: "k@example.com" }, { name: "K", email: "nope" }, { name: "K", email: "k@example.com", x: 1 }])(
    "rejects the body %j",
    async (body) => {
      const response = await api.post("/v1/customers").send(body).expect(400);
      expect(response.body).toEqual(envelope("invalid_request"));
      expect(store.customers).toHaveLength(2);
    },
  );

  it("returns 404 for an unknown customer", async () => {
    await api.get(`/v1/customers/${UNKNOWN_ID}`).expect(404);
  });
});

describe("payments", () => {
  const valid = () => ({ customerId: store.customers[0]!.id, amount: 100, currency: "EUR" });

  it("creates a pending payment", async () => {
    const response = await api.post("/v1/payments").send(valid()).expect(201);
    expect(response.body).toMatchObject({ ...valid(), status: "pending" });
  });

  it.each([{ amount: 0 }, { amount: 1.5 }, { amount: "100" }, { currency: "eur" }, { customerId: UNKNOWN_ID }])(
    "rejects %j",
    async (change) => {
      await api.post("/v1/payments").send({ ...valid(), ...change }).expect(400);
      expect(store.payments).toHaveLength(2);
    },
  );

  it("filters by status, single or repeated", async () => {
    expect((await api.get("/v1/payments?status=pending").expect(200)).body.data).toHaveLength(1);
    expect((await api.get("/v1/payments?status=pending&status=completed").expect(200)).body.data).toHaveLength(2);
    expect((await api.get(`/v1/payments?customerId=${store.customers[0]!.id}`).expect(200)).body.data).toHaveLength(1);
  });

  it("paginates with an opaque cursor", async () => {
    const first = await api.get("/v1/payments?limit=1").expect(200);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await api.get(`/v1/payments?limit=1&cursor=${first.body.nextCursor}`).expect(200);
    expect(second.body).toEqual({ data: [store.payments[1]], nextCursor: null });
  });

  it.each(["limit=0", "limit=101", "limit=abc", "limit=1&limit=2", "cursor=garbage", "status=nope", "unknown=1"])(
    "rejects the query %s",
    async (query) => {
      await api.get(`/v1/payments?${query}`).expect(400);
    },
  );
});
