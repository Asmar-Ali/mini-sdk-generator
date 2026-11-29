import { randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import { z } from "zod";
import { requireScope } from "../auth.js";
import { conflict, invalidRequest, notFound } from "../errors.js";
import type { Idempotency } from "../idempotency.js";
import { paginate } from "../pagination.js";
import { PAYMENT_STATUSES, type Payment, type Refund, type Store } from "../store.js";
import { pageQuery, parse } from "../validation.js";

const status = z.enum(PAYMENT_STATUSES);
const listQuery = z.strictObject({
  ...pageQuery,
  customerId: z.uuid().optional(),
  // ?status=a arrives as a string, ?status=a&status=b as an array.
  status: z.preprocess((value) => (typeof value === "string" ? [value] : value), z.array(status).optional()),
});
const createBody = z.strictObject({
  customerId: z.uuid(),
  amount: z.number().int().min(1),
  currency: z.string().regex(/^[A-Z]{3}$/, "must be a 3-letter uppercase currency code"),
});

const refundBody = z.strictObject({ reason: z.string().min(1).max(200).optional() });

export interface PaymentsDependencies {
  store: Store;
  idempotent: Idempotency;
}

/** Yields before a write commits. The wait is zero unless the slow-write fault is active. */
function processing<Params>(req: Request<Params>): Promise<void> {
  const delayMs = (req.res?.locals.writeDelayMs as number | undefined) ?? 0;
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

export function paymentsRouter({ store, idempotent }: PaymentsDependencies): Router {
  const router = Router();

  router.get("/", requireScope("payments:read"), (req, res) => {
    const query = parse(listQuery, req.query);
    const page = paginate(
      store.payments,
      query,
      (payment) =>
        (query.customerId === undefined || payment.customerId === query.customerId) &&
        (query.status === undefined || query.status.includes(payment.status)),
    );
    res.json(page);
  });

  router.post(
    "/",
    requireScope("payments:write"),
    idempotent(async (req) => {
      const input = parse(createBody, req.body);
      if (!store.customers.some((customer) => customer.id === input.customerId)) {
        throw invalidRequest("customerId: no such customer");
      }
      await processing(req);
      const payment: Payment = { id: randomUUID(), ...input, status: "pending", createdAt: new Date().toISOString() };
      store.payments.push(payment);
      return { status: 201, body: payment };
    }),
  );

  router.get("/:id", requireScope<{ id: string }>("payments:read"), (req, res) => {
    const payment = store.payments.find((candidate) => candidate.id === req.params.id);
    if (!payment) throw notFound("Payment not found");
    res.json(payment);
  });

  router.post(
    "/:id/refund",
    requireScope<{ id: string }>("refunds:write"),
    idempotent<{ id: string }>(async (req) => {
      const { reason } = parse(refundBody, req.body);
      await processing(req);
      // Checked and committed without an await in between, so a payment is refunded once.
      const payment = store.payments.find((candidate) => candidate.id === req.params.id);
      if (!payment) throw notFound("Payment not found");
      if (payment.status === "refunded") throw conflict("already_refunded", "Payment has already been refunded");
      if (payment.status !== "completed") {
        throw conflict("payment_not_refundable", `Only completed payments can be refunded; this one is ${payment.status}`);
      }
      const refund: Refund = {
        id: randomUUID(),
        paymentId: payment.id,
        amount: payment.amount,
        currency: payment.currency,
        ...(reason === undefined ? {} : { reason }),
        createdAt: new Date().toISOString(),
      };
      payment.status = "refunded";
      store.refunds.push(refund);
      return { status: 201, body: refund };
    }),
  );

  return router;
}
