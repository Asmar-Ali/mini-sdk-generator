// Matrix: the caller cancels during a retry wait. The native AbortError comes back at
// once and nothing more is sent.
import assert from "node:assert/strict";
import { createClient, done, recorder, recordingFetch, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  await api.inject({ scenario: "http-503", count: 3 });
  const log = recorder();
  const wire = recordingFetch();
  const controller = new AbortController();
  const client = createClient(api.baseUrl, {
    fetch: wire.fetch,
    retry: { initialDelayMs: 2_000 },
    random: () => 1,
    onEvent: (event) => {
      log.onEvent(event);
      if (event.type === "retry.scheduled") setTimeout(() => controller.abort(), 100);
    },
  });

  const started = performance.now();
  const error = await rejection(client.payments.listPayments(undefined, { signal: controller.signal }), DOMException);
  const elapsed = Math.round(performance.now() - started);
  assert.equal(error.name, "AbortError");
  assert.equal(error, controller.signal.reason);
  assert.ok(elapsed < 1_000, `took ${elapsed} ms`);
  log.print();

  // Wait past the moment the retry would have been sent.
  await new Promise((resolve) => setTimeout(resolve, 2_200));
  console.log(`requests sent: ${wire.requests.length}`);
  assert.equal(wire.requests.length, 1);
  done();
} finally {
  await api.close();
}
