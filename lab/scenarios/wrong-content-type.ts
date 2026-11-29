// Matrix: wrong content type on a 200. Rejected before parsing, although the body is
// valid JSON.
import assert from "node:assert/strict";
import { ResponseValidationError } from "payment-sdk";
import { createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  await api.inject({ scenario: "wrong-content-type" });
  const log = recorder();
  const client = createClient(api.baseUrl, { onEvent: log.onEvent });

  const error = await rejection(client.payments.listPayments(), ResponseValidationError);
  assert.equal(error.kind, "unexpected_content_type");
  assert.equal(error.context.statusCode, 200);
  assert.equal(log.attempts(), 1);
  log.print();
  done();
} finally {
  await api.close();
}
