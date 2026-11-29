// Matrix: slow response. Each attempt times out, the SDK retries, and the overall
// deadline ends the call. Client budgets are scaled down 10x so the lab runs quickly.
import assert from "node:assert/strict";
import { TimeoutError } from "payment-sdk";
import { createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  await api.inject({ scenario: "latency", delayMs: 15_000, count: 3 });
  const log = recorder();
  const client = createClient(api.baseUrl, {
    onEvent: log.onEvent,
    timeoutMs: 1_000,
    totalTimeoutMs: 2_500,
    retry: { initialDelayMs: 50 },
  });

  const error = await rejection(client.payments.listPayments(), TimeoutError);
  assert.equal(error.scope, "total");
  assert.equal(error.context.attempt, 3);
  assert.ok(error.context.durationMs >= 2_400 && error.context.durationMs < 3_500, `took ${error.context.durationMs} ms`);
  assert.deepEqual(
    log.of("attempt.end").map((event) => event.error),
    ["TimeoutError", "TimeoutError", "TimeoutError"],
  );
  assert.equal(log.of("retry.scheduled").length, 2);
  log.print();
  done();
} finally {
  await api.close();
}
