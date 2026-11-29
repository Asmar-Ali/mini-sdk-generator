// Experiment (M2): valid credentials without the needed scope get 403, with no retry.
import assert from "node:assert/strict";
import { AuthorizationError, PaymentClient, type SdkEvent } from "payment-sdk";
import { done, oauthClient, startApi, timeline } from "./support.js";

const { store, baseUrl, close } = await startApi();
try {
  const events: SdkEvent[] = [];
  const client = new PaymentClient({
    baseUrl,
    auth: { oauth2: oauthClient("lab-readonly") },
    onEvent: (event) => events.push(event),
  });
  const customerId = store.customers[0]!.id;
  const stored = store.payments.length;

  await assert.rejects(client.payments.createPayment({ customerId, amount: 100, currency: "EUR" }), (error) => {
    assert.ok(error instanceof AuthorizationError);
    console.log(error.name, error.message);
    assert.equal(error.context.retryable, false);
    return true;
  });
  console.log(timeline(events));
  assert.equal(events.filter((event) => event.type === "attempt.start").length, 1);
  assert.equal(store.payments.length, stored);
  done();
} finally {
  await close();
}
