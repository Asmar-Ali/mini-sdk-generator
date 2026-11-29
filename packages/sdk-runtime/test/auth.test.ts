import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { ConfigurationError, HttpClient, type ClientConfig, type RequestDescriptor, type SecurityScheme } from "../src/index.js";
import { createWithKey, failure, get, json, networkError, ok, script, settle, setup, useFakeClock } from "./helpers.js";

useFakeClock();

const API_KEY = "key-value/with+specials=1";
const BEARER = "bearer-value-123";
const schemes: Record<string, SecurityScheme> = {
  headerKey: { type: "apiKey", in: "header", name: "X-API-Key" },
  queryKey: { type: "apiKey", in: "query", name: "api_key" },
  bearer: { type: "bearer" },
};
const all = { headerKey: { apiKey: API_KEY }, queryKey: { apiKey: API_KEY }, bearer: { token: BEARER } };

async function send(security: string[][], auth: ClientConfig["auth"]) {
  const fetch = script(ok());
  await setup(fetch, auth ? { auth } : {}, schemes).client.request({ ...get, security });
  const [url, init] = fetch.mock.calls[0]!;
  const headers = init!.headers as Headers;
  return { url: String(url), apiKey: headers.get("x-api-key"), authorization: headers.get("authorization") };
}
const nothing = { url: "http://api.test/things/1", apiKey: null, authorization: null };

describe("security requirements", () => {
  it("applies an API key header", async () => {
    await expect(send([["headerKey"]], all)).resolves.toEqual({ ...nothing, apiKey: API_KEY });
  });

  it("applies an API key query parameter", async () => {
    const sent = await send([["queryKey"]], all);
    expect(new URL(sent.url).searchParams.get("api_key")).toBe(API_KEY);
    expect(sent.apiKey).toBeNull();
  });

  it("applies a bearer token", async () => {
    await expect(send([["bearer"]], all)).resolves.toEqual({ ...nothing, authorization: `Bearer ${BEARER}` });
  });

  it("picks the first alternative that is fully configured (OR)", async () => {
    await expect(send([["bearer"], ["headerKey"]], all)).resolves.toMatchObject({ apiKey: null });
    await expect(send([["bearer"], ["headerKey"]], { headerKey: all.headerKey })).resolves.toMatchObject({ apiKey: API_KEY });
  });

  it("sends every scheme of a combined requirement (AND)", async () => {
    await expect(send([["bearer", "headerKey"]], all)).resolves.toMatchObject({
      apiKey: API_KEY,
      authorization: `Bearer ${BEARER}`,
    });
  });

  it("skips a combined requirement that is only partly configured", async () => {
    await expect(send([["bearer", "headerKey"], ["bearer"]], { bearer: all.bearer })).resolves.toMatchObject({ apiKey: null });
  });

  it("sends nothing to a public operation, even with credentials configured", async () => {
    await expect(send([], all)).resolves.toEqual(nothing);
  });

  it("treats an empty requirement as anonymous access", async () => {
    await expect(send([["bearer"], []], undefined)).resolves.toEqual(nothing);
  });

  it("throws before sending when nothing can be satisfied", async () => {
    const fetch = script(ok());
    const { client, events } = setup(fetch, { auth: { bearer: all.bearer } }, schemes);
    await expect(client.request({ ...get, security: [["headerKey", "bearer"], ["queryKey"]] })).rejects.toThrow(
      "Set auth for: headerKey + bearer, or queryKey",
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });
});

describe("configuration", () => {
  const construct = (config: ClientConfig) => () => new HttpClient(config, { baseUrl: "http://api.test", securitySchemes: schemes });

  it.each<[string, ClientConfig]>([
    ["a negative timeout", { timeoutMs: -1 }],
    ["a zero timeout", { timeoutMs: 0 }],
    ["a timeout setTimeout cannot hold", { timeoutMs: 3e9, totalTimeoutMs: 3e9 }],
    ["a total below the attempt timeout", { timeoutMs: 5000, totalTimeoutMs: 4000 }],
    ["a timeout above the default total", { timeoutMs: 60_000 }],
    ["negative retries", { retry: { maxRetries: -1 } }],
    ["fractional retries", { retry: { maxRetries: 1.5 } }],
    ["a negative delay", { retry: { initialDelayMs: -5 } }],
    ["an unknown validation mode", { validation: "loose" as never }],
    ["a relative baseUrl", { baseUrl: "/api" }],
    ["a non-HTTP baseUrl", { baseUrl: "ftp://api.test" }],
    ["credentials in baseUrl", { baseUrl: "http://user:pw@api.test" }],
    ["an unknown auth name", { auth: { typo: { apiKey: "x" } } }],
    ["an unset API key", { auth: { headerKey: { apiKey: undefined as never } } }],
    ["an empty token", { auth: { bearer: { token: "" } } }],
    ["the wrong credential shape", { auth: { bearer: { apiKey: "x" } } }],
  ])("rejects %s", (_label, config) => {
    expect(construct(config)).toThrow(ConfigurationError);
  });

  it.each<[string, ClientConfig]>([
    ["a key with a trailing newline", { auth: { headerKey: { apiKey: "hunter2-secret\n" } } }],
    ["a baseUrl with a password", { baseUrl: "http://user:hunter2-secret@api.test" }],
  ])("does not echo %s", (_label, config) => {
    expect(construct(config)).toThrow(ConfigurationError);
    expect(construct(config)).not.toThrow(/hunter2/);
  });

  it("rejects an unsendable header value without quoting it", async () => {
    const error: any = await setup(script(ok()))
      .client.request(get, { headers: { "X-Custom": "hunter2\nsecret" } })
      .catch((caught) => caught);
    expect(error).toBeInstanceOf(ConfigurationError);
    expect(error.message).toContain("X-Custom");
    expect(error.message).not.toContain("hunter2");
  });

  it("keeps credentials out of console.log(client)", () => {
    const client = new HttpClient({ auth: all }, { baseUrl: "http://api.test", securitySchemes: schemes });
    const dump = inspect(client, { depth: 10, showHidden: true });
    expect(dump).not.toContain(API_KEY);
    expect(dump).not.toContain(BEARER);
  });
});

describe("redaction", () => {
  const secured: RequestDescriptor = { ...createWithKey, body: { cardholder: "Ada Lovelace", reference: 99887766 }, security: [["queryKey", "bearer"]] };
  const secrets = [API_KEY, encodeURIComponent(API_KEY), BEARER, "Ada Lovelace", "99887766"];
  const everything = (error: Error) => `${inspect(error, { depth: 10 })}\n${JSON.stringify(error)}`;
  const run = async (fetch: ReturnType<typeof script>) => {
    const { client, events } = setup(fetch, { auth: all, retry: { maxRetries: 0 } }, schemes);
    const error = await settle(client.request(secured));
    for (const secret of secrets) {
      expect(everything(error)).not.toContain(secret);
      expect(JSON.stringify(events)).not.toContain(secret);
    }
    return error;
  };
  const echo = `key=${API_KEY} url=?api_key=${encodeURIComponent(API_KEY)} auth=Bearer ${BEARER} name=Ada Lovelace ref=99887766`;

  it("scrubs an error envelope that echoes them", async () => {
    const error = await run(script(json({ error: { type: "bad", message: echo }, debug: echo }, 400)));
    expect(error.body).toEqual({ error: { type: "bad", message: expect.stringContaining("[redacted]") } });
  });

  it("scrubs the snippet of a non-JSON error page, before truncating it", async () => {
    const padded = `<h1>Bad gateway</h1>${"x".repeat(170)}${BEARER} ${echo}`;
    const error = await run(script(new Response(padded, { status: 502, headers: { "content-type": "text/html" } })));
    expect(error.context.bodySnippet).toHaveLength(200);
    expect(error.context.bodySnippet).toContain("Bad gateway");
    expect(error.context.bodySnippet).not.toContain(BEARER.slice(0, 8));
  });

  it("scrubs a network error cause that quotes the URL", async () => {
    const error = await run(script(networkError("ECONNRESET", `reset while requesting ?api_key=${encodeURIComponent(API_KEY)}`)));
    expect(error.context.cause.message).toBe("reset while requesting ?api_key=[redacted]");
    expect(error.context.path).toBe("/things");
  });

  it("does not leak through a validation failure", async () => {
    await run(script(json({ id: 99887766 }, 201)));
  });

  it("keeps the real error when a request value has no URI encoding", async () => {
    const { client } = setup(script(failure(400)));
    await expect(client.request({ ...createWithKey, body: { name: "cut emoji \uD800" } })).rejects.toMatchObject({
      name: "ApiError",
      statusCode: 400,
    });
  });

  it.each([
    ["a BigInt body", { ...createWithKey, body: { amount: 10n } }],
    ["a circular body", { ...createWithKey, body: (() => { const a: any = {}; return (a.self = a); })() }],
    ["a path parameter with a lone surrogate", { ...get, pathParams: { id: "\uD800" } }],
  ])("rejects %s as caller error before sending", async (_label, descriptor) => {
    const fetch = script(ok());
    await expect(setup(fetch).client.request(descriptor)).rejects.toBeInstanceOf(ConfigurationError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not leak through an ordinary failure", async () => {
    await run(script(failure(403)));
  });
});
