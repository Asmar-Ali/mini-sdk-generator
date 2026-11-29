# 008: `require()` works on one machine and fails on another

A deliberately provoked failure (D11), reproduced in the lab. Reproduce it with `corepack pnpm lab packaging-commonjs` (after `corepack pnpm bootstrap`).

| Field | Detail |
|---|---|
| Customer complaint | Simulated. "`require('payment-sdk')` throws `ERR_REQUIRE_ESM` in production. It works on a developer's laptop." |
| Initial hypothesis | A broken or incomplete package. |
| Actual root cause | The SDK is ESM only. Node 22.12 and later can `require()` an ES module; 22.0 to 22.11 cannot without a flag. The two machines run different versions. |
| Affected component | Customer's runtime and TypeScript configuration; the SDK's declared `engines` (`>=22`) does not separate them. |
| How it was found | The error code, then `node --version` on both machines. |
| Workaround | `await import("payment-sdk")` works from CommonJS, also with the feature turned off. Or upgrade Node to 22.12 or later. |
| Permanent fix | None taken: CommonJS is not a supported target. The options are narrowing `engines` or publishing both formats (stretch backlog). |
| Regression test | `lab/scenarios/packaging-commonjs.ts`, run in CI. |
| Interview angle | "ESM only" has stopped meaning "cannot be required". The honest support statement names Node versions and compiler settings. |

## Evidence

On Node 24.15.0:

| Consumer | Result |
|---|---|
| `require("payment-sdk")` | works |
| the same with `--no-experimental-require-module` | `ERR_REQUIRE_ESM` |
| `import("payment-sdk")` with the same flag | works |
| TypeScript CommonJS file, `--module node16` or `node18` | `TS1479` |
| TypeScript CommonJS file, `--module node20` or `nodenext` | compiles |

## What was not verified

The older behaviour was produced with Node's flag, which turns the feature off. It has not been run on an actual Node 22.0 to 22.11 binary.

## Trade-off

An ESM-only package has one build, one set of type declarations and no dual-package hazard, where one process loads both an ESM and a CommonJS copy of the same error classes ([009](009-runtime-version-skew.md) shows what two copies do). The cost is customers on older toolchains.

The TypeScript results do not follow the runtime results: a project on `--module node16` fails to compile even where Node would run the code.
