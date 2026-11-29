// Experiment (M2): the spec names the wrong API key header. The spec is valid, the SDK
// compiles, cURL works, and the SDK gets 401.
import assert from "node:assert/strict";
import { AuthenticationError, type SdkEvent } from "payment-sdk";
import { apiKey, done, generateVariantSdk, recordingFetch, startApi, timeline } from "./support.js";

const sdk = await generateVariantSdk("wrong-header-sdk", (document) => {
  document.components.securitySchemes.apiKeyAuth.name = "X-Api-Token";
});
const { baseUrl, close } = await startApi();
const key = apiKey("full");

try {
  const curl = await fetch(`${baseUrl}/v1/payments`, { headers: { "X-API-Key": key } });
  console.log("the customer's cURL request (X-API-Key):", curl.status);
  assert.equal(curl.status, 200);

  const wire = recordingFetch();
  const events: SdkEvent[] = [];
  const client = new sdk.PaymentClient({
    baseUrl,
    auth: { apiKeyAuth: { apiKey: key } },
    fetch: wire.fetch,
    onEvent: (event) => events.push(event),
  });
  await assert.rejects(client.payments.listPayments(), (error) => {
    assert.ok(error instanceof sdk.AuthenticationError || error instanceof AuthenticationError);
    console.log("SDK call:", error.name, error.message);
    console.log("requestId:", error.context.requestId, "attempts:", error.context.attempt);
    assert.ok(!`${error.message}${JSON.stringify(error)}`.includes(key), "the key must not appear in the error");
    return true;
  });
  console.log(timeline(events));
  console.log("headers the SDK sent:", wire.requests[0]!.headerNames.join(", "));
  assert.ok(wire.requests[0]!.headerNames.includes("x-api-token"));

  const workaround = await client.payments.listPayments(undefined, { headers: { "X-API-Key": key } });
  console.log("workaround via options.headers:", workaround.data.length, "payments");
  done();
} finally {
  await close();
}
