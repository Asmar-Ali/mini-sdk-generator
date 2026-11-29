# 007: The SDK tarball cannot be installed

Found while building M3. Reproduce it with `corepack pnpm lab packaging-npm-pack` (after `corepack pnpm bootstrap`).

| Field | Detail |
|---|---|
| Customer complaint | Simulated. "`npm install` of the SDK you sent fails with `EUNSUPPORTEDPROTOCOL`." |
| Initial hypothesis | A corrupt file, or the customer's registry settings. |
| Actual root cause | The tarball was made with `npm pack`, which copies `"@mini/sdk-runtime": "workspace:*"` into the published manifest. `workspace:` is a monorepo protocol that npm cannot install. |
| Affected component | Release process |
| How it was found | Reading `package.json` inside the tarball. In the repository everything works, because pnpm links the workspace package. |
| Workaround | None for the customer. Send a corrected tarball. |
| Permanent fix | Pack with `pnpm pack`, which rewrites `workspace:*` to the runtime's version. [scripts/pack.mjs](../../scripts/pack.mjs) does this and fails if a packed manifest still mentions `workspace:`. |
| Regression test | `corepack pnpm lab packaging-install` installs the packed tarballs outside the repository, in CI. |
| Interview angle | "Works in the monorepo" says nothing about the artifact. Install what you ship, somewhere that cannot see your source tree. |

## Evidence

```
    "@mini/sdk-runtime": "workspace:*",

npm install of that tarball:
    npm error code EUNSUPPORTEDPROTOCOL
    npm error Unsupported URL Type "workspace:": workspace:*
```

The same package packed by pnpm declares `"@mini/sdk-runtime": "0.1.0"`.

## Two related traps

- **Looking installed.** A consumer folder inside the repository can resolve packages from the repository's `node_modules` and pass while the tarball is broken. The lab copies the consumer to a temporary directory and checks where each import resolved.
- **A stranger's package.** `@mini/sdk-runtime` is not published by this project. A consumer who installed only the SDK would send npm to the public registry for that name. The packed consumer's [.npmrc](../../examples/packed-consumer/.npmrc) points the `@mini` scope at a dead address. A real release needs a scope the publisher owns.

## Trade-off

D10 says both packages are `npm pack`ed. `pnpm pack` keeps `workspace:*` in the repository, as D10 intends, at the price of requiring pnpm to release ([decision P1](../../docs/decisions.md#p1-tarballs-are-made-with-pnpm-pack)).
