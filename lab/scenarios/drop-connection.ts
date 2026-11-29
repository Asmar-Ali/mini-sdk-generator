// Matrix: connection dropped. A NetworkError, retried only when repeating is safe.
import assert from "node:assert/strict";
import { NetworkError } from "payment-sdk";
import { createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  const log = recorder();
  const client = createClient(api.baseUrl, { onEvent: log.onEvent, retry: { initialDelayMs: 50 } });

  await api.inject({ scenario: "drop-connection" });
  await client.payments.listPayments();
  console.log("GET succeeded on the second attempt");
  assert.equal(log.attempts(), 2);
  assert.deepEqual(log.of("retry.scheduled").map((event) => event.reason), ["network_error"]);
  log.print();

  const customers = api.store.customers.length;
  await api.inject({ scenario: "drop-connection" });
  const error = await rejection(client.customers.createCustomer({ name: "K", email: "k@example.com" }), NetworkError);
  console.log(`socket error code: ${error.code}`);
  assert.equal(log.attempts(), 1);
  assert.equal(api.store.customers.length, customers);
  log.print();
  done();
} finally {
  await api.close();
}
