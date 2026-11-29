// Matrix: Retry-After beyond the deadline. Waiting could not help, so the error is thrown
// at once and carries the server's delay.
import assert from "node:assert/strict";
import { RateLimitError } from "payment-sdk";
import { createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  await api.inject({ scenario: "http-429", retryAfter: "60" });
  const log = recorder();
  const client = createClient(api.baseUrl, { onEvent: log.onEvent, totalTimeoutMs: 30_000 });

  const error = await rejection(client.payments.listPayments(), RateLimitError);
  console.log(`retryAfterMs: ${error.retryAfterMs}, retryable: ${error.context.retryable}`);
  assert.equal(error.retryAfterMs, 60_000);
  assert.equal(error.context.retryable, true);
  assert.ok(error.context.durationMs < 1_000, `took ${error.context.durationMs} ms`);
  assert.equal(log.attempts(), 1);
  assert.equal(log.of("retry.scheduled").length, 0);
  log.print();
  done();
} finally {
  await api.close();
}
