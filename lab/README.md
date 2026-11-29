# Failure lab

`corepack pnpm lab <scenario>` runs one script from [scenarios/](scenarios/). A script exits non-zero if the SDK does not behave as the table says.

## Scenario matrix

Every row of [plan-v2 §8](../plan-v2.md#8-milestones). Timelines are printed by each script.

| Scenario | Injected with | Expected SDK behaviour | Report |
|---|---|---|---|
| `server-down` | The API is stopped | `NetworkError` after bounded retries (GET); one attempt (POST without a key) | |
| `slow-response` | `latency` 15 s | Attempt `TimeoutError`, retry, then total `TimeoutError` at the deadline | |
| `http-503` | `http-503` once | One retry, success | |
| `http-500` | `http-500` | `ServerError`, no retry | |
| `http-429` | `http-429`, `Retry-After: 2` | Waits 2 s, retries | |
| `retry-after-beyond-deadline` | `http-429`, `Retry-After: 60` | `RateLimitError` at once | |
| `invalid-retry-after` | `http-429`, unusable header | Falls back to backoff | |
| `drop-connection` | `drop-connection` | `NetworkError`, retried if eligible | |
| `commit-then-drop` | `commit-then-drop` | The retry returns the original payment; exactly one exists | [005](incidents/005-commit-then-drop.md) |
| `idempotency-key-reused` | The caller reuses a key | `ApiError` 422 | |
| `malformed-json` | `malformed-json` | `ResponseValidationError` (`invalid_json`) | |
| `html-error-page` | `html-body`, 502 | `ServerError` with a body snippet | |
| `wrong-content-type` | `wrong-content-type` | `ResponseValidationError` (`unexpected_content_type`) | |
| `amount-as-string` | `amount-as-string` | `schema_mismatch`; silent bug when validation is off | [001](incidents/001-amount-as-string.md) |
| `null-field` | `null-field` | `schema_mismatch` | |
| `missing-field` | `missing-field` | `schema_mismatch` | |
| `extra-field` | `extra-field` | Accepted in compatible, rejected in strict | |
| `unknown-enum` | `unknown-enum` | `schema_mismatch` in both modes | [006](incidents/006-unknown-enum.md) |
| `expired-token` | The server's clock moves ahead | 401, one refresh, success | |
| `revoked-api-key` | A revoked key from the seed file | `AuthenticationError`, no retry | |
| `cancel-during-backoff` | The caller aborts during a wait | Native `AbortError`, nothing more is sent | |

## Beyond the matrix

| Scenario | Shows | Report |
|---|---|---|
| `api-key-wrong-header` | cURL works, the SDK gets 401 | [002](incidents/002-wrong-api-key-header.md) |
| `api-key-in-query` | A credential travelling in the URL | [003](incidents/003-api-key-in-query.md) |
| `retry-while-in-progress` | A 409 for a payment that gets created | [004](incidents/004-retry-while-in-progress.md) |
| `token-single-flight` | 100 concurrent calls, one token request | |
| `missing-scope` | 403 with no retry | |

## Packaging

These pack both packages and install them into a temporary directory outside the repository. `corepack pnpm lab packaging` runs them; they need the npm registry for third-party packages, so `lab all` leaves them out.

| Scenario | Shows | Report |
|---|---|---|
| `packaging-install` | The tarballs install, type-check and run | |
| `packaging-npm-pack` | `npm pack` produces an SDK that cannot be installed | [007](incidents/007-npm-pack-workspace-protocol.md) |
| `packaging-commonjs` | When `require()` of the SDK works and when it fails | [008](incidents/008-commonjs-consumer.md) |
| `packaging-version-skew` | Application and SDK disagree about the runtime | [009](incidents/009-runtime-version-skew.md) |
| `packaging-missing-zod` | zod cannot be resolved: `tsc` can pass, startup fails | |
