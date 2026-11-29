// Matrix: amount as a string. The API breaks its contract; the SDK and the spec are
// unchanged, so tsc is perfectly happy.
import assert from "node:assert/strict";
import { ResponseValidationError, type ValidationMode } from "payment-sdk";
import { createClient, done, newPayment, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
const log = recorder();
const clientFor = (validation: ValidationMode) => createClient(api.baseUrl, { validation, onEvent: log.onEvent });

try {
  await api.inject({ scenario: "amount-as-string", count: 5 });

  console.log('--- validation: "off" ---');
  const payment = await clientFor("off").payments.createPayment(newPayment(api.store));
  const withFee = payment.amount + 100; // typed as number + number
  console.log("typeof payment.amount:", typeof payment.amount);
  console.log("payment.amount + 100 =", JSON.stringify(withFee));
  assert.equal(withFee as unknown, "5000100");
  log.print();

  for (const mode of ["compatible", "strict"] as const) {
    console.log(`--- validation: "${mode}" ---`);
    const before = api.store.payments.length;
    const error = await rejection(clientFor(mode).payments.createPayment(newPayment(api.store)), ResponseValidationError);
    assert.equal(error.kind, "schema_mismatch");
    assert.deepEqual(error.context.issues?.map((issue) => issue.path), ["amount"]);
    console.log("status", error.context.statusCode, "issues:", JSON.stringify(error.context.issues));
    // The SDK threw, but the write had already happened on the server.
    console.log(`payments stored on the server: ${before} before, ${api.store.payments.length} after`);
    assert.equal(api.store.payments.length, before + 1);
    log.print();
  }

  console.log("--- repeating a failed write with the same idempotency key ---");
  const client = clientFor("compatible");
  const stored = api.store.payments.length;
  const first = await rejection(client.payments.createPayment(newPayment(api.store)), ResponseValidationError);
  const { idempotencyKey } = first.context;
  assert.ok(idempotencyKey);
  await rejection(client.payments.createPayment(newPayment(api.store), { idempotencyKey }), ResponseValidationError);
  console.log(`two calls, one key: ${api.store.payments.length - stored} payment created`);
  assert.equal(api.store.payments.length, stored + 1);

  // The five queued responses are used up: the "fix" has shipped. The fault corrupts
  // responses on the way out, so the stored idempotent response was never broken.
  const recovered = await client.payments.createPayment(newPayment(api.store), { idempotencyKey });
  console.log(`after the fix, the same key returns payment ${recovered.id}`);
  assert.equal(api.store.payments.length, stored + 1);
  log.print();
  done();
} finally {
  await api.close();
}
