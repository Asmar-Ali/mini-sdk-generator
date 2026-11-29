import { describe, expect, it, vi } from "vitest";
import {
  backoffDelayMs,
  ConfigurationError,
  NetworkError,
  parseRetryAfterMs,
  RateLimitError,
  ServerError,
  TimeoutError,
  type RequestDescriptor,
} from "../src/index.js";
import {
  createWithKey,
  createWithoutKey,
  failure,
  get,
  networkError,
  ok,
  script,
  settle,
  setup,
  useFakeClock,
} from "./helpers.js";

useFakeClock();

describe("retry eligibility per method", () => {
  it.each([
    ["GET", "always", 3],
    ["PUT", "always", 3],
    ["DELETE", "always", 3],
    ["POST", "with-key", 3],
    ["PATCH", "with-key", 3],
    ["POST", "never", 1],
    ["PATCH", "never", 1],
  ] as const)("%s (%s) makes %i attempt(s) against a 503", async (method, idempotent, attempts) => {
    const fetch = script(failure(503));
    const { client } = setup(fetch);
    const descriptor: RequestDescriptor = { ...createWithKey, method, idempotent };
    const error = await settle(client.request(descriptor));
    expect(error).toBeInstanceOf(ServerError);
    expect(fetch).toHaveBeenCalledTimes(attempts);
    expect(error.context).toMatchObject({ attempt: attempts, retryable: idempotent !== "never" });
  });

  it.each([429, 502, 503, 504])("retries HTTP %i", async (status) => {
    const fetch = script(failure(status), ok());
    await expect(settle(setup(fetch).client.request(get))).resolves.toEqual({ id: "1" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([400, 401, 403, 404, 409, 422, 500, 501])("never retries HTTP %i", async (status) => {
    const fetch = script(failure(status));
    const error = await settle(setup(fetch).client.request(get));
    expect(error).toMatchObject({ statusCode: status, context: { retryable: false } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(["ECONNREFUSED", "ECONNRESET", "UND_ERR_SOCKET"])("retries the network error %s", async (code) => {
    const fetch = script(networkError(code));
    const error = await settle(setup(fetch).client.request(get));
    expect(error).toBeInstanceOf(NetworkError);
    expect(error).toMatchObject({ code, context: { attempt: 3, retryable: true } });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each(["ENOTFOUND", "EAI_AGAIN"])("does not retry the DNS failure %s", async (code) => {
    const fetch = script(networkError(code));
    const error = await settle(setup(fetch).client.request(get));
    expect(error).toMatchObject({ code, context: { retryable: false } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a network error", networkError("ECONNRESET")],
    ["a timeout", "hang"],
    ["a 429", failure(429)],
  ] as const)("does not repeat a non-idempotent operation after %s", async (_label, step) => {
    const fetch = script(step);
    const error = await settle(setup(fetch).client.request(createWithoutKey));
    expect(error.context.retryable).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("retries an interrupted response body", async () => {
    const broken = () =>
      new Response(new ReadableStream({ start: (controller) => controller.error(networkError("ECONNRESET")) }), {
        headers: { "content-type": "application/json" },
      });
    const fetch = script(broken, ok());
    await expect(settle(setup(fetch).client.request(get))).resolves.toEqual({ id: "1" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("respects maxRetries: 0", async () => {
    const fetch = script(failure(503));
    await settle(setup(fetch, { retry: { maxRetries: 0 } }).client.request(get));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("backoff", () => {
  const sequence = (random: number) =>
    [1, 2, 3, 4, 5, 6].map((retry) => backoffDelayMs(retry, { initialDelayMs: 500, maxDelayMs: 5_000 }, () => random));

  it("doubles up to the cap, with full jitter", () => {
    expect(sequence(1)).toEqual([500, 1000, 2000, 4000, 5000, 5000]);
    expect(sequence(0.5)).toEqual([250, 500, 1000, 2000, 2500, 2500]);
    expect(sequence(0)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("actually waits between attempts", async () => {
    const sentAt: number[] = [];
    const fetch = script(() => {
      sentAt.push(Date.now());
      return failure(503);
    });
    const { client, delays } = setup(fetch, { retry: { maxRetries: 4 }, totalTimeoutMs: 60_000 });
    await settle(client.request(get));
    expect(delays()).toEqual([500, 1000, 2000, 4000]);
    expect(sentAt.slice(1).map((time, index) => time - sentAt[index]!)).toEqual([500, 1000, 2000, 4000]);
  });
});

describe("Retry-After", () => {
  const now = Date.parse("2026-03-01T00:00:00Z");

  it.each([
    ["0", 0],
    ["2", 2000],
    [" 7 ", 7000],
    ["Sun, 01 Mar 2026 00:00:05 GMT", 5000],
    ["Sunday, 01-Mar-26 00:00:05 GMT", 5000],
    ["Sun Mar  1 00:00:05 2026", 5000],
    ["Sat, 28 Feb 2026 23:00:00 GMT", 0],
  ])("parses %j", (header, expected) => expect(parseRetryAfterMs(header, now)).toBe(expected));

  it.each([null, "", "soon", "-1", "1.5", "2s", "2026-03-01", "Sun, never GMT"])("ignores %j", (header) =>
    expect(parseRetryAfterMs(header, now)).toBeUndefined(),
  );

  it.each([
    ["a larger value wins over backoff", "2", 2000],
    ["a smaller value does not shorten backoff", "0", 500],
    ["an invalid value falls back to backoff", "garbage", 500],
    ["an HTTP date is honored", "Sun, 01 Mar 2026 00:00:03 GMT", 3000],
  ])("%s", async (_label, header, delay) => {
    const { client, delays } = setup(script(failure(429, { "retry-after": header }), ok()));
    await settle(client.request(get));
    expect(delays()).toEqual([delay]);
  });

  it("is exposed on RateLimitError", async () => {
    const { client } = setup(script(failure(429, { "retry-after": "3" })), { retry: { maxRetries: 0 } });
    const error = await settle(client.request(get));
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error.retryAfterMs).toBe(3000);
  });
});

describe("overall deadline", () => {
  it("gives up at once when Retry-After is beyond it", async () => {
    const fetch = script(failure(429, { "retry-after": "60" }));
    const { client, delays } = setup(fetch);
    // No timers are advanced: the error must arrive without any waiting.
    await expect(client.request(get)).rejects.toMatchObject({ name: "RateLimitError", retryAfterMs: 60_000 });
    expect(delays()).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not start a backoff that would end past it", async () => {
    const fetch = script(failure(503));
    const { client, delays } = setup(fetch, { timeoutMs: 1000, totalTimeoutMs: 1200, retry: { maxRetries: 5 } });
    const error = await settle(client.request(get));
    expect(delays()).toEqual([500]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(error).toMatchObject({ statusCode: 503, context: { durationMs: 500 } });
  });

  it("cuts the last attempt short and reports scope total", async () => {
    const fetch = script("hang");
    const { client, events } = setup(fetch, { timeoutMs: 10_000, totalTimeoutMs: 25_000, random: () => 0 });
    const error = await settle(client.request(get));
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error).toMatchObject({ scope: "total", context: { attempt: 3, durationMs: 25_000, retryable: false } });
    expect(events.filter((event) => event.type === "attempt.end")).toHaveLength(3);
  });
});

describe("attempt timeout", () => {
  it("reports scope attempt and is retryable", async () => {
    const fetch = script("hang");
    const error = await settle(setup(fetch, { timeoutMs: 1000, retry: { maxRetries: 1 } }).client.request(get));
    expect(error).toMatchObject({ name: "TimeoutError", scope: "attempt", context: { attempt: 2, retryable: true } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("also covers reading the body", async () => {
    const stalled = (_url: string, init: RequestInit) =>
      new Response(
        new ReadableStream({
          start: (controller) => init.signal!.addEventListener("abort", () => controller.error(init.signal!.reason)),
        }),
        { headers: { "content-type": "application/json" } },
      );
    const error = await settle(setup(script(stalled), { timeoutMs: 1000, retry: { maxRetries: 0 } }).client.request(get));
    expect(error).toMatchObject({ scope: "attempt", context: { statusCode: 200 } });
  });

  it("can be overridden for one call", async () => {
    const error = await settle(setup(script("hang"), { retry: { maxRetries: 0 } }).client.request(get, { timeoutMs: 50 }));
    expect(error.context.durationMs).toBe(50);
  });

  it("is still bounded by the overall deadline when overridden", async () => {
    const error = await settle(setup(script("hang")).client.request(get, { timeoutMs: 90_000 }));
    expect(error).toMatchObject({ scope: "total", context: { durationMs: 30_000 } });
  });

  it("rejects an invalid override before sending", async () => {
    const fetch = script(ok());
    await expect(setup(fetch).client.request(get, { timeoutMs: -1 })).rejects.toBeInstanceOf(ConfigurationError);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("caller abort", () => {
  it("sends nothing if already aborted", async () => {
    const fetch = script(ok());
    const signal = AbortSignal.abort();
    await expect(setup(fetch).client.request(get, { signal })).rejects.toBe(signal.reason);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rethrows the native reason during a request, without retrying", async () => {
    const fetch = script("hang");
    const controller = new AbortController();
    const { client, events } = setup(fetch);
    const result = client.request(get, { signal: controller.signal }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    expect(await result).toBe(controller.signal.reason);
    expect(controller.signal.reason.name).toBe("AbortError");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(events.at(-2)).toMatchObject({ type: "attempt.end", error: "AbortError" });
    expect(events.at(-1)).toMatchObject({ type: "request.end", ok: false });
  });

  it("ends a backoff wait immediately, keeping a custom reason", async () => {
    const fetch = script(failure(503));
    const controller = new AbortController();
    const result = setup(fetch).client.request(get, { signal: controller.signal }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    const reason = new Error("user left the page");
    controller.abort(reason);
    expect(await result).toBe(reason);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("idempotency keys", () => {
  const keysOf = (fetch: ReturnType<typeof script>) =>
    fetch.mock.calls.map(([, init]) => (init!.headers as Headers).get("idempotency-key"));

  it("generates one key per call and reuses it on every attempt", async () => {
    const fetch = script(failure(503));
    const { client } = setup(fetch);
    const first = await settle(client.request(createWithKey));
    const second = await settle(client.request(createWithKey));
    const keys = keysOf(fetch);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(keys.slice(0, 3))).toEqual(new Set([first.context.idempotencyKey]));
    expect(new Set(keys.slice(3))).toEqual(new Set([second.context.idempotencyKey]));
    expect(first.context.idempotencyKey).not.toBe(second.context.idempotencyKey);
  });

  it("uses the caller's key", async () => {
    const fetch = script(ok());
    await settle(setup(fetch).client.request(createWithKey, { idempotencyKey: "order-42" }));
    expect(keysOf(fetch)).toEqual(["order-42"]);
  });

  it("sends none for other operations", async () => {
    const fetch = script(ok());
    const { client } = setup(fetch);
    await client.request(get);
    await client.request(createWithoutKey);
    expect(keysOf(fetch)).toEqual([null, null]);
  });

  it.each([
    ["an operation without the header", createWithoutKey, "key"],
    ["an empty key", createWithKey, ""],
    ["a key with a newline", createWithKey, "a\nb"],
    ["an oversized key", createWithKey, "k".repeat(256)],
  ])("rejects %s before sending", async (_label, descriptor, idempotencyKey) => {
    const fetch = script(ok());
    await expect(setup(fetch).client.request(descriptor, { idempotencyKey })).rejects.toBeInstanceOf(ConfigurationError);
    expect(fetch).not.toHaveBeenCalled();
  });
});
