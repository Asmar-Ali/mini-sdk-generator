// Start the API first: corepack pnpm api
import { PaymentClient, SDKError, type SdkEvent } from "payment-sdk";
import { formatTimeline } from "./timeline.js";

const events: SdkEvent[] = [];
const client = new PaymentClient({
  baseUrl: process.env.BASE_URL ?? "http://localhost:4000",
  auth: {
    // The defaults are the fake lab credentials from apps/payment-api/seed.
    oauth2: {
      clientId: process.env.CLIENT_ID ?? "lab-client",
      clientSecret: process.env.CLIENT_SECRET ?? "lab-secret-7d41b9e2a6c0",
      scopes: ["payments:read", "payments:write", "refunds:write"],
    },
  },
  onEvent: (event) => events.push(event),
});

/** Prints the result of one step followed by what the SDK did to get it. */
async function step<T>(describe: (result: T) => string, call: () => Promise<T>): Promise<T> {
  try {
    const result = await call();
    console.log(describe(result));
    return result;
  } finally {
    console.log(formatTimeline(events.splice(0)));
  }
}

try {
  await step((health) => `health: ${health.status}`, () => client.health.getHealth());

  const customer = await step(
    (created) => `created customer ${created.id}`,
    () => client.customers.createCustomer({ name: "Katherine Johnson", email: "katherine@example.com" }),
  );
  const payment = await step(
    (created) => `created payment ${created.id} (${created.status})`,
    () => client.payments.createPayment({ customerId: customer.id, amount: 5000, currency: "EUR" }),
  );
  await step((fetched) => `fetched payment ${fetched.amount} ${fetched.currency}`, () => client.payments.getPayment(payment.id));
  await step(
    (page) => `listed ${page.data.length} payment(s), nextCursor: ${page.nextCursor}`,
    () => client.payments.listPayments({ customerId: customer.id, status: ["pending", "completed"], limit: 10 }),
  );

  const completed = await step(
    (page) => `found ${page.data.length} completed payment(s)`,
    () => client.payments.listPayments({ status: ["completed"], limit: 1 }),
  );
  const refundable = completed.data[0];
  if (refundable) {
    await step(
      (refund) => `refunded ${refund.amount} ${refund.currency} of payment ${refund.paymentId}`,
      () => client.payments.refundPayment(refundable.id, { reason: "requested by customer" }),
    );
  } else {
    console.log("no completed payment left to refund (restart the API to reseed)");
  }
} catch (error) {
  if (!(error instanceof SDKError)) throw error;
  console.error(error.name, error.message, error.context ?? "");
  process.exitCode = 1;
}
