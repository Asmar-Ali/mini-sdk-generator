# Mini SDK Generator — Plan v2

A smaller, buildable version of [spec.md](spec.md). Same goal, fewer moving parts.

**Goal:** take an OpenAPI 3.0 spec (within a defined subset), generate a TypeScript SDK that compiles without edits, use it against a real API, then break things on purpose and debug them the way a Forward Deployed Engineer would.

**What v2 keeps from v1:** the intermediate representation (IR), generated runtime validation, typed errors, safe retries with idempotency, managed OAuth tokens with single-flight refresh, contract-mismatch experiments, incident reports, and the rule that the API, the spec and the SDK are maintained independently.

**What v2 drops or defers:** Postgres, Redis, Docker, Toxiproxy, Next.js, the playground UI, a separate auth server, the spec-diff engine, Verdaccio, Spectral, Handlebars, and five of the six generator packages. All of these are listed in [Stretch backlog](#10-stretch-backlog), each with a reason to bring it back.

---

## 1. Decisions made in v2

v1 left these open. Each row is a default you can override; changing one affects the sections listed.

| # | Topic | v2 decision | Affects |
|---|---|---|---|
| D1 | Supported OpenAPI subset | Explicit allow-list (see §4). Anything else is a compatibility error. | Generator |
| D2 | Request/response schemas | Must be a `$ref` to a named component schema, or an array of one. Inline object schemas are rejected. This avoids having to invent names for inline models. | Generator |
| D3 | Method signature | `method(...pathParams, body?, params?, options?)` (see §5.3) | Generator, runtime |
| D4 | Idempotency | An operation that declares an `Idempotency-Key` header parameter is "idempotent-with-key". The SDK generates a UUID if the caller doesn't pass one and reuses it on every retry. | Generator, runtime, API |
| D5 | When to retry | Retry on network errors, attempt timeouts, 429, 502, 503 and 504. GET/PUT/DELETE are always eligible; POST only with an idempotency key. 500 is never retried. | Runtime |
| D6 | Pagination | Cursor-based: `?limit&cursor` returns `{ data, nextCursor }`. The SDK returns one page per call; an auto-paging iterator is stretch. | API, spec |
| D7 | Config shape | One shape (§6.1). All durations end in `Ms`. No `environment` field, only `baseUrl`. Per-call options override client config, which overrides spec defaults. | Runtime |
| D8 | Validation modes | `"strict" \| "compatible" \| "off"`, default `"compatible"`. Generated schemas are functions of the mode. | Generator, runtime |
| D9 | Unknown enum values | Enums are closed and an unknown value fails validation in strict and compatible modes. This is a known limitation, and it's deliberately one of the lab experiments. | Generator |
| D10 | Runtime packaging | The generated SDK depends on `@mini/sdk-runtime` (`workspace:*` in the repo; both packages are `npm pack`ed for distribution). | Packaging |
| D11 | Module format | ESM only, Node 22+. A CommonJS consumer failing is a lab experiment, not a supported target. | Packaging |
| D12 | Templates | Plain TypeScript template-literal functions instead of Handlebars. They're typed, need no helper registration, and avoid Handlebars' HTML-escaping by default. | Generator |
| D13 | Generated output in git | `generated/` is gitignored. Snapshot tests catch changes in generated output. | Repo, CI |
| D14 | API paths | Everything versioned lives under `/v1`, including the first vertical slice. | API, spec |
| D15 | Zod version | Zod 4 (`z.strictObject`, `z.looseObject`, `z.uuid()`). | Generator |

---

## 2. Repo layout

```
mini-sdk-gen/
├── apps/
│   └── payment-api/            # Express, in-memory store, auth, idempotency, fault middleware
├── packages/
│   ├── generator/              # spec → SDK, plus the CLI
│   │   └── src/
│   │       ├── load/           # read YAML/JSON, local $ref lookup
│   │       ├── validate/       # syntax, OpenAPI, and compatibility diagnostics
│   │       ├── ir/             # OpenAPI → IR
│   │       ├── render/         # IR → TypeScript files
│   │       └── cli.ts
│   └── sdk-runtime/            # HTTP, auth, errors, retries, validation, events
├── specs/
│   ├── payment-api.yaml        # hand-written, never generated from routes
│   └── broken/                 # fixtures, each with its expected diagnostics
├── generated/                  # SDK output (gitignored)
├── examples/
│   ├── node-consumer/          # workspace consumer script
│   └── packed-consumer/        # installs the .tgz files outside the workspace (M3)
├── lab/
│   ├── scenarios/              # one script per failure scenario
│   └── incidents/              # one incident report per investigated failure
└── pnpm-workspace.yaml
```

The folders inside `generator/` mark the same boundaries v1 drew as packages, without the overhead of separate packages. Split them out later only if something outside the generator needs to use one.

---

## 3. Tech stack

| Purpose | Choice |
|---|---|
| Language / runtime | TypeScript, Node 22+ (native `fetch`, `AbortSignal.any`, `AbortSignal.timeout`) |
| Monorepo | pnpm workspaces |
| API | Express, `jose` (JWT), `pino` (API logs only) |
| Spec loading | `yaml` (parse errors carry line numbers), `@apidevtools/swagger-parser` (OpenAPI validation only) |
| Generated validation | Zod 4 |
| CLI arguments | `node:util` `parseArgs` |
| Tests | Vitest, Supertest |
| CI | GitHub Actions (M3) |

**Watch out:** Swagger Parser's `dereference()` replaces `$ref`s inline, so the component names you need for model names are lost. Use Swagger Parser only to validate. Build the IR from the original document and resolve `#/components/schemas/<Name>` references yourself, which is easy because only local refs are allowed.

---

## 4. Supported OpenAPI subset

**Supported:**

| Area | Supported |
|---|---|
| Versions | OpenAPI `3.0.x`, YAML or JSON |
| References | Local only: `#/components/schemas/*`, `#/components/parameters/*` |
| Schema types | `string`, `integer`, `number`, `boolean`, `array`, `object` |
| Schema keywords | `required`, `nullable`, `enum` (strings only), `format: uuid \| date-time` (date-time stays a string), `minimum`, `maximum`, `minLength`, `maxLength`, `additionalProperties: <schema>` (becomes a `Record<string, T>`) |
| Parameters | `path`; `query` (primitives and arrays of primitives, `style: form`, `explode: true` only); `header` |
| Request body | `application/json`, `$ref` or array of `$ref` (D2) |
| Responses | Exactly one 2xx response per operation, either JSON (`$ref` / array of `$ref`) or no content (`204` → `void`). Non-2xx responses are documentation only and map to error classes by status code. |
| Security schemes | `apiKey` (header or query), `http` + `bearer`, `oauth2` with the `clientCredentials` flow |
| Security requirements | Global plus per-operation override; `security: []` for public endpoints; alternatives (OR) and combined schemes within one requirement (AND) |
| Metadata | `tags` (first tag becomes the service), `operationId`, `deprecated` (becomes a JSDoc `@deprecated`), `description` (becomes JSDoc) |

**Rejected with a compatibility error:** `oneOf`, `anyOf`, `allOf`, `not`, `discriminator`, external or remote `$ref`, circular references, inline object schemas in bodies/responses, more than one 2xx response, cookie parameters, non-JSON content types (multipart, form-urlencoded, XML), non-string enums, `http` + `basic`, other OAuth flows, OpenAPI 2.0 and 3.1, callbacks, links, webhooks.

**Ignored with a warning:** `examples`, server variables, `externalDocs`.

Diagnostics format (shared by every validation level):

```ts
interface Diagnostic {
  level: "error" | "warning";
  stage: "syntax" | "openapi" | "compatibility";
  code: string;           // e.g. "DUPLICATE_OPERATION_ID"
  message: string;        // human-readable, says what to change
  pointer?: string;       // JSON pointer, e.g. "/paths/~1v1~1payments/post"
  line?: number;          // for syntax errors
}
```

---

## 5. Generator

### 5.1 Pipeline

```
load → validate → build IR → render → write
```

Each stage either returns its output or returns diagnostics and stops. `inspect` stops after building the IR and prints it.

### 5.2 Intermediate representation

```ts
interface ApiDefinition {
  name: string;                      // info.title
  version: string;                   // info.version
  defaultBaseUrl: string;            // servers[0].url
  services: ServiceDefinition[];
  models: ModelDefinition[];
  securitySchemes: SecuritySchemeDefinition[];
}

interface ServiceDefinition {
  name: string;                      // "Payments" → class PaymentsService, client.payments
  operations: OperationDefinition[];
}

interface OperationDefinition {
  id: string;                        // method name
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;                      // "/v1/payments/{id}"
  pathParams: ParameterDefinition[]; // in the order they appear in the path
  queryParams: ParameterDefinition[];
  headerParams: ParameterDefinition[];   // Idempotency-Key is excluded; see idempotent
  body?: TypeRef;
  response: TypeRef | "void";
  successStatus: number;
  security: string[][];              // OR of ANDs; [] = public
  idempotent: "always" | "with-key" | "never";
  deprecated: boolean;
  description?: string;
}

type TypeRef =
  | { kind: "primitive"; type: "string" | "number" | "integer" | "boolean"; format?: string; nullable: boolean; constraints: Constraints }
  | { kind: "enum"; values: string[]; nullable: boolean }
  | { kind: "array"; items: TypeRef; nullable: boolean }
  | { kind: "record"; values: TypeRef; nullable: boolean }
  | { kind: "model"; name: string; nullable: boolean };

interface ModelDefinition {
  name: string;
  properties: { name: string; wireName: string; type: TypeRef; required: boolean; description?: string }[];
}
```

`idempotent` is set as follows: `GET`/`PUT`/`DELETE` → `"always"`; any operation declaring an `Idempotency-Key` header → `"with-key"`; everything else → `"never"`.

### 5.3 Naming and signature rules

| Rule | Behavior |
|---|---|
| Service name | First tag, PascalCase. No tag → `Default`. Client property is camelCase (`client.payments`). |
| Method name | `operationId` in camelCase. If missing: warn, then derive `<method><StaticSegments>By<Param>`, e.g. `GET /v1/payments/{id}` → `getV1PaymentsById`. |
| Reserved words | TypeScript reserved words get a `_` suffix (`delete` → `delete_`). |
| Collisions | Two names that normalize to the same identifier in the same scope are a compatibility error. |
| Property names | Kept as the wire name if it's a valid identifier; otherwise quoted in the interface (`"x-rate": number`). There's no renaming between wire format and TypeScript. |

Method signature:

```
method(...pathParams, body?, params?, options?)
```

- `pathParams`: positional, in path order, always required.
- `body`: present if the operation has a request body; required unless the spec marks it optional.
- `params`: one object holding all query and header params. Present only if there are any; required only if at least one of them is required.
- `options`: `RequestOptions` from the runtime (`idempotencyKey`, `timeoutMs`, `signal`, `headers`).

Payment API examples:

```ts
getPayment(id: string, options?: RequestOptions): Promise<Payment>
listPayments(params?: ListPaymentsParams, options?: RequestOptions): Promise<PaymentList>
createPayment(body: CreatePaymentRequest, options?: RequestOptions): Promise<Payment>
refundPayment(id: string, body: RefundRequest, options?: RequestOptions): Promise<Refund>
```

### 5.4 Type mapping

| OpenAPI | TypeScript | Zod 4 |
|---|---|---|
| `string` | `string` | `z.string()` (+ `.min/.max`) |
| `string`, `format: uuid` | `string` | `z.uuid()` |
| `string`, `format: date-time` | `string` | `z.iso.datetime({ offset: true })` |
| `integer` | `number` | `z.number().int()` (+ `.min/.max`) |
| `number` | `number` | `z.number()` |
| `boolean` | `boolean` | `z.boolean()` |
| `enum` | `"a" \| "b"` | `z.enum(["a", "b"])` |
| `array` | `T[]` | `z.array(T)` |
| `additionalProperties: T` | `Record<string, T>` | `z.record(z.string(), T)` |
| `nullable: true` | `T \| null` | `T.nullable()` |
| not in `required` | `prop?: T` | `T.optional()` |
| `$ref` | named interface | `<name>Schema(mode)` |

Schemas are generated as functions of the validation mode (D8), so strict and compatible both apply to nested objects:

```ts
export const paymentSchema = schemaFactory((mode) =>
  objectFor(mode, {
    id: z.uuid(),
    customerId: z.uuid(),
    amount: z.number().int().min(1),
    currency: z.string().min(3).max(3),
    status: z.enum(["pending", "completed", "failed", "refunded"]),
    createdAt: z.iso.datetime({ offset: true }),
  })
);
// objectFor: strict → z.strictObject, compatible → z.looseObject (keeps unknown fields instead of stripping them)
// schemaFactory: memoizes one schema per mode
```

### 5.5 Generated SDK

```
generated/payment-sdk/
├── src/
│   ├── models/<model>.ts       # interfaces
│   ├── schemas/<model>.ts      # Zod schema factories
│   ├── services/<service>.ts   # one class per service
│   ├── client.ts               # PaymentClient: config typing, wires services
│   └── index.ts
├── package.json                # deps: @mini/sdk-runtime, zod; "type": "module"
├── tsconfig.json
└── README.md                   # install, construct client, one example per service
```

A generated service method only describes the operation. Everything else happens in the runtime:

```ts
async getPayment(id: string, options?: RequestOptions): Promise<Payment> {
  return this.http.request(
    {
      operationId: "getPayment",
      method: "GET",
      path: "/v1/payments/{id}",
      pathParams: { id },
      security: [["oauth2"], ["apiKeyAuth"]],
      idempotent: "always",
      successStatus: 200,
      responseSchema: paymentSchema,
    },
    options
  );
}
```

Path encoding (`encodeURIComponent`), query serialization and auth are all handled in the runtime, never in templates. A transport bug is fixed in one place, with no regeneration.

---

## 6. SDK runtime

### 6.1 Client configuration

```ts
const client = new PaymentClient({
  baseUrl: "http://localhost:4000",          // default: servers[0].url from the spec

  auth: {                                     // keys = securitySchemes names, typed per spec
    apiKeyAuth: { apiKey: process.env.PAYMENT_API_KEY! },
    oauth2: {
      clientId: process.env.CLIENT_ID!,
      clientSecret: process.env.CLIENT_SECRET!,
      scopes: ["payments:read", "payments:write"],
      // tokenUrl defaults to the spec's flow.tokenUrl, resolved against baseUrl
    },
  },

  timeoutMs: 10_000,                          // per attempt
  totalTimeoutMs: 30_000,                     // whole call, including retries and backoff
  retry: { maxRetries: 2, initialDelayMs: 500, maxDelayMs: 5_000 },
  validation: "compatible",                   // "strict" | "compatible" | "off"

  onEvent: (event) => console.log(event),     // lifecycle events (§6.7)
  fetch: globalThis.fetch,                    // injectable for tests
});
```

Defaults are as shown. Precedence: `RequestOptions` on the call > constructor config > spec-derived defaults. Invalid config (negative timeouts, `totalTimeoutMs < timeoutMs`, a `baseUrl` that isn't a URL) throws `ConfigurationError` from the constructor.

### 6.2 Request lifecycle

1. Build the URL: base URL + path with encoded path params + serialized query (arrays sent as `?status=a&status=b`).
2. Pick a security alternative: the first requirement the configured credentials fully satisfy. If none can be satisfied, throw `ConfigurationError` before sending anything.
3. Apply auth (an API key header or query param; a bearer token from the token manager).
4. If the operation is `idempotent: "with-key"`, set `Idempotency-Key` from `options.idempotencyKey` or a generated UUID. The same value is used on every attempt.
5. Send with a per-attempt timeout, combined with the caller's `signal` and the overall deadline (`AbortSignal.any`).
6. Classify the outcome: success, retryable failure, or final failure (§6.4).
7. On success: check the content type, parse JSON, validate against the response schema for the current mode, and return.

### 6.3 Errors

```
SDKError                      base; carries ErrorContext
├── ConfigurationError        bad config or missing credentials (thrown before sending)
├── NetworkError              DNS failure, connection refused or reset, body interrupted
│   └── TimeoutError          attempt timeout or overall deadline (`.scope: "attempt" | "total"`)
├── ResponseValidationError   `.kind: "invalid_json" | "unexpected_content_type" | "schema_mismatch"`
└── ApiError                  any non-2xx; `.statusCode`, `.body` (parsed error envelope if present)
    ├── AuthenticationError   401
    ├── AuthorizationError    403
    ├── NotFoundError         404
    ├── ConflictError         409
    ├── RateLimitError        429; `.retryAfterMs`
    └── ServerError           5xx
```

Other 4xx codes, including 400 and 422, are a plain `ApiError`. If the caller aborts with their own signal, the native `AbortError` is rethrown unchanged and no retry happens.

```ts
interface ErrorContext {
  operationId: string;
  method: string;
  path: string;               // template, e.g. /v1/payments/{id}
  statusCode?: number;
  requestId?: string;         // from X-Request-Id response header
  attempt: number;            // 1-based
  durationMs: number;
  retryable: boolean;
  issues?: { path: string; message: string }[];   // schema_mismatch only; values redacted
  cause?: unknown;
}
```

**Redaction rule:** errors and events never include `Authorization`, the API key, client secrets, request bodies, or raw field values from failed validations. Only paths and messages are included.

### 6.4 Retries, backoff, deadlines

- **Retryable outcome:** `NetworkError` (excluding DNS failure), attempt `TimeoutError`, 429, 502, 503, 504.
- **Retryable operation:** `idempotent` is `"always"` or `"with-key"`. A `"never"` operation is not retried after the request may have reached the server.
- **Delay:** full jitter, `random(0, min(maxDelayMs, initialDelayMs × 2^(attempt-1)))`. For 429, `Retry-After` (seconds or HTTP date) is used when it's larger. An invalid `Retry-After` falls back to backoff.
- **Deadline:** if the next delay would pass `totalTimeoutMs`, stop and throw the last error without waiting. Backoff waits end immediately on abort.
- **401 with managed OAuth:** invalidate the cached token, fetch a new one, retry once. This doesn't count toward `maxRetries`. A second 401 throws `AuthenticationError`.
- Time and randomness are injectable (`clock`, `random`) so unit tests are deterministic.

### 6.5 OAuth token manager (client credentials)

- Cache the token in memory per client instance, and refresh it when it has less than 30 seconds left.
- **Single-flight:** while a token request is in progress, every caller awaits the same promise. The promise is cleared on both success and failure, so one failed fetch doesn't poison later calls.
- A failed token request throws `AuthenticationError` (400/401 from the token endpoint) or `NetworkError`.

### 6.6 Validation modes

| Mode | Unknown properties | Missing required / wrong type / null in non-nullable / unknown enum value |
|---|---|---|
| `strict` | rejected | rejected |
| `compatible` (default) | kept | rejected |
| `off` | not checked | not checked; the body is returned cast to the type |

### 6.7 Lifecycle events

These replace v1's playground timeline. The consumer script prints them as a timeline.

```ts
type SdkEvent =
  | { type: "request.start"; operationId: string; t: number }
  | { type: "token.fetch"; outcome: "ok" | "error" | "joined"; t: number }   // "joined" = shared an in-flight fetch
  | { type: "attempt.start"; attempt: number; t: number }
  | { type: "attempt.end"; attempt: number; status?: number; error?: string; t: number }
  | { type: "retry.scheduled"; attempt: number; delayMs: number; reason: string; t: number }
  | { type: "response.validated"; ok: boolean; t: number }
  | { type: "request.end"; ok: boolean; durationMs: number; t: number };
```

Events follow the same redaction rule as errors.

---

## 7. Payment API

In-memory store, seeded at startup. Money is an integer in minor units with a 3-letter `currency`.

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health` | public | |
| POST | `/oauth/token` | public (client credentials in body) | M2. JWT HS256, `expires_in` from `TOKEN_TTL_SECONDS` (default 300) |
| GET | `/v1/customers` | read | Cursor pagination |
| POST | `/v1/customers` | write | 400 on invalid body |
| GET | `/v1/customers/{id}` | read | 404 |
| GET | `/v1/payments` | read | Filters: `customerId`, `status` (array) + pagination |
| POST | `/v1/payments` | write | `Idempotency-Key` header |
| GET | `/v1/payments/{id}` | read | 404 |
| POST | `/v1/payments/{id}/refund` | `refunds:write` | `Idempotency-Key` header; 409 if already refunded |

**Auth (M2):** global `security` is `oauth2` OR `apiKeyAuth` (`X-API-Key`). Scopes are `payments:read`, `payments:write` and `refunds:write`. API keys come from a seed file with a scope list and a `revoked` flag. Missing or invalid credentials return 401; a missing scope returns 403.

**Conventions:**
- Every response has an `X-Request-Id` header.
- Errors use one envelope: `{ "error": { "type": "not_found", "message": "...", "requestId": "..." } }`.
- Pagination: `limit` 1–100 (default 20), `cursor` opaque; the response is `{ "data": [...], "nextCursor": "..." | null }`.

**Idempotency (in memory):**
- Key = `(clientId or apiKeyId, Idempotency-Key)`. The stored record holds a fingerprint (SHA-256 of method + path + canonical body), the status and the response body. Records expire after 24 hours.
- Same key and same fingerprint returns the stored response.
- Same key with a different fingerprint returns `422 idempotency_key_reused`.
- Same key while the original is still being processed returns `409 idempotency_in_progress`.

**Fault middleware (M3):** enabled only when `FAULTS_ENABLED=1`. `POST /__faults { "scenario": "...", "count": 1, "match": "/v1/payments" }` queues a fault for the next N matching requests. `DELETE /__faults` clears the queue.

---

## 8. Milestones

Rough part-time estimates, not commitments. Add tests as you go, not at the end.

### M1 — Generator vertical slice (~1.5 weeks)

1. Set up the pnpm workspace, shared tsconfig and Vitest.
2. Build `payment-api` with `/health`, the customers endpoints and the payments endpoints (no refund, no auth, no idempotency yet).
3. Write `specs/payment-api.yaml` by hand.
4. Generator: load → validate (all three levels) → IR → render, following §4 and §5.
5. Minimal runtime: URL building, query serialization, fetch, JSON parsing, `ApiError` subclasses, schema validation. No retries or auth yet.
6. CLI: `validate --spec`, `inspect --spec`, `generate --spec --output`.
7. `examples/node-consumer`: create a customer, create a payment, fetch it, list payments.
8. **Experiment:** make the API return `amount` as a string. Confirm that `tsc` passes, that `validation: "off"` gives `"5000100"`, and that `"compatible"` throws `ResponseValidationError`. Write the first incident report.

**Done when:**
- Editing the spec and regenerating produces matching model and service changes, and `tsc --noEmit` passes on the generated SDK with no edits.
- Every edge case below has a fixture in `specs/broken/` and a test asserting its diagnostic code:
  invalid YAML · missing `$ref` target · external `$ref` · duplicate operationId · path param mismatch · undefined security scheme · missing operationId (warning plus derived name) · circular reference · OpenAPI 3.1 / 2.0 · reserved keyword · name collision · `oneOf`.
- Snapshot tests cover the generated output for `payment-api.yaml`.

### M2 — Runtime: auth, errors, resilience (~1.5 weeks)

1. Full error hierarchy, `ErrorContext` and redaction (§6.3).
2. Per-attempt timeout, overall deadline, and the caller's `signal`.
3. Retry policy, jittered backoff, `Retry-After`, and deadline enforcement (§6.4).
4. API key auth in the API and the spec, generated config typing, and the runtime attaching the key.
   **Experiments:** spec declares the wrong header name (cURL works, SDK gets 401); spec puts the key in the query.
5. `/oauth/token`, JWT verification and scopes in the API. A token manager with single-flight and refresh-once on 401 in the runtime.
   **Experiments:** 100 concurrent calls with a cold cache make exactly 1 token request; a token expires mid-run; a missing scope returns 403.
6. Security requirement handling: OR, AND, and `security: []` overriding the global requirement.
7. Idempotency on create payment and refund, in both the API and the runtime.
8. Validation modes (§6.6) and lifecycle events (§6.7). The consumer prints a timeline.

**Done when:**
- Unit tests with mocked `fetch` and fake timers cover retry eligibility per method, the backoff sequence, the deadline cutoff, `Retry-After` parsing, single-flight under concurrency, and refresh-once on 401.
- Integration tests against the real API, started in-process on a random port, cover each auth outcome and each idempotency outcome.

### M3 — Fault lab and packaging (~1 week)

1. Fault middleware and the `/__faults` control endpoint.
2. One script per scenario in `lab/scenarios/`, run as `pnpm lab <scenario>`. Each script sets up the fault, makes the SDK call, asserts the expected behavior, and prints the timeline.
3. An incident report for each scenario worth discussing in the interview (at least 6).
4. Packaging: `npm pack` both `sdk-runtime` and `payment-sdk`, then install the tarballs into `examples/packed-consumer` outside the workspace.
   **Experiments:** a CommonJS `require()` consumer; runtime version skew; the SDK installed without `zod` resolvable.
5. GitHub Actions: install → test → generate → `tsc` on generated SDK → pack → run packed consumer.

**Scenario matrix:**

| Scenario | How it's injected | Expected SDK behavior |
|---|---|---|
| Server down | Stop the API | `NetworkError` after bounded retries (GET), no retry (POST without key) |
| Slow response | `latency` 15 s | Attempt `TimeoutError`, retry, then total `TimeoutError` at the deadline |
| HTTP 503 then 200 | `http-503`, count 1 | One retry, success; timeline shows backoff |
| HTTP 500 | `http-500` | `ServerError`, no retry |
| HTTP 429 with `Retry-After: 2` | `http-429` | Waits about 2 s, retries |
| `Retry-After` beyond deadline | `http-429` with `Retry-After: 60` | `RateLimitError` immediately, no wait |
| Invalid `Retry-After` | `http-429` with garbage header | Falls back to backoff |
| Connection dropped | `drop-connection` | `NetworkError`, retried if eligible |
| Payment committed, response lost | `commit-then-drop` on POST `/v1/payments` | Retry with the same key returns the original payment; exactly 1 payment exists |
| Same key, different body | Caller reuses a key | `ApiError` 422 |
| Malformed JSON | `malformed-json` | `ResponseValidationError` (`invalid_json`) |
| HTML error page | `html-body` with 502 | `ServerError`, body snippet in context, no crash |
| Wrong content type on 200 | `wrong-content-type` | `ResponseValidationError` (`unexpected_content_type`) |
| Amount as string | `amount-as-string` | `schema_mismatch` in strict/compatible; silent bug in `off` |
| Null in non-nullable field | `null-field` | `schema_mismatch` |
| Missing required field | `missing-field` | `schema_mismatch` |
| Extra field | `extra-field` | Accepted in compatible, rejected in strict |
| New enum value | `unknown-enum` | `schema_mismatch` in both modes (D9). Discuss: outage vs safety |
| Expired token | `TOKEN_TTL_SECONDS=2` + delay | 401 → refresh once → success |
| Revoked API key | Seed flag | `AuthenticationError`, no retry |
| Caller cancels mid-backoff | Abort the signal during a retry wait | Native `AbortError`, no further attempts |

**Done when:**
- Every row in the matrix has a passing scenario script.
- At least 6 incident reports exist.
- The packed SDK installs and runs in a clean directory.
- CI is green.

---

## 9. Testing

| Layer | What | How |
|---|---|---|
| Generator diagnostics | Each broken fixture produces the expected `code` | Vitest, fixtures in `specs/broken/` |
| IR | Operations, models, security, naming | Vitest, assertions on the IR |
| Generated output | Unchanged output stays unchanged | Snapshot tests |
| Compilation | Generated SDK type-checks | `tsc --noEmit` in a test |
| Runtime unit | Retries, backoff, deadlines, tokens, serialization, validation | Mocked `fetch`, injected clock and random |
| API | Routes, auth, idempotency | Supertest |
| Integration | Generated SDK against the real API | API started on a random port in the test process |
| Lab | Failure scenarios | `lab/scenarios/*`, also run in CI |

---

## 10. Stretch backlog

Bring an item back only once M1–M3 are done, and only for the reason given.

| Item | Bring it back when you want to study… |
|---|---|
| Postgres for idempotency | crash-before-commit, and concurrent same-key requests resolved by a real unique constraint |
| Redis token-bucket rate limiter | quotas enforced across multiple API instances; fail-open vs fail-closed |
| Toxiproxy | TCP-level faults: bandwidth limits, a reset partway through the body, slow-drip responses |
| Spec diff + semver suggestion (over the IR) | breaking vs non-breaking API changes and SDK versioning |
| Auto-paging async iterator (`x-pagination`) | SDK ergonomics for list endpoints |
| Next.js consumer | CORS, server-only secrets, bundling the SDK |
| Playground UI | a visual demo; reuse the lifecycle events from §6.7 |
| `allOf` / `oneOf` + discriminator | polymorphic models and ambiguous matching |
| Request validation with Zod | catching bad input before it hits the network |
| Open enums (`"a" \| "b" \| (string & {})`) | forward-compatible enums (pairs with the D9 experiment) |
| Dual ESM/CJS publish | the CJS consumer failure from M3 |
| Verdaccio | private-registry publishing and version ranges |
| Keeping customer edits across regeneration | extension points vs merge-based regeneration |
| PKCE, auth code, refresh tokens | user-facing OAuth flows |
| DNS, TLS and proxy misconfiguration | environment-level failures |
| OpenTelemetry / metrics | tracing across SDK → API |
| OpenAPI 3.1 | spec-version compatibility |

---

## 11. Working method

For each component:

1. Build the simplest happy path.
2. Break it on purpose (a scenario from §8).
3. Investigate using the timeline, the API logs, the generated code and the request bytes.
4. Fix it, and write down the trade-off you chose.
5. Add a regression test.
6. Write an incident report if the failure is worth discussing in the interview.

**Incident report template** (`lab/incidents/NNN-short-name.md`):

| Field | Example |
|---|---|
| Customer complaint | "SDK returns 401, but Postman works" |
| Initial hypothesis | Expired token |
| Actual root cause | Spec declares `X-Api-Token`; API expects `X-API-Key` |
| Affected component | API specification |
| How it was found | Compared SDK request headers (timeline) to the working cURL request |
| Workaround | Pass the header via `options.headers` |
| Permanent fix | Correct the spec, regenerate, add an auth contract test |
| Regression test | Integration test asserts the SDK request succeeds with the documented scheme |
| Interview angle | Valid spec + valid code ≠ working integration |
