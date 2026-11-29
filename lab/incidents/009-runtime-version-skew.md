# 009: A `catch` stops matching after a runtime upgrade

A deliberately provoked failure, reproduced in the lab with altered copies of the runtime tarball. Reproduce it with `corepack pnpm lab packaging-version-skew` (after `corepack pnpm bootstrap`).

| Field | Detail |
|---|---|
| Customer complaint | Simulated. "Our `error instanceof NotFoundError` branch no longer runs, although the error is a `NotFoundError`." |
| Initial hypothesis | The API changed its status code. |
| Actual root cause | Two copies of `@mini/sdk-runtime` are installed. The application imports the error class from one and the SDK throws the class of the other. |
| Affected component | Customer's dependency tree |
| How it was found | `error.name` and `statusCode` are correct while `instanceof` is false. `npm ls @mini/sdk-runtime` lists two versions. |
| Workaround | Import error classes from `payment-sdk`, which re-exports the ones it throws. |
| Permanent fix | Remove the application's direct dependency on the runtime, or align it with the version the SDK pins. |
| Regression test | `lab/scenarios/packaging-version-skew.ts`, run in CI. |
| Interview angle | Class identity is per loaded copy. A package that exports error classes should be the place customers import them from. |

## Evidence

```
--- 1. the application upgrades the runtime on its own ---
    npm error FetchError: request to http://127.0.0.1:9/@mini%2fsdk-runtime failed, reason: connect ECONNREFUSED 127.0.0.1:9

--- 2. two copies of the runtime in one application ---
    ├── @mini/sdk-runtime@0.2.0
    └── @mini/sdk-runtime@0.1.0
    error.name: NotFoundError 404
    instanceof NotFoundError from payment-sdk: true
    instanceof NotFoundError from @mini/sdk-runtime: false

--- 3. the SDK is forced onto an incompatible runtime ---
npm install: succeeded
tsc: no errors
    SyntaxError: The requested module '@mini/sdk-runtime' does not provide an export named 'schemaFactory'
```

## How each case was produced

1. The SDK pins `0.1.0` exactly. An application that asks for `0.2.0` makes npm fetch `0.1.0` for the SDK, and in the lab that registry is deliberately unreachable.
2. An npm `overrides` entry supplies the second copy from a tarball. With a registry that serves both versions, npm would nest them without any override.
3. An override forces every copy to a `0.3.0` in which one export is renamed. Neither npm nor `tsc` objects: the compiler reads the SDK's declaration files, which do not mention the helpers its compiled code imports. The failure appears when the application starts.

## Trade-off

| Runtime dependency in the SDK | Effect |
|---|---|
| Exact version (current, from `workspace:*`) | Skew cannot happen by accident. Every runtime fix needs the SDK to be packed and released again. |
| Caret range | Runtime fixes reach customers without an SDK release. A breaking change inside the range produces case 3 for everyone. |
| Peer dependency | One copy, so `instanceof` always works. The customer has to manage the version. |

See [decision P2](../../docs/decisions.md#p2-the-packed-sdk-pins-the-exact-runtime-version).
