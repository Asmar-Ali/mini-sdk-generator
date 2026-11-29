// Matrix: expired token. The client still believes it is valid (the server's clock is
// ahead), so it learns from a 401, refreshes once and repeats the call. A short
// TOKEN_TTL_SECONDS would not show this: see decision T1.
import assert from "node:assert/strict";
import { PaymentClient } from "payment-sdk";
import { done, oauthClient, recorder, recordingFetch, startApi } from "./support.js";

let serverClockOffsetMs = 0;
const api = await startApi({ now: () => Date.now() + serverClockOffsetMs });
try {
  const wire = recordingFetch();
  const log = recorder();
  const client = new PaymentClient({
    baseUrl: api.baseUrl,
    auth: { oauth2: oauthClient("lab-client") },
    fetch: wire.fetch,
    onEvent: log.onEvent,
  });
  const tokenRequests = () => wire.requests.filter((request) => request.url.pathname === "/oauth/token").length;

  await client.payments.listPayments();
  log.print();
  serverClockOffsetMs += 10 * 60_000;
  console.log("\nthe server's clock moves 10 minutes ahead; the token has expired");

  const id = api.store.payments[0]!.id;
  await client.payments.getPayment(id);
  assert.equal(tokenRequests(), 2);
  assert.ok(log.of("retry.scheduled").some((event) => event.reason === "token_refresh"));
  log.print();

  serverClockOffsetMs += 10 * 60_000;
  const before = tokenRequests();
  await Promise.all(Array.from({ length: 20 }, () => client.payments.getPayment(id)));
  console.log(`\n20 concurrent calls with an expired token: ${tokenRequests() - before} refresh`);
  assert.equal(tokenRequests() - before, 1);
  done();
} finally {
  await api.close();
}
