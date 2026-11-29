// Builds the runtime and the generated SDK from clean and packs both as tarballs.
//   corepack pnpm pack:sdk [output directory, default .pack]
// pnpm pack, not npm pack: only pnpm rewrites "workspace:*" into a version npm can install.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(process.argv[2] ?? join(root, ".pack"));

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const pnpm = process.env.npm_execpath;
if (!pnpm) fail("Run this through pnpm: corepack pnpm pack:sdk");
if (!existsSync(join(root, "generated/payment-sdk/package.json"))) fail("No generated SDK. Run: corepack pnpm bootstrap");

const node = (args) => execFileSync(process.execPath, args, { cwd: root, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
// npm_execpath may be a JS file (run it with node) or a native binary (run it directly).
const runPnpm = (args) =>
  /\.[cm]?js$/.test(pnpm)
    ? node([pnpm, ...args])
    : execFileSync(pnpm, args, { cwd: root, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const remove = (path) => rmSync(join(root, path), { recursive: true, force: true });

// Output of deleted source files would otherwise be shipped.
remove("packages/sdk-runtime/dist");
node([tsc, "-b", "packages/sdk-runtime", "--force"]);
remove("generated/payment-sdk/dist");
node([tsc, "-p", "generated/payment-sdk"]);

mkdirSync(output, { recursive: true });
for (const [directory, name] of [
  ["packages/sdk-runtime", "runtime.tgz"],
  ["generated/payment-sdk", "payment-sdk.tgz"],
]) {
  const packed = JSON.parse(runPnpm(["--dir", directory, "pack", "--json", "--pack-destination", output]));
  if (JSON.stringify(packed.manifest ?? {}).includes("workspace:")) fail(`${packed.name}: the packed manifest still uses workspace:`);
  const target = join(output, name);
  rmSync(target, { force: true });
  // A stable file name, so a consumer's package.json survives version changes.
  renameSync(resolve(output, packed.filename), target);
  console.log(`${packed.name}@${packed.version} -> ${target}`);
}
