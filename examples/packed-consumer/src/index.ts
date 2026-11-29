// A customer's application. It knows the SDK only through the installed packages.
import assert from "node:assert/strict";
import { NotFoundError, PaymentClient, type SdkEvent } from "payment-sdk";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}`);
  return value;
}

const events: SdkEvent[] = [];
const client = new PaymentClient({
  baseUrl: required("BASE_URL"),
  auth: { oauth2: { clientId: required("CLIENT_ID"), clientSecret: required("CLIENT_SECRET") } },
  validation: "strict",
  onEvent: (event) => events.push(event),
});

const customer = await client.customers.createCustomer({ name: "Katherine Johnson", email: "katherine@example.com" });
const payment = await client.payments.createPayment({ customerId: customer.id, amount: 5000, currency: "EUR" });
assert.deepEqual(await client.payments.getPayment(payment.id), payment);
const page = await client.payments.listPayments({ customerId: customer.id });
assert.equal(page.data.length, 1);
await assert.rejects(client.payments.getPayment("00000000-0000-4000-8000-000000000000"), NotFoundError);

for (const name of ["payment-sdk", "@mini/sdk-runtime", "zod"]) console.log(`${name} -> ${import.meta.resolve(name)}`);
console.log(`created and read back payment ${payment.id} (${events.length} lifecycle events)`);
console.log("packed consumer: ok");
