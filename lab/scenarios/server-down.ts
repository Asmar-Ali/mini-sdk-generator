// Matrix: server down. A GET is retried a bounded number of times; a POST without an
// idempotency key is sent once.
import assert from "node:assert/strict";
import { NetworkError } from "payment-sdk";
import { createClient, done, newPayment, recorder, rejection, startApi } from "./support.js";

const { store, baseUrl, close } = await startApi();
// Stop the API. Nothing listens on its port any more.
await close();

const log = recorder();
const client = createClient(baseUrl, { onEvent: log.onEvent, retry: { initialDelayMs: 100 } });

const get = await rejection(client.payments.listPayments(), NetworkError);
assert.deepEqual([get.name, get.code, get.context.attempt], ["NetworkError", "ECONNREFUSED", 3]);
assert.equal(log.attempts(), 3);
log.print();

console.log("\ncreateCustomer has no Idempotency-Key header:");
const post = await rejection(client.customers.createCustomer({ name: "K", email: "k@example.com" }), NetworkError);
assert.equal(log.attempts(), 1);
assert.equal(post.context.retryable, false);
log.print();

console.log("\ncreatePayment declares one, so it is safe to retry:");
const keyed = await rejection(client.payments.createPayment(newPayment(store)), NetworkError);
assert.equal(log.attempts(), 3);
assert.ok(keyed.context.idempotencyKey);
log.print();
done();
