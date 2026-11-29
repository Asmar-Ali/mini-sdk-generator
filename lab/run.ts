// pnpm lab <scenario> | all | packaging
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** A hung scenario fails the run instead of stalling CI. */
const TIMEOUT_MS = 180_000;

// Names come from the sources, so a stale compiled file of a removed scenario is ignored.
const names = readdirSync(new URL("../scenarios/", import.meta.url))
  .filter((file) => file.endsWith(".ts") && !file.endsWith("support.ts"))
  .map((file) => file.slice(0, -".ts".length))
  .sort();
// The packaging scenarios install from the npm registry, so "all" leaves them out.
const packaging = names.filter((name) => name.startsWith("packaging-"));
const groups: Record<string, string[]> = { all: names.filter((name) => !packaging.includes(name)), packaging };

const [target, ...extra] = process.argv.slice(2);
const selected = target === undefined || extra.length > 0 ? undefined : (groups[target] ?? (names.includes(target) ? [target] : undefined));

if (!selected) {
  if (target !== undefined) console.error(`Unknown scenario: ${[target, ...extra].join(" ")}\n`);
  console.log(`Usage: pnpm lab <scenario> | all | packaging\n\nOffline:\n  ${groups.all!.join("\n  ")}`);
  console.log(`\nPackaging (needs the npm registry):\n  ${packaging.join("\n  ")}`);
  process.exit(target === undefined ? 0 : 2);
}

const failed: string[] = [];
for (const name of selected) {
  const script = fileURLToPath(new URL(`./scenarios/${name}.js`, import.meta.url));
  console.log(`\n=== ${name} ===`);
  if (!existsSync(script)) {
    console.error("Not compiled yet. Run: corepack pnpm examples:build");
    failed.push(name);
    continue;
  }
  const { status, error } = spawnSync(process.execPath, [script], { stdio: "inherit", timeout: TIMEOUT_MS });
  if (error) console.error(error.message);
  if (status !== 0) failed.push(name);
}

if (selected.length > 1) console.log(`\n${selected.length - failed.length} of ${selected.length} scenarios passed.`);
if (failed.length > 0) {
  console.error(`Failed: ${failed.join(", ")}`);
  process.exitCode = 1;
}
