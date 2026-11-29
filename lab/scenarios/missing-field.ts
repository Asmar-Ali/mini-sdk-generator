// Matrix: a required field is missing.
import assert from "node:assert/strict";
import { ResponseValidationError } from "payment-sdk";
import { createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  const log = recorder();
  const id = api.store.payments[0]!.id;
  for (const validation of ["compatible", "strict"] as const) {
    console.log(`--- validation: "${validation}" ---`);
    await api.inject({ scenario: "missing-field", field: "createdAt" });
    const client = createClient(api.baseUrl, { validation, onEvent: log.onEvent });
    const error = await rejection(client.payments.getPayment(id), ResponseValidationError);
    assert.equal(error.kind, "schema_mismatch");
    assert.deepEqual(error.context.issues?.map((issue) => issue.path), ["createdAt"]);
    log.print();
  }

  console.log('--- validation: "off" ---');
  await api.inject({ scenario: "missing-field", field: "createdAt" });
  const payment = await createClient(api.baseUrl, { validation: "off", onEvent: log.onEvent }).payments.getPayment(id);
  console.log(`new Date(payment.createdAt): ${new Date(payment.createdAt).toString()}`);
  assert.equal(payment.createdAt, undefined);
  log.print();
  done();
} finally {
  await api.close();
}
