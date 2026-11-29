// Matrix: an HTML error page from something in front of the API. Still a ServerError,
// with the start of the page in the context.
import assert from "node:assert/strict";
import { ServerError } from "payment-sdk";
import { createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  await api.inject({ scenario: "html-body", status: 502, count: 3 });
  const log = recorder();
  const client = createClient(api.baseUrl, { onEvent: log.onEvent, retry: { initialDelayMs: 50 } });

  const error = await rejection(client.payments.listPayments(), ServerError);
  console.log(`bodySnippet: ${error.context.bodySnippet}`);
  assert.equal(error.statusCode, 502);
  assert.equal(error.body, undefined);
  assert.match(error.context.bodySnippet ?? "", /502 Bad Gateway/);
  assert.equal(log.attempts(), 3);
  log.print();
  done();
} finally {
  await api.close();
}
