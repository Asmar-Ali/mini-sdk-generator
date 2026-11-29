// Matrix: payment committed, response lost. The retry carries the same idempotency key,
// gets the original payment back, and exactly one payment exists.
import assert from "node:assert/strict";
import { NetworkError } from "payment-sdk";
import { createClient, done, newPayment, recorder, recordingFetch, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  const log = recorder();
  const wire = recordingFetch();
  const client = createClient(api.baseUrl, { onEvent: log.onEvent, fetch: wire.fetch, retry: { initialDelayMs: 50 } });
  const payments = api.store.payments.length;

  await api.inject({ scenario: "commit-then-drop", method: "POST", match: "/v1/payments" });
  const payment = await client.payments.createPayment(newPayment(api.store));
  log.print();

  const keys = wire.requests.map((request) => request.idempotencyKey);
  console.log(`attempts: ${keys.length}, keys sent: ${keys.join(", ")}`);
  console.log(`payments created: ${api.store.payments.length - payments}`);
  assert.equal(keys.length, 2);
  assert.ok(keys[0] && keys[0] === keys[1]);
  assert.equal(api.store.payments.length, payments + 1);
  assert.equal(payment.id, api.store.payments.at(-1)!.id);

  console.log("\nThe same fault on a write without a key (createCustomer):");
  const customers = api.store.customers.length;
  await api.inject({ scenario: "commit-then-drop", method: "POST", match: "/v1/customers" });
  const error = await rejection(client.customers.createCustomer({ name: "K", email: "k@example.com" }), NetworkError);
  log.print();
  console.log(`the call failed, yet customers created: ${api.store.customers.length - customers}`);
  assert.equal(error.context.retryable, false);
  assert.equal(api.store.customers.length, customers + 1);
  done();
} finally {
  await api.close();
}
