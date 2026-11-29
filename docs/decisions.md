# Decision log

Choices made where [plan-v2.md](../plan-v2.md) was silent, ambiguous or surprising in practice. The plan's own decisions (D1 to D15) are not repeated here.

Each entry gives the choice, why it was made, and what it costs. To overturn one, change the code and the entry together.

- [Open questions after M1](#open-questions-after-m1)
- [Generator](#generator)
- [Runtime: retries, timeouts and errors](#runtime-retries-timeouts-and-errors)
- [Runtime: authentication and tokens](#runtime-authentication-and-tokens)
- [Runtime: events](#runtime-events)
- [Payment API](#payment-api)
- [Fault injection](#fault-injection)
- [Failure lab](#failure-lab)
- [Packaging](#packaging)
- [CI](#ci)
- [Naming](#naming)

---

## Open questions after M1

### O1. When is a request body optional?

- **Choice:** Only when the spec says `requestBody.required: false`. An omitted `required` means the body is required.
- **Why:** Plan §5.3 says "required unless the spec marks it optional". A forgotten `required: true` is a more likely mistake than an intentionally optional body, and a compile error is cheaper than a 400 at runtime.
- **Cost:** Deviates from OpenAPI, whose default is optional. A spec relying on that default must add `required: false`.

### O2. Relax the allow-list for common keywords such as `format: int64`?

- **Choice:** No. They stay compatibility errors.
- **Why:** D1 asks for an explicit allow-list. Accepting `int64` and mapping it to `number` would silently lose precision above 2^53, which matters for money and IDs. A rejected keyword is visible and has a one-line fix.
- **Cost:** Many real specs will not generate without edits.

### O3. Is Node 22 really supported?

- **Choice:** Keep `engines: >=22`.
- **Why:** At M2, bootstrap, all tests, every experiment and the consumer passed on Node 22.23.5 and 24.15.0.
- **Since M3:** CI runs Node 22 and 24. The M3 work itself has only been run on 24.15.0; the workflow's first run on GitHub is the check for 22.

### O4. Initialize git?

- **Choice:** Not done in M2.
- **Why:** Creating a repository and its history is the owner's call, and nothing in M2 depends on it.
- **Since M3:** The owner has initialized it. Committing and pushing remain the owner's call.

---

## Generator

### G1. IR additions

- **Choice:** Added `bodyRequired` to operations and `description` to models.
- **Why:** Rendering the signature needs the first, and JSDoc on interfaces needs the second.

### G2. Component schemas that are not objects

- **Choice:** Enums, arrays, records and primitives are inlined where referenced. Only objects with named fields become models.
- **Why:** The IR has no type alias, and specs commonly name their enums.
- **Cost:** `PaymentStatus` has no exported TypeScript name.

### G3. Unsafe property names

- **Choice:** Reject `__proto__`, and optional properties named like `Object.prototype` members (`toString`, `constructor`).
- **Why:** Zod reads `input[name]` and finds the inherited member when the field is absent, so validation would always fail.

### G4. Regeneration

- **Choice:** The generator lists its files in `.mini-sdk-gen.json`, deletes only those, and refuses a non-empty directory it did not create.
- **Why:** Stale models must disappear, but `--output .` must never delete someone's work.

### G5. Annotations

- **Choice:** `title` and `summary` are ignored silently; `example`, `examples` and `externalDocs` warn.
- **Why:** The first two cannot affect generated code, and warning on them would bury real warnings.

### G6. A declared `Idempotency-Key` wins over the HTTP method

- **Choice:** Any operation declaring the header is `"with-key"`, including `PUT` and `DELETE`. Plan §5.2 lists the method rule first.
- **Why:** The header is removed from the generated params, so marking a `PUT` as `"always"` would mean the key is never sent, even if the API requires it. Retry eligibility is the same either way.

---

## Runtime: retries, timeouts and errors

### R1. Non-idempotent operations are never retried

- **Choice:** No retry, even when the request provably never reached the server (for example `ECONNREFUSED` or a 429).
- **Why:** The scenario matrix expects "no retry (POST without key)" when the server is down. Deciding whether bytes reached the server is unreliable through `fetch`.
- **Cost:** Some safe retries are skipped. Plan §6.4's wording would allow them.

### R2. Token request failures follow the same rules

- **Choice:** A failed token fetch is retried only if the operation itself is retryable.
- **Why:** One rule is easier to reason about during an incident.
- **Cost:** A `POST` without a key fails on a brief token outage, although retrying it would be safe.

### R3. `409 idempotency_in_progress` is not retried

- **Choice:** It surfaces as `ConflictError`.
- **Why:** D5 lists the retryable statuses. A 409 also means real conflicts (`already_refunded`), and telling them apart would tie the generic runtime to this API's error types.
- **Cost:** A write slower than `timeoutMs` ends in a conflict although it succeeds. See [incident 004](../lab/incidents/004-retry-while-in-progress.md).
- **Revisit when:** the spec can declare which conflicts are transient.

### R4. Errors report the idempotency key

- **Choice:** Added `idempotencyKey` to `ErrorContext`.
- **Why:** When the SDK generates the key, the caller otherwise cannot repeat a failed write safely. This is the recovery path for R3 and for [incident 001](../lab/incidents/001-amount-as-string.md). A key is not a credential.

### R5. A key the operation would ignore is an error

- **Choice:** Passing `idempotencyKey` to an operation without the header throws `ConfigurationError`.
- **Why:** Silently ignoring it would let a caller believe a retry is safe.

### R6. What counts as a DNS failure

- **Choice:** `ENOTFOUND` and the `EAI_*` codes, including the temporary `EAI_AGAIN`. None are retried.
- **Why:** Plan §6.4 excludes DNS failures without distinguishing them.
- **Cost:** A momentary resolver problem fails immediately.

### R7. Meaning of `context.retryable`

- **Choice:** True when the failure is transient and the operation is safe to repeat, even after the SDK has used up its retries.
- **Why:** It answers the question the caller has: "may I try again?"

### R8. Redirects are not followed

- **Choice:** `redirect: "manual"`; a 3xx becomes `ApiError`.
- **Why:** `fetch` forwards custom headers such as `X-API-Key` across origins, and a redirected token request would resend the client secret.
- **Cost:** An API that redirects legitimately needs its final URL in `baseUrl`.

### R9. How far redaction goes

- **Choice:** Known credentials, and the strings and numbers of the request body (4 characters or more), are scrubbed from error envelopes, body snippets and network error causes. Envelopes keep only `type`, `message` and `requestId`.
- **Why:** The rule says errors never include secrets or request bodies, and servers and proxies echo both.
- **Cost:** A server message can show `[redacted]` where it repeats an ordinary request value. Values under 4 characters are not scrubbed.

### R10. Body snippet for non-envelope errors

- **Choice:** Added `context.bodySnippet`: the first 200 characters of a non-2xx body, scrubbed before truncation. Never taken from a 2xx body.
- **Why:** The scenario matrix expects it for HTML error pages. A 2xx body is customer data.

### R11. Timeouts that conflict

- **Choice:** A per-call `timeoutMs` above the total is capped by the total deadline. A client `timeoutMs` above `totalTimeoutMs` throws, including above the 30 s default.
- **Why:** The total is the guarantee callers build on, and plan §6.1 makes the client-level conflict an error.
- **Cost:** Setting only `timeoutMs: 60_000` requires setting `totalTimeoutMs` too.

### R12. Timers

- **Choice:** An `AbortController` with a timer from the injectable clock, not `AbortSignal.timeout`. `AbortSignal.any` still combines signals.
- **Why:** Fake timers cannot drive `AbortSignal.timeout`, and §6.4 requires deterministic time.

---

## Runtime: authentication and tokens

### T1. The 30-second refresh margin is fixed

- **Choice:** As written in §6.5, with no adjustment for short-lived tokens.
- **Why:** The plan is explicit, and a fixed rule is predictable.
- **Cost:** Tokens living under 30 s are fetched again on every call. See [L2](#l2-expired-tokens-come-from-moving-the-servers-clock).

### T2. Which 401s refresh the token

- **Choice:** Only when the managed token is what was sent. Applies to every method. A late 401 for an old token does not discard a newer one.
- **Why:** A 401 means nothing executed, so repeating is safe. Without the last rule, concurrent calls holding one stale token would cause repeated refreshes.

### T3. Unusual token responses

- **Choice:** No `expires_in`: cache until a 401. Status 400 or 401: `AuthenticationError`. Other statuses: the matching class (`ServerError`, `RateLimitError`), retried by the usual rules. An unusable 200: `AuthenticationError`.
- **Why:** §6.5 names only the 400/401 and network cases. A 503 is not a credential problem and should not be reported as one.

### T4. Resolving the token URL

- **Choice:** Standard URL resolution against `baseUrl`: `oauth/token` keeps the base path, `/oauth/token` starts at the origin, an absolute URL is used as is.
- **Why:** It is what URLs mean elsewhere.
- **Cost:** With an absolute `tokenUrl` in a spec, pointing `baseUrl` at localhost still sends the client secret to the spec's host. Set `auth.<name>.tokenUrl` to override.

### T5. Credential shapes and checks

- **Choice:** A bearer credential is a static string. All credentials are validated in the constructor, and header values must be printable ASCII.
- **Why:** No scenario needs a rotating bearer token. A stray newline would otherwise make `fetch` throw an error that quotes the secret.

---

## Runtime: events

### E1. Additions to the event shape

- **Choice:** Every event has a `callId`; `t` is milliseconds since the Unix epoch.
- **Why:** Concurrent calls cannot be told apart otherwise, and epoch time lines up with the API's logs.

### E2. Ordering

- **Choice:** `attempt.start` comes before any token fetch. Calls rejected before sending emit nothing. Exceptions from `onEvent` are swallowed.
- **Why:** Every attempt then has a start and an end, even when the token request is what failed. A logging bug must not fail a payment.

---

## Payment API

### A1. Scopes for customer routes

- **Choice:** Customers use `payments:read` and `payments:write`.
- **Why:** The plan defines three scopes and marks those routes "read" and "write".

### A2. Two credentials on one request

- **Choice:** If `Authorization` is present it is the only one checked.
- **Why:** Falling back to the API key would hide a broken token.

### A3. Token endpoint format

- **Choice:** Form-encoded requests only; errors use the API's envelope, not the OAuth `{"error": "..."}` shape.
- **Why:** Form encoding is what real authorization servers accept. The plan asks for one envelope, and the runtime reads either shape.

### A4. Refund rules

- **Choice:** Full refunds of `completed` payments only. Body `{ reason? }`. A second refund is `409 already_refunded`; other statuses are `409 payment_not_refundable`.
- **Why:** The plan specifies only the first 409. Partial refunds would make "already refunded" ambiguous.
- **Cost:** Payments created through the API stay `pending`, so only seeded ones can be refunded. Restart the API to reseed.

### A5. What idempotency stores

- **Choice:** Only successful responses, as a snapshot. A failed request releases its key. The header is optional.
- **Why:** Failures here change nothing, so re-running is safe and a corrected request can reuse the key. The SDK always sends a key, and cURL stays easy.
- **Cost:** An API whose failures can leave partial effects would need to store them.

### A6. Signing secret

- **Choice:** Random per process unless `JWT_SECRET` is set.
- **Why:** No secret in the repository, and a restart is a realistic way to invalidate tokens.

### A7. Seeded credentials are committed

- **Choice:** Fake keys and clients in `apps/payment-api/seed/credentials.json`.
- **Why:** The lab must run with no setup. Never reuse this pattern for real credentials.

### A8. Query values are not logged

- **Choice:** The access log records the path and query key names.
- **Why:** [Incident 003](../lab/incidents/003-api-key-in-query.md): clients can put credentials in a URL.

### A9. What the spec covers

- **Choice:** `/health` was added as the public operation. `/oauth/token` is left out.
- **Why:** Health demonstrates `security: []`. The token request is form-encoded (unsupported) and handled by the runtime.

### A10. Slow writes

- **Choice:** M2 used a `writeDelayMs` app option. It is now the `slow-write` fault ([F6](#f6-the-old-test-switches-are-gone)).
- **Why:** It makes "in progress" reachable in tests.

---

## Fault injection

### F1. Which request a fault hits

- **Choice:** The oldest queued fault that matches. `match` is a path prefix on whole segments, and an added `method` field narrows it. Faults act before authentication. An option that the scenario would ignore is rejected.
- **Why:** The matrix needs "POST `/v1/payments`", which a path alone cannot say. Gateway failures happen whether or not the caller is authenticated. A silently ignored option would make a scenario prove nothing.

### F2. Body faults corrupt the response on its way out

- **Choice:** Contract and encoding faults rewrite successful responses as they are sent. Handlers and the store are untouched.
- **Why:** One mechanism covers every route, and the API code stays correct.
- **Cost:** A stored idempotent response stays clean, so replaying a key after the fault recovers. A real serialization bug could be stored and replayed. See [incident 001](../lab/incidents/001-amount-as-string.md).

### F3. `latency` delays the answer; `slow-write` delays the work

- **Choice:** Two faults. `latency` runs the handler at once and holds the response. `slow-write`, not in the plan, waits inside a payment write while the idempotency key is reserved.
- **Why:** They lead to different outcomes. After `latency`, a retry replays the stored response. After `slow-write`, it gets `409 idempotency_in_progress` ([incident 004](../lab/incidents/004-retry-while-in-progress.md)).

### F4. Field faults alter one record

- **Choice:** `null-field`, `missing-field`, `extra-field` and `unknown-enum` change the first record of a page. `amount-as-string` changes every record.
- **Why:** One bad row among good ones is the realistic case and shows that it fails the whole page. A serializer bug affects every row.

### F5. The control endpoint is local only

- **Choice:** `/__faults` has no credentials and refuses non-loopback connections. It does not exist unless faults are enabled.
- **Why:** The API listens on all interfaces, so anyone on the network could otherwise break it.
- **Cost:** It cannot be driven from another machine or from outside a container.

### F6. The old test switches are gone

- **Choice:** `AMOUNT_AS_STRING`, the `quirks` option and `writeDelayMs` were removed in favour of faults.
- **Why:** Settled at the end of M2: one way to break the API.

---

## Failure lab

### L1. Client budgets are scaled down for the slow response

- **Choice:** The fault is the matrix's 15 s. The client uses 1 s per attempt and 2.5 s in total instead of 10 s and 30 s.
- **Why:** The same sequence (timeout, retry, timeout, deadline) in 2.5 s instead of 30 s.
- **Cost:** The default values themselves are covered only by unit tests with a fake clock. Several scenarios assert real elapsed time, with a few hundred milliseconds of margin, so a badly overloaded machine could fail them.

### L2. Expired tokens come from moving the server's clock

- **Choice:** Not `TOKEN_TTL_SECONDS=2` plus a delay, as the matrix suggests.
- **Why:** Because of [T1](#t1-the-30-second-refresh-margin-is-fixed) the SDK would refresh before every call and no 401 would occur.

### L3. Commands

- **Choice:** `pnpm lab <name>`, `pnpm lab all` for everything offline, `pnpm lab packaging` for the tarball scenarios. The `experiment:*` scripts were removed.
- **Why:** The plan names `pnpm lab <scenario>`. Packaging needs the npm registry and is much slower.

### L4. The lab runs compiled code

- **Choice:** `pnpm lab` does not build first.
- **Why:** The same convention as the consumer and the former experiments, and each run starts at once.
- **Cost:** An edited scenario runs stale until `pnpm examples:build`.

---

## Packaging

### P1. Tarballs are made with `pnpm pack`

- **Choice:** Not `npm pack`, which D10 and the M3 list name.
- **Why:** `npm pack` leaves `workspace:*` in the manifest and the result cannot be installed ([incident 007](../lab/incidents/007-npm-pack-workspace-protocol.md)).
- **Cost:** Releasing requires pnpm.

### P2. The packed SDK pins the exact runtime version

- **Choice:** Keep `workspace:*` in the generator's output, which packs to an exact version.
- **Why:** D10 as written. The SDK is only run against the runtime it was packed with.
- **Cost:** A runtime fix needs no regeneration but does need the SDK packed and released again, and an application cannot upgrade the runtime alone ([incident 009](../lab/incidents/009-runtime-version-skew.md)).
- **Revisit when:** there is a registry and a compatibility promise. `workspace:^` would then be the candidate.

### P3. The consumer runs from a temporary directory

- **Choice:** `examples/packed-consumer` is a template; the lab copies it to the system's temporary directory before installing.
- **Why:** Anywhere inside the repository, Node can resolve packages from the repository's `node_modules` and hide a broken tarball.

### P4. The `@mini` scope points at a dead registry

- **Choice:** The consumer's `.npmrc` sets it to `http://127.0.0.1:9/`.
- **Why:** These packages are not published by this project. npm must never fetch a same-named package from the public registry.
- **Cost:** It must be removed or repointed if the packages are ever published.

### P5. CommonJS stays unsupported, and `engines` stays `>=22`

- **Choice:** No change to the generated package.
- **Why:** D11. `require()` happens to work on Node 22.12 and later; ESM imports work on every Node 22.
- **Cost:** `engines` does not warn the CommonJS users it fails ([incident 008](../lab/incidents/008-commonjs-consumer.md)).

---

## CI

### C1. What the workflow does

- **Choice:** Node 22 and 24 on pushes to `main` and on pull requests; the whole lab, including packaging; actions referenced by major version; read-only permissions.
- **Why:** The two versions are the oldest supported line and the one used for development.
- **Cost:** Major-version tags can move. Pinning commit SHAs is the stricter choice.

---

## Naming

### N1. The project is "Mini SDK Generator"

- **Choice:** Titles use "Mini SDK Generator". Identifiers stay `mini-sdk-gen`, which the directory, the root package and the CLI already used.
- **Why:** The owner asked for the old name to be dropped from the project's name.
