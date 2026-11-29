// Matrix: null in a non-nullable field. One bad record fails the whole page.
import assert from "node:assert/strict";
import { ResponseValidationError } from "payment-sdk";
import { createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  const log = recorder();
  for (const validation of ["compatible", "strict"] as const) {
    console.log(`--- validation: "${validation}" ---`);
    await api.inject({ scenario: "null-field", field: "currency" });
    const client = createClient(api.baseUrl, { validation, onEvent: log.onEvent });
    const error = await rejection(client.payments.listPayments(), ResponseValidationError);
    assert.equal(error.kind, "schema_mismatch");
    assert.deepEqual(error.context.issues?.map((issue) => issue.path), ["data.0.currency"]);
    log.print();
  }

  console.log('--- validation: "off" ---');
  await api.inject({ scenario: "null-field", field: "currency" });
  const page = await createClient(api.baseUrl, { validation: "off", onEvent: log.onEvent }).payments.listPayments();
  console.log(`currency typed as string, actually: ${page.data[0]!.currency}`);
  assert.equal(page.data[0]!.currency, null);
  log.print();
  done();
} finally {
  await api.close();
}
