// Matrix: a new enum value. Both validating modes reject it (D9), and one such record
// makes the whole page unreadable.
import assert from "node:assert/strict";
import { ResponseValidationError } from "payment-sdk";
import { createClient, done, recorder, rejection, startApi } from "./support.js";

const api = await startApi();
try {
  const log = recorder();
  for (const validation of ["compatible", "strict"] as const) {
    console.log(`--- validation: "${validation}" ---`);
    await api.inject({ scenario: "unknown-enum" });
    const client = createClient(api.baseUrl, { validation, onEvent: log.onEvent });
    const error = await rejection(client.payments.listPayments(), ResponseValidationError);
    assert.equal(error.kind, "schema_mismatch");
    assert.deepEqual(error.context.issues?.map((issue) => issue.path), ["data.0.status"]);
    log.print();
  }

  console.log('--- validation: "off", the only way to read the page ---');
  await api.inject({ scenario: "unknown-enum" });
  const page = await createClient(api.baseUrl, { validation: "off", onEvent: log.onEvent }).payments.listPayments();
  const label = (status: (typeof page.data)[number]["status"]): string => {
    // Exhaustive according to the types, so the compiler asks for no default.
    switch (status) {
      case "pending":
        return "waiting";
      case "completed":
        return "paid";
      case "failed":
        return "declined";
      case "refunded":
        return "returned";
    }
  };
  const labels = page.data.map((payment) => `${payment.status} -> ${label(payment.status)}`);
  console.log(labels.join(", "));
  assert.deepEqual(labels, ["disputed -> undefined", "pending -> waiting"]);
  log.print();
  done();
} finally {
  await api.close();
}
