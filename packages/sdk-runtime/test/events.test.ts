import { describe, expect, it } from "vitest";
import { failure, get, ok, script, settle, setup, useFakeClock } from "./helpers.js";

useFakeClock();

describe("lifecycle events", () => {
  it("describes a call that retries and then succeeds", async () => {
    const { client, events } = setup(script(failure(503), ok()));
    await settle(client.request(get));
    expect(events.map(({ callId: _, t: __, ...event }) => event)).toEqual([
      { type: "request.start", operationId: "getThing" },
      { type: "attempt.start", attempt: 1 },
      { type: "attempt.end", attempt: 1, status: 503, error: "ServerError" },
      { type: "retry.scheduled", attempt: 1, delayMs: 500, reason: "http_503" },
      { type: "attempt.start", attempt: 2 },
      { type: "attempt.end", attempt: 2, status: 200 },
      { type: "response.validated", ok: true },
      { type: "request.end", ok: true, durationMs: 500 },
    ]);
    const start = Date.parse("2026-03-01T00:00:00Z");
    expect(events[0]!.t).toBe(start);
    expect(events.at(-1)!.t).toBe(start + 500);
  });

  it("reports a validation failure as one attempt", async () => {
    const { client, events } = setup(script(() => new Response("{}", { headers: { "content-type": "application/json" } })));
    await settle(client.request(get));
    expect(events.map((event) => event.type)).toEqual([
      "request.start",
      "attempt.start",
      "attempt.end",
      "response.validated",
      "request.end",
    ]);
  });

  it("skips response.validated when validation is off", async () => {
    const { client, events } = setup(script(ok()), { validation: "off" });
    await client.request(get);
    expect(events.map((event) => event.type)).not.toContain("response.validated");
  });

  it("gives concurrent calls distinct ids", async () => {
    const { client, events } = setup(script(ok()));
    await Promise.all([client.request(get), client.request(get)]);
    expect(new Set(events.map((event) => event.callId)).size).toBe(2);
  });

  it.each([
    ["throws", () => { throw new Error("listener bug"); }],
    ["rejects", async () => { throw new Error("listener bug"); }],
  ])("is unaffected by a listener that %s", async (_label, onEvent) => {
    await expect(setup(script(ok()), { onEvent }).client.request(get)).resolves.toEqual({ id: "1" });
  });
});
