// One-command setup (not named "setup": `pnpm setup` is a built-in that edits your shell config).
// The second install is needed because generated/payment-sdk only
// becomes a workspace package after it has been generated (it is gitignored, D13).
import { execFileSync } from "node:child_process";

const pnpm = process.env.npm_execpath;
if (!pnpm) {
  console.error("Run this through pnpm: corepack pnpm bootstrap");
  process.exit(1);
}

// npm_execpath may be a JS file (run it with node) or a native binary (run it directly).
const isScript = /\.[cm]?js$/.test(pnpm);

for (const args of [["install"], ["run", "build"], ["run", "generate"], ["install"], ["run", "sdk:build"], ["run", "examples:build"]]) {
  console.log(`\n> pnpm ${args.join(" ")}`);
  execFileSync(isScript ? process.execPath : pnpm, isScript ? [pnpm, ...args] : args, { stdio: "inherit" });
}
