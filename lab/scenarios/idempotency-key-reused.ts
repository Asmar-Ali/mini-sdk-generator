// Matrix: same key, different body. The API refuses with 422 and nothing is created.
import assert from "node:assert/strict";
import { ApiError } from "payment-sdk";
import { createClient, done, newPayment, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  const log = recorder();
  const client = createClient(api.baseUrl, { onEvent: log.onEvent });
  const payments = api.store.payments.length;
  const options = { idempotencyKey: "order-42" };

  await client.payments.createPayment(newPayment(api.store), options);
  log.print();
  const error = await rejection(client.payments.createPayment({ ...newPayment(api.store), amount: 1 }, options), ApiError);
  assert.deepEqual([error.name, error.statusCode, error.body?.error.type], ["ApiError", 422, "idempotency_key_reused"]);
  assert.equal(log.attempts(), 1);
  assert.equal(api.store.payments.length, payments + 1);
  log.print();
  done();
} finally {
  await api.close();
}
