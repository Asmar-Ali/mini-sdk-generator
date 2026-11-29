import { describe, expect, it, vi } from "vitest";
import {
  AuthenticationError,
  NetworkError,
  ServerError,
  TimeoutError,
  type ClientConfig,
  type RequestDescriptor,
  type SecurityScheme,
} from "../src/index.js";
import { createWithoutKey, failure, get, json, networkError, ok, script, settle, setup, useFakeClock, type Step } from "./helpers.js";

useFakeClock();

const schemes: Record<string, SecurityScheme> = { oauth: { type: "oauth2ClientCredentials", tokenUrl: "/oauth/token" } };
const auth = { oauth: { clientId: "id", clientSecret: "top-secret-value", scopes: ["read", "write"] } };
const secured: RequestDescriptor = { ...get, security: [["oauth"]] };

/** Separate scripts for the token endpoint and the API. Tokens are token-1, token-2, ... */
function oauthSetup({ api = [ok()], token, config = {} }: { api?: Step[]; token?: Step[]; config?: ClientConfig } = {}) {
  let issued = 0;
  const tokenFetch = script(...(token ?? [() => json({ access_token: `token-${++issued}`, token_type: "Bearer", expires_in: 300 })]));
  const apiFetch = script(...api);
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
    String(input).endsWith("/oauth/token") ? tokenFetch(input, init) : apiFetch(input, init),
  );
  const { client, events } = setup(fetch, { auth, ...config }, schemes);
  const bearers = () => apiFetch.mock.calls.map(([, init]) => (init!.headers as Headers).get("authorization"));
  const outcomes = () => events.flatMap((event) => (event.type === "token.fetch" ? [event.outcome] : []));
  return { client, events, tokenFetch, apiFetch, bearers, outcomes };
}
/** Accepts only the given bearer token. */
const accepts = (token: string) => (_url: string, init: RequestInit) =>
  (init.headers as Headers).get("authorization") === `Bearer ${token}` ? ok() : failure(401);

describe("token requests", () => {
  it("send the client credentials grant as a form, without following redirects", async () => {
    const { client, tokenFetch, bearers } = oauthSetup();
    await client.request(secured);
    const [url, init] = tokenFetch.mock.calls[0]!;
    expect(url).toBe("http://api.test/oauth/token");
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    expect(Object.fromEntries(new URLSearchParams(init!.body as string))).toEqual({
      grant_type: "client_credentials",
      client_id: "id",
      client_secret: "top-secret-value",
      scope: "read write",
    });
    expect(bearers()).toEqual(["Bearer token-1"]);
  });

  it.each([
    ["/oauth/token", "http://host.test/api", "http://host.test/oauth/token"],
    ["oauth/token", "http://host.test/api", "http://host.test/api/oauth/token"],
    ["https://auth.test/t", "http://host.test/api", "https://auth.test/t"],
  ])("resolve the token URL %s against %s", async (tokenUrl, baseUrl, expected) => {
    const fetch = script((url) => (url === expected ? json({ access_token: "token" }) : ok()));
    const { client } = setup(fetch, { baseUrl, auth }, { oauth: { type: "oauth2ClientCredentials", tokenUrl } });
    await client.request(secured);
    expect(fetch.mock.calls[0]![0]).toBe(expected);
  });
});

describe("single-flight", () => {
  it("makes one token request for 100 concurrent calls", async () => {
    const { client, tokenFetch, apiFetch, outcomes } = oauthSetup();
    await Promise.all(Array.from({ length: 100 }, () => client.request(secured)));
    expect(tokenFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledTimes(100);
    expect(outcomes().filter((outcome) => outcome === "joined")).toHaveLength(99);
    expect(outcomes().filter((outcome) => outcome === "ok")).toHaveLength(1);
  });

  it("rejects every waiter with its own error, then recovers", async () => {
    const { client, tokenFetch, apiFetch } = oauthSetup({
      token: [failure(500), json({ access_token: "token-2", expires_in: 300 })],
    });
    const errors = await Promise.all([1, 2].map(() => client.request(secured).catch((error: unknown) => error as ServerError)));
    expect(tokenFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).not.toHaveBeenCalled();
    expect(errors[0]).toBeInstanceOf(ServerError);
    expect(errors[0]).not.toBe(errors[1]);
    // One failed fetch does not poison later calls.
    await expect(client.request(secured)).resolves.toEqual({ id: "1" });
    expect(tokenFetch).toHaveBeenCalledTimes(2);
  });

  it("keeps the shared request alive when one waiter aborts", async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => (release = resolve));
    const { client, tokenFetch } = oauthSetup({ token: [() => pending] });
    const controller = new AbortController();
    const aborted = client.request(secured, { signal: controller.signal }).catch((error: unknown) => error);
    const other = client.request(secured);
    controller.abort();
    expect(await aborted).toBe(controller.signal.reason);
    release(json({ access_token: "token", expires_in: 300 }));
    await expect(other).resolves.toEqual({ id: "1" });
    expect(tokenFetch).toHaveBeenCalledTimes(1);
  });
});

describe("caching", () => {
  it("refreshes when less than 30 seconds are left", async () => {
    const { client, tokenFetch } = oauthSetup();
    await client.request(secured);
    await vi.advanceTimersByTimeAsync(270_000);
    await client.request(secured);
    expect(tokenFetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await client.request(secured);
    expect(tokenFetch).toHaveBeenCalledTimes(2);
  });

  it("fetches every time when tokens live less than the margin", async () => {
    const { client, tokenFetch } = oauthSetup({ token: [json({ access_token: "short", expires_in: 20 })] });
    await client.request(secured);
    await client.request(secured);
    expect(tokenFetch).toHaveBeenCalledTimes(2);
  });

  it("keeps a token with no expiry until the server rejects it", async () => {
    const { client, tokenFetch } = oauthSetup({ token: [json({ access_token: "forever" })] });
    await client.request(secured);
    await vi.advanceTimersByTimeAsync(86_400_000);
    await client.request(secured);
    expect(tokenFetch).toHaveBeenCalledTimes(1);
  });
});

describe("token failures", () => {
  it.each([400, 401])("turns HTTP %i into AuthenticationError without retrying", async (status) => {
    const { client, tokenFetch, apiFetch } = oauthSetup({
      token: [json({ error: "invalid_client", error_description: "secret top-secret-value" }, status)],
    });
    const error = await settle(client.request(secured));
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error).toMatchObject({ statusCode: status, context: { retryable: false, requestId: "req-1" } });
    expect(error.message).toContain("invalid_client");
    expect(error.message).not.toContain("top-secret-value");
    expect(tokenFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("retries an unavailable token endpoint", async () => {
    const { client, tokenFetch } = oauthSetup({ token: [failure(503), json({ access_token: "token" })] });
    await expect(settle(client.request(secured))).resolves.toEqual({ id: "1" });
    expect(tokenFetch).toHaveBeenCalledTimes(2);
  });

  it("reports an unreachable token endpoint as NetworkError", async () => {
    const { client, tokenFetch } = oauthSetup({ token: [networkError("ECONNREFUSED")] });
    const error = await settle(client.request(secured));
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.message).toContain("token request failed (ECONNREFUSED)");
    expect(tokenFetch).toHaveBeenCalledTimes(3);
  });

  it("applies the same retry rules to a non-idempotent operation", async () => {
    const { client, tokenFetch } = oauthSetup({ token: [failure(503)] });
    await settle(client.request({ ...createWithoutKey, security: [["oauth"]] }));
    expect(tokenFetch).toHaveBeenCalledTimes(1);
  });

  it("times out a hanging token request", async () => {
    const { client } = oauthSetup({ token: ["hang"], config: { timeoutMs: 1000, retry: { maxRetries: 0 } } });
    const error = await settle(client.request(secured));
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error.scope).toBe("attempt");
  });

  it.each([
    ["no token", {}],
    ["a token that cannot go in a header", { access_token: "bad\ntoken" }],
    ["another token type", { access_token: "token", token_type: "mac" }],
    ["a nonsense lifetime", { access_token: "token", expires_in: "soon" }],
  ])("rejects a response with %s", async (_label, body) => {
    const error = await settle(oauthSetup({ token: [json(body)] }).client.request(secured));
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.message).not.toContain("bad");
  });
});

describe("refresh once on 401", () => {
  it("gets a new token and repeats the request", async () => {
    const { client, tokenFetch, bearers, events } = oauthSetup({ api: [accepts("token-2")] });
    await expect(client.request(secured)).resolves.toEqual({ id: "1" });
    expect(tokenFetch).toHaveBeenCalledTimes(2);
    expect(bearers()).toEqual(["Bearer token-1", "Bearer token-2"]);
    expect(events).toContainEqual(expect.objectContaining({ type: "retry.scheduled", delayMs: 0, reason: "token_refresh" }));
  });

  it("throws on the second 401", async () => {
    const { client, tokenFetch, apiFetch } = oauthSetup({ api: [failure(401)] });
    const error = await settle(client.request(secured));
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.context.attempt).toBe(2);
    expect(tokenFetch).toHaveBeenCalledTimes(2);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it("applies to non-idempotent operations, which a 401 did not execute", async () => {
    const { client, apiFetch } = oauthSetup({ api: [failure(401), ok()] });
    await settle(client.request({ ...createWithoutKey, security: [["oauth"]] }));
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it("does not count toward maxRetries", async () => {
    const { client, apiFetch } = oauthSetup({ api: [failure(401), failure(503), failure(503), ok()] });
    await expect(settle(client.request(secured))).resolves.toEqual({ id: "1" });
    expect(apiFetch).toHaveBeenCalledTimes(4);
  });

  it("refreshes once for many calls holding the same stale token", async () => {
    let current = "token-1";
    const { client, tokenFetch } = oauthSetup({ api: [(url, init) => accepts(current)(url, init)] });
    await client.request(secured);
    current = "token-2";
    await Promise.all(Array.from({ length: 50 }, () => client.request(secured)));
    expect(tokenFetch).toHaveBeenCalledTimes(2);
  });

  it("keeps a newer token when a late 401 refers to an older one", async () => {
    let releaseSlow!: (response: Response) => void;
    const slow = new Promise<Response>((resolve) => (releaseSlow = resolve));
    const { client, tokenFetch } = oauthSetup({ api: [() => slow, failure(401), ok()] });
    const late = client.request(secured);
    await vi.advanceTimersByTimeAsync(0);
    await client.request(secured); // rejected, refreshes to token-2
    releaseSlow(failure(401)); // the first call's 401 for token-1 arrives afterwards
    await late;
    expect(tokenFetch).toHaveBeenCalledTimes(2);
  });

  it("does nothing when the caller supplied their own Authorization header", async () => {
    const { client, apiFetch, tokenFetch } = oauthSetup({ api: [failure(401)] });
    await settle(client.request(secured, { headers: { Authorization: "Bearer mine" } }));
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(tokenFetch).toHaveBeenCalledTimes(1);
  });
});
