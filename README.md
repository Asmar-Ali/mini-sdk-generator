# MiniAPIMatic

Generates a TypeScript SDK from an OpenAPI 3.0 spec (within a defined subset). The plan is in [plan-v2.md](plan-v2.md).

**Status:** M1 (generator vertical slice) and M2 (auth, errors, resilience) are built. M3 (fault lab, packaging, CI) is not started.

Choices made along the way, with the reasons, are in [docs/decisions.md](docs/decisions.md).

## Setup

Needs Node 22+. pnpm runs through Corepack.

```sh
corepack pnpm bootstrap   # install, build, generate the SDK, build it and the examples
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
| `AMOUNT_AS_STRING` | off | `1` breaks the contract on purpose |

Fake lab credentials are in [apps/payment-api/seed/credentials.json](apps/payment-api/seed/credentials.json). With cURL:

```sh
curl -H 'X-API-Key: lab_key_full_4f9a2c81d7e3' http://localhost:4000/v1/payments
```

## Experiments

Each starts its own API, asserts what should happen and prints what did.

| Command (`corepack pnpm ...`) | Shows | Report |
|---|---|---|
| `experiment:amount-as-string` | A contract break the types cannot catch | [001](lab/incidents/001-amount-as-string.md) |
| `experiment:api-key-wrong-header` | cURL works, the SDK gets 401 | [002](lab/incidents/002-wrong-api-key-header.md) |
| `experiment:api-key-in-query` | A credential travelling in the URL | [003](lab/incidents/003-api-key-in-query.md) |
| `experiment:retry-while-in-progress` | A 409 for a payment that gets created | [004](lab/incidents/004-retry-while-in-progress.md) |
| `experiment:token-single-flight` | 100 concurrent calls, one token request | |
| `experiment:token-expiry` | 401, one refresh, success | |
| `experiment:missing-scope` | 403 with no retry | |

`corepack pnpm experiments` runs them all.

## CLI

```sh
corepack pnpm cli validate --spec specs/payment-api.yaml
corepack pnpm cli inspect  --spec specs/payment-api.yaml
corepack pnpm cli generate --spec specs/payment-api.yaml --output generated/payment-sdk
```

After changing the spec: `corepack pnpm generate && corepack pnpm sdk:build && corepack pnpm examples:build`.
# mini-sdk-generator
