import { pino } from "pino";
import { SignJWT } from "jose";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp, createStore } from "../src/app.js";
import { accessToken, apiKey, client } from "./helpers.js";

const envelope = (type: string) => ({ error: { type, message: expect.any(String), requestId: expect.any(String) } });
const SECRET = Buffer.from("a-test-secret-that-is-long-enough!!");

describe("POST /oauth/token", () => {
  const app = createApp({ tokenTtlSeconds: 120 });
  const ask = (form: Record<string, string>) =>
    request(app)
      .post("/oauth/token")
      .type("form")
      .send({ grant_type: "client_credentials", client_id: "lab-client", client_secret: client("lab-client").secret, ...form });

  it("issues a token with every allowed scope by default", async () => {
    const response = await ask({}).expect(200);
    expect(response.body).toEqual({
      access_token: expect.any(String),
      token_type: "Bearer",
      expires_in: 120,
      scope: "payments:read payments:write refunds:write",
    });
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("narrows to the requested scopes", async () => {
    const { body } = await ask({ scope: "payments:read" }).expect(200);
    expect(body.scope).toBe("payments:read");
    await request(app).post("/v1/customers").auth(body.access_token, { type: "bearer" }).send({}).expect(403);
  });

  it.each([
    [401, "invalid_client", { client_secret: "wrong" }],
    [401, "invalid_client", { client_id: "nobody" }],
    [400, "invalid_scope", { client_id: "lab-readonly", client_secret: client("lab-readonly").secret, scope: "refunds:write" }],
    [400, "unsupported_grant_type", { grant_type: "password" }],
  ])("answers %i %s", async (status, type, form) => {
    expect((await ask(form).expect(status)).body).toEqual(envelope(type));
  });

  it("accepts a form body only", async () => {
    await request(app).post("/oauth/token").send({ grant_type: "client_credentials" }).expect(400);
  });
});

describe("authentication", () => {
  const app = createApp({ jwtSecret: SECRET });
  const list = () => request(app).get("/v1/payments");

  it("requires credentials, before looking at the body", async () => {
    const response = await request(app).post("/v1/payments").set("content-type", "application/json").send("{oops").expect(401);
    expect(response.body).toEqual(envelope("unauthorized"));
    expect(response.headers["www-authenticate"]).toBe("Bearer");
  });

  it("accepts an API key or a bearer token", async () => {
    await list().set("x-api-key", apiKey("full")).expect(200);
    await list().auth(await accessToken(app), { type: "bearer" }).expect(200);
  });

  it.each([
    ["an unknown key", { "x-api-key": "nope" }],
    ["a revoked key", { "x-api-key": apiKey("revoked") }],
    ["a malformed Authorization header", { authorization: "Basic abc" }],
    ["a token that is not a JWT", { authorization: "Bearer abc" }],
    ["a bad token alongside a good key", { authorization: "Bearer abc", "x-api-key": apiKey("full") }],
  ])("answers 401 to %s", async (_label, headers) => {
    await list().set(headers).expect(401);
  });

  it.each([
    ["signed with another secret", { secret: Buffer.from("another-secret-that-is-long-enough!") }],
    ["from another issuer", { issuer: "someone-else" }],
    ["without an expiry", { expiry: false }],
  ])("rejects a token %s", async (_label, options: { secret?: Buffer; issuer?: string; expiry?: boolean }) => {
    const jwt = new SignJWT({ scope: "payments:read" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("lab-client")
      .setIssuer(options.issuer ?? "payment-api")
      .setAudience("payment-api");
    if (options.expiry !== false) jwt.setExpirationTime("5m");
    await list().auth(await jwt.sign(options.secret ?? SECRET), { type: "bearer" }).expect(401);
  });

  it("rejects an unsigned token", async () => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = { sub: "lab-client", scope: "payments:read", iss: "payment-api", aud: "payment-api", exp: 9_999_999_999 };
    await list().auth(`${encode({ alg: "none" })}.${encode(claims)}.`, { type: "bearer" }).expect(401);
  });

  it("expires tokens", async () => {
    let time = Date.now();
    const clocked = createApp({ tokenTtlSeconds: 60, now: () => time });
    const token = await accessToken(clocked);
    await request(clocked).get("/v1/payments").auth(token, { type: "bearer" }).expect(200);
    time += 61_000;
    await request(clocked).get("/v1/payments").auth(token, { type: "bearer" }).expect(401);
  });

  it("leaves health public", async () => {
    await request(app).get("/health").expect(200);
  });
});

describe("scopes", () => {
  const store = createStore();
  const app = createApp({ store });
  const id = store.payments[0]!.id;

  it.each([
    ["get", "/v1/customers", 200],
    ["get", `/v1/customers/${store.customers[0]!.id}`, 200],
    ["get", "/v1/payments", 200],
    ["get", `/v1/payments/${id}`, 200],
    ["post", "/v1/customers", 403],
    ["post", "/v1/payments", 403],
    ["post", `/v1/payments/${id}/refund`, 403],
  ] as const)("read-only key: %s %s → %i", async (method, url, status) => {
    await request(app)[method](url).set("x-api-key", apiKey("readonly")).send({}).expect(status);
  });

  it("needs refunds:write to refund, not just payments:write", async () => {
    const token = await accessToken(app, "lab-other");
    const response = await request(app).post(`/v1/payments/${id}/refund`).auth(token, { type: "bearer" }).send({}).expect(403);
    expect(response.body.error.message).toContain("refunds:write");
    expect(store.refunds).toEqual([]);
  });
});

describe("access log", () => {
  it("records the principal and query keys but never query values", async () => {
    const lines: string[] = [];
    const app = createApp({ logger: pino({}, { write: (line: string) => void lines.push(line) }) });
    await request(app).get("/v1/payments?api_key=super-secret-value").set("x-api-key", apiKey("full")).expect(400);
    expect(lines.join("")).not.toContain("super-secret-value");
    expect(lines.join("")).not.toContain(apiKey("full"));
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ path: "/v1/payments", queryKeys: ["api_key"], principal: "key:full" });
  });
});
