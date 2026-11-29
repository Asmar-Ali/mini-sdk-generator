# 004: Payment reported as a conflict, then created

Found while building M2 and reproduced in the lab with an artificially slow write. Reproduce it with `corepack pnpm lab retry-while-in-progress` (after `corepack pnpm bootstrap`).

| Field | Detail |
|---|---|
| Customer complaint | Simulated. "`createPayment` failed with a conflict, but the payment exists." |
| Initial hypothesis | The caller submitted the payment twice. |
| Actual root cause | The write took longer (600 ms) than the attempt timeout (200 ms). The SDK retried with the same key while the first request was still running, got `409 idempotency_in_progress`, and 409 is not retryable. |
| Affected component | SDK retry policy and the client's timeout setting |
| How it was found | The timeline shows one call: a `TimeoutError`, a retry, then a 409. There was no second submission. |
| Workaround | Wait, then repeat the call with `error.context.idempotencyKey`. It returns the original payment. |
| Permanent fix | Set `timeoutMs` above the slowest expected write. Retrying this specific 409 was considered and rejected for now ([decision R3](../../docs/decisions.md#r3-409-idempotency_in_progress-is-not-retried)). |
| Regression test | `packages/generator/test/integration.test.ts`: "hits 409 when it retries a write that is still running". |
| Interview angle | Idempotency prevents duplicates. It does not tell the caller what happened. |

## Evidence

```
ConflictError createPayment failed with HTTP 409. idempotency_in_progress: The original request with this Idempotency-Key is still being processed
    +   0 ms  request.start      operationId=createPayment
    +   0 ms  attempt.start      attempt=1
    + 206 ms  attempt.end        attempt=1 error=TimeoutError
    + 206 ms  retry.scheduled    attempt=1 delayMs=27 reason=timeout
    + 236 ms  attempt.start      attempt=2
    + 248 ms  attempt.end        attempt=2 error=ConflictError status=409
    + 248 ms  request.end        ok=false durationMs=248
payments created by the failed call: 1
```

## Trade-off

| Option | Gain | Cost |
|---|---|---|
| Surface the 409 (current) | The runtime stays generic and D5 holds | The caller must recover with the key |
| Retry `idempotency_in_progress` | The call would often succeed on its own | The runtime depends on one API's error type, and still needs a deadline fallback |

A caller who ignores the key and calls again creates a second payment.
