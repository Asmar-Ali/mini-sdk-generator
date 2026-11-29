// Experiment (M2): 100 concurrent calls with a cold token cache make one token request.
import assert from "node:assert/strict";
import { PaymentClient, type SdkEvent } from "payment-sdk";
import { done, oauthClient, recordingFetch, startApi, timeline } from "./support.js";

const { baseUrl, close } = await startApi();
try {
  const wire = recordingFetch();
  const events: SdkEvent[] = [];
  const client = new PaymentClient({
    baseUrl,
    auth: { oauth2: oauthClient("lab-client") },
    fetch: wire.fetch,
    onEvent: (event) => events.push(event),
  });

  const pages = await Promise.all(Array.from({ length: 100 }, () => client.payments.listPayments()));
  const tokenRequests = wire.requests.filter((request) => request.url.pathname === "/oauth/token").length;
  const outcomes = events.flatMap((event) => (event.type === "token.fetch" ? [event.outcome] : []));
  const count = (outcome: string) => outcomes.filter((candidate) => candidate === outcome).length;

  console.log("successful calls:", pages.length);
  console.log("token requests:", tokenRequests);
  console.log(`token.fetch events: ok=${count("ok")} joined=${count("joined")} error=${count("error")}`);
  assert.equal(tokenRequests, 1);
  assert.deepEqual([count("ok"), count("joined")], [1, 99]);

  // The call that fetched the token and one that joined it.
  const callWith = (outcome: string) => events.find((event) => event.type === "token.fetch" && event.outcome === outcome)!.callId;
  const shown = [callWith("ok"), callWith("joined")];
  console.log(timeline(events.filter((event) => shown.includes(event.callId))));
  done();
} finally {
  await close();
}
