// Matrix: revoked API key. AuthenticationError, no retry.
import assert from "node:assert/strict";
import { AuthenticationError } from "payment-sdk";
import { apiKey, createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  const log = recorder();
  const key = apiKey("revoked");
  const client = createClient(api.baseUrl, { auth: { apiKeyAuth: { apiKey: key } }, onEvent: log.onEvent });

  const error = await rejection(client.payments.listPayments(), AuthenticationError);
  assert.equal(error.body?.error.message, "API key has been revoked");
  assert.equal(error.context.retryable, false);
  assert.equal(log.attempts(), 1);
  assert.ok(!`${error.message}${JSON.stringify(error)}${error.stack}`.includes(key), "the key must not appear in the error");
  log.print();
  done();
} finally {
  await api.close();
}
