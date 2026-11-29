# Mini SDK Generator

Generates a TypeScript SDK from an OpenAPI 3.0 spec (within a defined subset), runs it against a real API, and breaks things on purpose to see how the SDK behaves. The plan is in [plan-v2.md](plan-v2.md).

**Status:** M1 (generator vertical slice), M2 (auth, errors, resilience) and M3 (fault lab, packaging, CI) are built. The [CI workflow](.github/workflows/ci.yml) has not run on GitHub yet.

Choices made along the way, with the reasons, are in [docs/decisions.md](docs/decisions.md).

## Setup

Needs Node 22+. pnpm runs through Corepack.

```sh
corepack pnpm bootstrap   # install, build, generate the SDK, build it, the examples and the lab
corepack pnpm test        # type-check and test
```

Don't run `pnpm setup`: that is a pnpm built-in which edits your shell configuration.

## Run it

```sh
corepack pnpm api         # terminal 1: http://localhost:4000
corepack pnpm consumer    # terminal 2: prints each call's timeline
```

| API variable | Default | Effect |
|---|---|---|
| `PORT` | 4000 | Listening port |
| `TOKEN_TTL_SECONDS` | 300 | Lifetime of access tokens |
| `JWT_SECRET` | random | Set it (32+ bytes) to keep tokens valid across restarts |
| `FAULTS_ENABLED` | off | `1` mounts the fault control endpoint, `/__faults` |

Fake lab credentials are in [apps/payment-api/seed/credentials.json](apps/payment-api/seed/credentials.json). With cURL:

```sh
curl -H 'X-API-Key: lab_key_full_4f9a2c81d7e3' http://localhost:4000/v1/payments
```

## Break it by hand

Start the API with `FAULTS_ENABLED=1 corepack pnpm api`, then queue a fault for the next matching requests:

```sh
curl -X POST http://localhost:4000/__faults -H 'content-type: application/json' \
  -d '{ "scenario": "http-503", "count": 2, "match": "/v1/payments" }'
curl -X DELETE http://localhost:4000/__faults   # clear the queue
```

| Scenario | Effect | Options (default) |
|---|---|---|
| `latency` | Does the work, answers late | `delayMs` (15000) |
| `slow-write` | A payment write waits while holding its idempotency key | `delayMs` (1000) |
| `drop-connection` | Closes the socket before doing anything | |
| `commit-then-drop` | Does the work, then closes the socket | |
| `http-500`, `http-503` | Error envelope with that status | |
| `http-429` | Rate limited | `retryAfter` (no header) |
| `html-body` | An HTML error page | `status` (502) |
| `malformed-json` | Truncated JSON | |
| `wrong-content-type` | JSON labelled `text/plain` | |
| `amount-as-string` | Every `amount` as a string | |
| `null-field` | One field set to `null` | `field` (`currency`) |
| `missing-field` | One field removed | `field` (`createdAt`) |
| `extra-field` | One field added | `field` (`riskScore`) |
| `unknown-enum` | One field set to `"disputed"` | `field` (`status`) |

All take `count` (1), `match` (every path) and `method` (every method). The endpoint accepts local connections only.

## Failure lab

Each scenario starts its own API, injects a failure, asserts what the SDK should do and prints the timeline. The list is in [lab/README.md](lab/README.md).

```sh
corepack pnpm lab                # list the scenarios
corepack pnpm lab commit-then-drop
corepack pnpm lab all            # every offline scenario
corepack pnpm lab packaging      # tarball installs; needs the npm registry
```

The lab runs compiled code. After changing a scenario: `corepack pnpm examples:build`. After changing the API or the runtime, run `corepack pnpm build` first.

Incident reports:

| Report | What went wrong |
|---|---|
| [001](lab/incidents/001-amount-as-string.md) | A contract break the types cannot catch |
| [002](lab/incidents/002-wrong-api-key-header.md) | cURL works, the SDK gets 401 |
| [003](lab/incidents/003-api-key-in-query.md) | A credential travelling in the URL |
| [004](lab/incidents/004-retry-while-in-progress.md) | A 409 for a payment that gets created |
| [005](lab/incidents/005-commit-then-drop.md) | The payment was taken, the answer was lost |
| [006](lab/incidents/006-unknown-enum.md) | One new status makes the payment list unreadable |
| [007](lab/incidents/007-npm-pack-workspace-protocol.md) | The SDK tarball cannot be installed |
| [008](lab/incidents/008-commonjs-consumer.md) | `require()` works on one machine and fails on another |
| [009](lab/incidents/009-runtime-version-skew.md) | A `catch` stops matching after a runtime upgrade |

## Packaging

```sh
corepack pnpm pack:sdk     # .pack/runtime.tgz and .pack/payment-sdk.tgz
```

Use this command, not `npm pack` ([why](lab/incidents/007-npm-pack-workspace-protocol.md)). [examples/packed-consumer](examples/packed-consumer/README.md) is an application that installs the two tarballs outside the repository.

The SDK is ESM only. It depends on the exact runtime version it was packed with.

## CLI

```sh
corepack pnpm cli validate --spec specs/payment-api.yaml
corepack pnpm cli inspect  --spec specs/payment-api.yaml
corepack pnpm cli generate --spec specs/payment-api.yaml --output generated/payment-sdk
```

After changing the spec: `corepack pnpm generate && corepack pnpm sdk:build && corepack pnpm examples:build`.
