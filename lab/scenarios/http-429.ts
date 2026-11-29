// Matrix: HTTP 429 with Retry-After: 2. The SDK waits the two seconds, then retries.
import assert from "node:assert/strict";
import { createClient, done, recorder, startApi } from "./support.js";

const api = await startApi();
try {
  await api.inject({ scenario: "http-429", retryAfter: "2" });
  const log = recorder();
  const client = createClient(api.baseUrl, { onEvent: log.onEvent });

  const started = performance.now();
  await client.payments.listPayments();
  const elapsed = Math.round(performance.now() - started);
  console.log(`succeeded after ${elapsed} ms`);
  assert.ok(elapsed >= 1_950 && elapsed < 3_000, `took ${elapsed} ms`);
  assert.deepEqual(log.of("retry.scheduled").map((event) => [event.reason, event.delayMs]), [["http_429", 2_000]]);
  log.print();
  done();
} finally {
  await api.close();
}
