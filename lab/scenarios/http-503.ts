// Matrix: HTTP 503 then 200. One retry after a backoff, then success.
import assert from "node:assert/strict";
import { createClient, done, recorder, startApi } from "./support.js";

const api = await startApi();
try {
  await api.inject({ scenario: "http-503" });
  const log = recorder();
  const client = createClient(api.baseUrl, { onEvent: log.onEvent });

  const page = await client.payments.listPayments();
  console.log(`succeeded with ${page.data.length} payments`);
  assert.equal(log.attempts(), 2);
  assert.deepEqual(log.of("retry.scheduled").map((event) => event.reason), ["http_503"]);
  assert.deepEqual(log.of("attempt.end").map((event) => event.status), [503, 200]);
  log.print();
  done();
} finally {
  await api.close();
}
