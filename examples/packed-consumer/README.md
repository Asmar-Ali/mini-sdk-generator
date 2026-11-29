# Packed consumer

An application that installs the SDK from tarballs, the way a customer would. It is not part of the pnpm workspace, and it only means something **outside** the repository: inside it, Node would also find packages in the repository's `node_modules`.

`corepack pnpm lab packaging-install` does that: it packs both packages, copies this folder to a temporary directory, runs `npm install` and `tsc`, and runs the result against a local API.

By hand, from the repository root:

```sh
corepack pnpm bootstrap
dir=$(mktemp -d)
cp -R examples/packed-consumer/. "$dir"
corepack pnpm pack:sdk "$dir/tarballs"
cd "$dir" && npm install --no-audit --no-fund && npm run build
BASE_URL=http://localhost:4000 CLIENT_ID=lab-client CLIENT_SECRET=lab-secret-7d41b9e2a6c0 npm start
```

The last line needs the API running (`corepack pnpm api` in the repository). The credentials are the fake lab ones.
