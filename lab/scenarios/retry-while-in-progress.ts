// Finding (M2): a write that is slower than the attempt timeout is retried while the first
// request is still running. The server answers 409 and the SDK gives up, although the
// payment is about to be created. The idempotency key is what recovers it.
import assert from "node:assert/strict";
import { ConflictError, PaymentClient, type SdkEvent } from "payment-sdk";
import { apiKey, done, startApi, timeline } from "./support.js";

const { store, baseUrl, inject, close } = await startApi();
try {
  await inject({ scenario: "slow-write", delayMs: 600 });
  const events: SdkEvent[] = [];
  const client = new PaymentClient({
    baseUrl,
    auth: { apiKeyAuth: { apiKey: apiKey("full") } },
    timeoutMs: 200,
    retry: { initialDelayMs: 50 },
    onEvent: (event) => events.push(event),
  });
  const newPayment = { customerId: store.customers[0]!.id, amount: 100, currency: "EUR" };
  const stored = store.payments.length;

  const error = await client.payments.createPayment(newPayment).catch((caught: unknown) => caught);
  assert.ok(error instanceof ConflictError);
  console.log(error.name, error.message);
  console.log(timeline(events));

  await new Promise((resolve) => setTimeout(resolve, 700));
  console.log(`payments created by the failed call: ${store.payments.length - stored}`);
  assert.equal(store.payments.length, stored + 1);

  const { idempotencyKey } = error.context;
  assert.ok(idempotencyKey);
  const recovered = await client.payments.createPayment(newPayment, { idempotencyKey });
  console.log(`same call with the reported key returned payment ${recovered.id}`);
  assert.equal(recovered.id, store.payments.at(-1)!.id);
  assert.equal(store.payments.length, stored + 1);
  done();
} finally {
  await close();
}
