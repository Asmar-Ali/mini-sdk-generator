// Matrix: HTTP 500. The server may have done part of the work, so there is no retry,
// even for a GET.
import assert from "node:assert/strict";
import { ServerError } from "payment-sdk";
import { createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  await api.inject({ scenario: "http-500" });
  const log = recorder();
  const client = createClient(api.baseUrl, { onEvent: log.onEvent });

  const error = await rejection(client.payments.listPayments(), ServerError);
  assert.equal(error.statusCode, 500);
  assert.equal(error.context.retryable, false);
  assert.ok(error.context.requestId);
  assert.equal(log.attempts(), 1);
  log.print();
  done();
} finally {
  await api.close();
}
