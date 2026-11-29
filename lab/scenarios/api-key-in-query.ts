// Experiment (M2): the spec puts the API key in the query string, but the API reads only
// the header. The call fails, and the key has travelled in the URL.
import assert from "node:assert/strict";
import type { SdkEvent } from "payment-sdk";
import { pino } from "pino";
import { apiKey, done, generateVariantSdk, recordingFetch, startApi, timeline } from "./support.js";

const sdk = await generateVariantSdk("query-key-sdk", (document) => {
  document.components.securitySchemes.apiKeyAuth = { type: "apiKey", in: "query", name: "api_key" };
});
const logLines: string[] = [];
const { baseUrl, close } = await startApi({ logger: pino({}, { write: (line: string) => void logLines.push(line) }) });
const key = apiKey("full");

try {
  const wire = recordingFetch();
  const events: SdkEvent[] = [];
  const client = new sdk.PaymentClient({
    baseUrl,
    auth: { apiKeyAuth: { apiKey: key } },
    fetch: wire.fetch,
    onEvent: (event) => events.push(event),
  });
  const error = await client.payments.listPayments().catch((caught: unknown) => caught);
  assert.ok(error instanceof sdk.AuthenticationError);
  console.log("SDK call:", error.name, error.message);

  console.log(timeline(events));
  const sent = wire.requests[0]!.url;
  console.log("key present in the request URL:", sent.searchParams.get("api_key") === key);
  console.log("an access log that records full URLs would store:", `${sent.pathname}?api_key=${key.slice(0, 8)}…`);
  console.log("what this API logs instead:", logLines.at(-1)!.trim());
  assert.equal(sent.searchParams.get("api_key"), key);
  assert.ok(!logLines.join("").includes(key), "the API log must not contain the key");
  assert.ok(!`${error.message}${JSON.stringify(error)}${error.stack}`.includes(key), "the error must not contain the key");
  done();
} finally {
  await close();
}
