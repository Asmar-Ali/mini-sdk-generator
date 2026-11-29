import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  ApiError,
  AuthenticationError,
  AuthorizationError,
  buildUrl,
  ConfigurationError,
  ConflictError,
  HttpClient,
  NotFoundError,
  objectFor,
  RateLimitError,
  ResponseValidationError,
  schemaFactory,
  ServerError,
  type ClientConfig,
  type RequestDescriptor,
} from "../src/index.js";

const thing = schemaFactory((mode) => objectFor(mode, { id: z.string() }));
const get: RequestDescriptor = {
  operationId: "getThing",
  method: "GET",
  path: "/things/{id}",
  pathParams: { id: "1" },
  security: [],
  idempotent: "always",
  successStatus: 200,
  responseSchema: thing,
};

function clientReturning(response: Response, config: ClientConfig = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response);
  return { fetch, client: new HttpClient({ fetch, retry: { maxRetries: 0 }, ...config }, { baseUrl: "http://api.test" }) };
}
const text = (body: string, status = 200, contentType = "application/json") =>
  new Response(body, { status, headers: { "content-type": contentType, "x-request-id": "req-1" } });

describe("buildUrl", () => {
  it("encodes path params and keeps a base path", () => {
    expect(buildUrl("http://x.test/api/", "/things/{id}", { id: "a/b ?#" })).toBe("http://x.test/api/things/a%2Fb%20%3F%23");
  });

  it("repeats array keys and skips missing values", () => {
    expect(buildUrl("http://x.test", "/t", {}, { status: ["a", "b"], limit: 0, flag: false, none: undefined, empty: [] })).toBe(
      "http://x.test/t?status=a&status=b&limit=0&flag=false",
    );
  });

  it.each(["", ".", "..", undefined as unknown as string])("rejects the path param %j", (id) => {
    expect(() => buildUrl("http://x.test", "/things/{id}", { id })).toThrow(ConfigurationError);
  });
});

describe("requests", () => {
  it("sends a JSON body, and caller headers win", async () => {
    const { client, fetch } = clientReturning(text('{"id":"1"}'));
    await client.request({ ...get, method: "POST", body: { a: 1 } }, { headers: { Accept: "application/vnd+json" } });
    const [, init] = fetch.mock.calls[0]!;
    expect(init?.body).toBe('{"a":1}');
    const headers = init?.headers as Headers;
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("accept")).toBe("application/vnd+json");
  });

  it("never follows redirects", async () => {
    const redirect = new Response(null, { status: 302, headers: { location: "http://elsewhere.test/" } });
    const { client, fetch } = clientReturning(redirect);
    await expect(client.request(get)).rejects.toThrow("Redirects are not followed");
    expect(fetch.mock.calls[0]![1]?.redirect).toBe("manual");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("returns nothing for an operation without content", async () => {
    const { client } = clientReturning(new Response(null, { status: 204 }));
    const { responseSchema: _, ...noContent } = get;
    await expect(client.request(noContent)).resolves.toBeUndefined();
  });
});

describe("validation modes", () => {
  const extra = () => text('{"id":"1","extra":true}');

  it("compatible keeps unknown fields", async () => {
    await expect(clientReturning(extra()).client.request(get)).resolves.toEqual({ id: "1", extra: true });
  });

  it("strict rejects unknown fields", async () => {
    await expect(clientReturning(extra(), { validation: "strict" }).client.request(get)).rejects.toMatchObject({
      kind: "schema_mismatch",
    });
  });

  it("off returns the body unchecked", async () => {
    await expect(clientReturning(text('{"id":7}'), { validation: "off" }).client.request(get)).resolves.toEqual({ id: 7 });
  });

  it("memoizes one schema per mode", () => {
    expect(thing("strict")).toBe(thing("strict"));
    expect(thing("strict")).not.toBe(thing("compatible"));
  });
});

describe("response errors", () => {
  it("reports invalid JSON without quoting the body", async () => {
    const error: any = await clientReturning(text('{"secret":"hunter2"')).client.request(get).catch((caught) => caught);
    expect(error).toBeInstanceOf(ResponseValidationError);
    expect(error).toMatchObject({ kind: "invalid_json", context: { statusCode: 200, requestId: "req-1" } });
    expect(error.cause).toBeUndefined();
    expect(`${error.message} ${JSON.stringify(error.context)}`).not.toContain("hunter2");
  });

  it("reports an unexpected content type", async () => {
    await expect(clientReturning(text("<html>", 200, "text/html")).client.request(get)).rejects.toMatchObject({
      kind: "unexpected_content_type",
    });
  });

  it("never includes raw values in schema issues", async () => {
    const error: any = await clientReturning(text('{"id":987654321}')).client.request(get).catch((caught) => caught);
    expect(error.context.issues).toEqual([{ path: "id", message: expect.any(String) }]);
    expect(`${error.message} ${JSON.stringify(error.context)}`).not.toContain("987654321");
  });

  it.each([
    [400, ApiError],
    [401, AuthenticationError],
    [403, AuthorizationError],
    [404, NotFoundError],
    [409, ConflictError],
    [422, ApiError],
    [429, RateLimitError],
    [500, ServerError],
    [503, ServerError],
  ])("maps HTTP %i to %o", async (status, ErrorClass) => {
    const envelope = JSON.stringify({ error: { type: "some_type", message: "why", requestId: "req-1" } });
    const error: any = await clientReturning(text(envelope, status)).client.request(get).catch((caught) => caught);
    expect(error.constructor).toBe(ErrorClass);
    expect(error).toMatchObject({ statusCode: status, body: { error: { type: "some_type" } } });
  });

  it("survives a non-JSON error page", async () => {
    await expect(clientReturning(text("<h1>Bad gateway</h1>", 502, "text/html")).client.request(get)).rejects.toMatchObject({
      name: "ServerError",
      body: undefined,
    });
  });
});
