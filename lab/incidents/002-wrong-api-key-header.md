# 002: SDK gets 401 while cURL works

A deliberately injected failure, reproduced in the lab. Reproduce it with `corepack pnpm lab api-key-wrong-header` (after `corepack pnpm bootstrap`).

| Field | Detail |
|---|---|
| Customer complaint | Simulated. "The SDK returns 401, but the same key works in cURL." |
| Initial hypothesis | A wrong, expired or revoked key. |
| Actual root cause | The spec names the header `X-Api-Token`. The API expects `X-API-Key`. |
| Affected component | API specification |
| How it was found | The error says `Missing credentials`, not `Invalid API key`: the server never saw a key. Recording the SDK's request shows `x-api-token`; the working cURL sends `X-API-Key`. |
| Workaround | Add the right header per call with `options.headers`. The wrong header is still sent as well. |
| Permanent fix | Correct the name in the spec and regenerate. |
| Regression test | `packages/generator/test/integration.test.ts` calls every operation of the real spec against the real API with an API key. |
| Interview angle | A valid spec and valid code do not make a working integration. Compare what was sent with what works. |

## Evidence

```
the customer's cURL request (X-API-Key): 200
SDK call: AuthenticationError listPayments failed with HTTP 401. unauthorized: Missing credentials: send a bearer token or an X-API-Key header
headers the SDK sent: accept, x-api-token
workaround via options.headers: 2 payments
```

The error carries the request ID and does not contain the key. The generator, `tsc` and spec validation all pass on the wrong spec, because nothing in them knows what the server expects.

## Trade-off

Letting `options.headers` override anything gives support a workaround without a release. It also lets a caller override the SDK's authentication by accident.
