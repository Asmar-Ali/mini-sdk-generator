export interface Customer {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

export type PaymentStatus = "pending" | "completed" | "failed" | "refunded";
export const PAYMENT_STATUSES = ["pending", "completed", "failed", "refunded"] as const;

export interface Payment {
  id: string;
  customerId: string;
  /** Minor units. */
  amount: number;
  currency: string;
  status: PaymentStatus;
  createdAt: string;
}

export interface Refund {
  id: string;
  paymentId: string;
  amount: number;
  currency: string;
  reason?: string;
  createdAt: string;
}

export interface Store {
  customers: Customer[];
  payments: Payment[];
  refunds: Refund[];
}

/** A fresh, seeded in-memory store. */
export function createStore(): Store {
  const ada = "3f0c8a52-6f7e-4a1b-9c2d-5e8f1a2b3c4d";
  const grace = "9b1d4e76-2a3c-4f58-8d90-1c2e3f4a5b6c";
  return {
    refunds: [],
    customers: [
      { id: ada, name: "Ada Lovelace", email: "ada@example.com", createdAt: "2026-01-05T09:00:00.000Z" },
      { id: grace, name: "Grace Hopper", email: "grace@example.com", createdAt: "2026-01-06T10:30:00.000Z" },
    ],
    payments: [
      {
        id: "c5a1f2e8-7b3d-4c96-a1e4-8f2b6d9c0a13",
        customerId: ada,
        amount: 2500,
        currency: "EUR",
        status: "completed",
        createdAt: "2026-02-01T12:00:00.000Z",
      },
      {
        id: "d8e2b4a6-1c9f-4d37-b5a8-3e7f0c2d4b91",
        customerId: grace,
        amount: 9900,
        currency: "USD",
        status: "pending",
        createdAt: "2026-02-02T08:15:00.000Z",
      },
    ],
  };
}
