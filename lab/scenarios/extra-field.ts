// Matrix: an extra field, as when the API ships an addition before the spec does.
// Compatible mode accepts and keeps it; strict mode rejects it.
import assert from "node:assert/strict";
import { ResponseValidationError } from "payment-sdk";
import { createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  const log = recorder();
  const id = api.store.payments[0]!.id;

  console.log('--- validation: "compatible" ---');
  await api.inject({ scenario: "extra-field", field: "riskScore" });
  const payment = await createClient(api.baseUrl, { onEvent: log.onEvent }).payments.getPayment(id);
  console.log("kept on the returned object:", (payment as unknown as Record<string, unknown>).riskScore);
  assert.equal((payment as unknown as Record<string, unknown>).riskScore, "unexpected");
  log.print();

  console.log('--- validation: "strict" ---');
  await api.inject({ scenario: "extra-field", field: "riskScore" });
  const strict = createClient(api.baseUrl, { validation: "strict", onEvent: log.onEvent });
  const error = await rejection(strict.payments.getPayment(id), ResponseValidationError);
  assert.equal(error.kind, "schema_mismatch");
  assert.match(error.context.issues![0]!.message, /riskScore/);
  log.print();
  done();
} finally {
  await api.close();
}
