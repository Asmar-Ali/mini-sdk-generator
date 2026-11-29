# 005: The payment was taken, the answer was lost

A deliberately injected failure, reproduced in the lab. Reproduce it with `corepack pnpm lab commit-then-drop` (after `corepack pnpm bootstrap`).

| Field | Detail |
|---|---|
| Customer complaint | Simulated. "A call failed with a network error, but the record is there. Did we charge twice?" |
| Initial hypothesis | The request never reached the API, so it is safe to submit again as a new call. |
| Actual root cause | The API committed the write and the connection closed before the response arrived. From the client this looks the same as a request that never arrived. |
| Affected component | The network path between SDK and API; the outcome depends on the idempotency contract. |
| How it was found | The API logs `fault injected` with a request ID and has no access-log line for it, while the record exists in the store. The SDK sees `UND_ERR_SOCKET`. |
| Workaround | For `createPayment` none is needed: the SDK retries with the same key. For a call that still fails, repeat it with `error.context.idempotencyKey`. For `createCustomer`, which has no key, look for the record before creating another. |
| Permanent fix | Declare `Idempotency-Key` on every write that must not repeat, in the API and in the spec. `createCustomer` does not declare it today. |
| Regression test | `apps/payment-api/test/faults.test.ts`: "commits, then drops the connection; the key replays the result". `packages/generator/test/integration.test.ts`: "creates exactly one payment when the first response is lost". |
| Interview angle | A failed call is not a failed operation. Only a key the server remembers makes the retry safe. |

## Evidence

```
    +   0 ms  request.start      operationId=createPayment
    +   0 ms  attempt.start      attempt=1
    +   6 ms  attempt.end        attempt=1 error=NetworkError
    +   6 ms  retry.scheduled    attempt=1 delayMs=33 reason=network_error
    +  40 ms  attempt.start      attempt=2
    +  42 ms  attempt.end        attempt=2 status=201
    +  43 ms  response.validated ok=true
    +  43 ms  request.end        ok=true durationMs=43
attempts: 2, keys sent: 4b20541e-b0e6-479f-872c-a6be1e41725c, 4b20541e-b0e6-479f-872c-a6be1e41725c
payments created: 1

The same fault on a write without a key (createCustomer):
NetworkError: createCustomer: network error (UND_ERR_SOCKET)
the call failed, yet customers created: 1
```

## Trade-off

| Option for a write without a key | Gain | Cost |
|---|---|---|
| Do not retry (current, decision R1) | Never creates a duplicate by itself | The caller gets an error for work that may have happened |
| Retry anyway | Fewer visible errors | Duplicates |

`context.retryable` is `false` for `createCustomer`. It means "repeating is not safe", not "nothing happened".

## Limit of the protection

The key is held in memory, per API process, for 24 hours. A restart between the commit and the retry would lose the record of the key, and with the in-memory store the payment too. A real service needs both to be written in one transaction, which is the Postgres item in the stretch backlog.
