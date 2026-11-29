// Matrix: malformed JSON on a 200. A typed validation error, not a SyntaxError.
import assert from "node:assert/strict";
import { ResponseValidationError } from "payment-sdk";
import { createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  await api.inject({ scenario: "malformed-json" });
  const log = recorder();
  const client = createClient(api.baseUrl, { onEvent: log.onEvent });

  const error = await rejection(client.payments.listPayments(), ResponseValidationError);
  assert.equal(error.kind, "invalid_json");
  assert.equal(error.context.statusCode, 200);
  // A successful body is customer data, so none of it is copied into the error.
  assert.equal(error.context.bodySnippet, undefined);
  assert.equal(error.context.cause, undefined);
  assert.equal(log.attempts(), 1);
  log.print();
  done();
} finally {
  await api.close();
}
