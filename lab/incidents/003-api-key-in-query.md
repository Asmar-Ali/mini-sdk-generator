# 003: API key sent in the URL

A deliberately injected failure, reproduced in the lab. Reproduce it with `corepack pnpm lab api-key-in-query` (after `corepack pnpm bootstrap`).

| Field | Detail |
|---|---|
| Customer complaint | Simulated. "Every SDK call returns 401." |
| Initial hypothesis | A wrong key. |
| Actual root cause | The spec declares the key as `in: query`, named `api_key`. The API reads only the `X-API-Key` header. |
| Affected component | API specification |
| How it was found | The recorded request URL contains `api_key`, and the API log lists `"queryKeys":["api_key"]` on a 401. |
| Workaround | None that is safe. `options.headers` fixes the 401, but the SDK still puts the key in the URL. |
| Permanent fix | Declare the key as a header, regenerate, and rotate the exposed key. |
| Regression test | The integration test authenticates with the real spec. `apps/payment-api/test/auth.test.ts` asserts the access log never contains query values. |
| Interview angle | The 401 is the visible problem. The leaked credential is the serious one. |

## Evidence

```
SDK call: AuthenticationError listPayments failed with HTTP 401. unauthorized: Missing credentials: send a bearer token or an X-API-Key header
key present in the request URL: true
an access log that records full URLs would store: /v1/payments?api_key=lab_key_…
what this API logs instead: {...,"path":"/v1/payments","queryKeys":["api_key"],"status":401}
```

## Where the key can end up

A URL is commonly recorded by access logs, proxies and monitoring tools. This lab controls only its own API log, which omits query values, and the SDK's errors and events, which use the path template. Anything between the two is outside our control, which is why the key has to be rotated.

## Trade-off

The generator still supports query API keys, because some APIs require them and OpenAPI allows them. It could warn on `in: query`; it does not yet.

## Follow-up

- Consider a generator warning for query API keys.
