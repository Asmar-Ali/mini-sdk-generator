# 001: Payment amount arrives as a string

A deliberately injected failure, reproduced in the lab. Reproduce it with `corepack pnpm lab amount-as-string` (after `corepack pnpm bootstrap`).

| Field | Detail |
|---|---|
| Customer complaint | Simulated. With validation off: "A 5000 payment plus a 100 fee shows as 5000100." With the default mode: "`createPayment` throws, but the payment exists." |
| Initial hypothesis | A bug in the customer's arithmetic, because the code type-checks and `amount` is typed `number`. |
| Actual root cause | The API serializes `amount` as a JSON string. The spec says `integer`. |
| Affected component | Payment API response serialization |
| How it was found | `typeof payment.amount` is `"string"` at runtime. The raw response contains `"amount":"2500"`. In `compatible` mode the SDK names the field: `amount: Invalid input: expected number, received string`. |
| Workaround | Keep validation on and treat the error from a write as "outcome unknown". Repeating it with `error.context.idempotencyKey` cannot create a duplicate, though it fails the same way while the API is broken. Switching to `validation: "off"` and wrapping `amount` in `Number()` also works, but disables every response check on that client. |
| Permanent fix | Return `amount` as a number from the API. The spec and the SDK are correct and need no change. |
| Regression test | `packages/generator/test/integration.test.ts` runs the generated SDK against the real API in `strict` mode, so a type drift on these endpoints fails the build. A second test there injects the fault and asserts both behaviors. |
| Interview angle | Types describe what the spec promises, not what arrives on the wire. Runtime validation is what connects the two. |

## Evidence

Raw response with the fault queued (`{"scenario": "amount-as-string"}`):

```
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8

{"id":"c5a1f2e8-...","amount":"2500","currency":"EUR","status":"completed",...}
```

Scenario output, without the timelines:

```
--- validation: "off" ---
typeof payment.amount: string
payment.amount + 100 = "5000100"
--- validation: "compatible" ---
ResponseValidationError: createPayment: response does not match the schema (amount: Invalid input: expected number, received string)
status 201 issues: [{"path":"amount","message":"Invalid input: expected number, received string"}]
payments stored on the server: 3 before, 4 after
--- validation: "strict" ---
ResponseValidationError: createPayment: response does not match the schema (amount: Invalid input: expected number, received string)
status 201 issues: [{"path":"amount","message":"Invalid input: expected number, received string"}]
payments stored on the server: 4 before, 5 after
--- repeating a failed write with the same idempotency key ---
ResponseValidationError: createPayment: response does not match the schema (amount: Invalid input: expected number, received string)
ResponseValidationError: createPayment: response does not match the schema (amount: Invalid input: expected number, received string)
two calls, one key: 1 payment created
after the fix, the same key returns payment 6a4f2475-0f9c-4652-aaf4-570ed22851ff
```

`tsc` reports no errors on the generated SDK or on the scenario script.

The last line depends on where the bug is. The lab corrupts responses on the way out, so the stored idempotent response is clean and the same key recovers the payment once the fault is gone. A bug that corrupts the response before it is stored would replay the broken body for the 24 hours the record lives.

## What this exposes

Validation runs after the server has already acted. For a `POST`, a `ResponseValidationError` does not mean the write failed: the status was 201 and the payment was stored. When this was first reproduced (M1), a caller who retried created a second payment. A new call without the old key still does.

## Trade-off

| Mode | Wrong data reaches application code | A contract break stops the call |
|---|---|---|
| `off` | Yes, silently | No |
| `compatible` | No | Yes, including writes that succeeded |

The default stays `compatible`: a loud failure on a money field is better than wrong arithmetic.

## Follow-up

- Done in M2: idempotency keys on create payment and refund, with the key reported in the error ([decision R4](../../docs/decisions.md#r4-errors-report-the-idempotency-key)).
