// Matrix: invalid Retry-After. The header is ignored and the normal backoff applies.
import assert from "node:assert/strict";
import { createClient, done, recorder, startApi } from "./support.js";

const api = await startApi();
try {
  // Date.parse would accept some of these, which is why the runtime checks the shape.
  for (const retryAfter of ["soon", "-1", "1.5"]) {
    await api.inject({ scenario: "http-429", retryAfter });
    const log = recorder();
    // random() is pinned to its maximum, so the backoff delay is exact.
    const client = createClient(api.baseUrl, { onEvent: log.onEvent, retry: { initialDelayMs: 200 }, random: () => 1 });

    await client.payments.listPayments();
    assert.deepEqual(log.of("retry.scheduled").map((event) => event.delayMs), [200]);
    log.print();
  }
  done();
} finally {
  await api.close();
}
