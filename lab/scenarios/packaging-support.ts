// What the packaging scenarios share: tarballs, and a consumer outside the repository.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { oauthClient } from "./support.js";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const TEMPLATE = join(ROOT, "examples/packed-consumer");

export interface Result {
  code: number | string;
  output: string;
}

/**
 * A child process that sees nothing of the repository: variables that package managers set
 * for their scripts would otherwise change how npm and Node resolve packages.
 */
export function run(cwd: string, command: string, args: string[], env: Record<string, string> = {}): Promise<Result> {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(npm_|pnpm_|NODE_PATH$|NODE_OPTIONS$|INIT_CWD$)/.test(name)),
  );
  return new Promise((resolve) => {
    // Asynchronous, so that an API running in this process can answer.
    execFile(command, args, { cwd, env: { ...clean, ...env }, timeout: 150_000, maxBuffer: 10 << 20 }, (error, stdout, stderr) => {
      resolve({ code: error ? (error.code ?? "killed") : 0, output: `${stdout}${stderr}` });
    });
  });
}

/** Prints the lines of a result that matter. */
export function show(result: Result, pattern: RegExp, limit = 8): void {
  const lines = result.output.split("\n").filter((line) => pattern.test(line));
  for (const line of lines.slice(0, limit)) console.log(`    ${line.trim().slice(0, 220)}`);
  console.log(`    (exit ${result.code})`);
}

export async function succeed(result: Promise<Result>): Promise<Result> {
  const { code, output } = await result;
  assert.equal(code, 0, output);
  return { code, output };
}

/**
 * A copy of examples/packed-consumer in a temporary directory, with freshly packed
 * tarballs beside it.
 */
export async function createConsumer(label: string) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), `mini-sdk-${label}-`)));
  assert.ok(!`${dir}${sep}`.startsWith(await realpath(ROOT)), "the consumer must be outside the repository");
  await cp(TEMPLATE, dir, {
    recursive: true,
    filter: (source) => !["node_modules", "dist", "tarballs"].includes(basename(source)),
  });
  // pack.mjs runs pnpm, so it keeps this process's environment.
  const tarballs = join(dir, "tarballs");
  await new Promise<void>((resolve, reject) => {
    execFile(process.execPath, [join(ROOT, "scripts/pack.mjs"), tarballs], { cwd: ROOT }, (error, _stdout, stderr) =>
      error ? reject(new Error(`pack failed:\n${stderr}`)) : resolve(),
    );
  });
  console.log(`consumer directory: ${dir}`);

  return {
    dir,
    tarballs,
    /** Edits the consumer's package.json before installing. */
    async editManifest(edit: (manifest: any) => void) {
      const path = join(dir, "package.json");
      const manifest = JSON.parse(await readFile(path, "utf8"));
      edit(manifest);
      await writeFile(path, JSON.stringify(manifest, null, 2));
    },
    write: (name: string, content: string) => writeFile(join(dir, name), content),
    install: () => run(dir, "npm", ["install", "--no-audit", "--no-fund"]),
    /** The consumer's own TypeScript. */
    tsc: (...args: string[]) => run(dir, process.execPath, [join(dir, "node_modules/typescript/bin/tsc"), ...args]),
    node: (args: string[], env: Record<string, string> = {}) => run(dir, process.execPath, args, env),
    remove: () => rm(dir, { recursive: true, force: true }),
  };
}

/** The environment the consumer application expects. */
export function consumerEnv(baseUrl: string): Record<string, string> {
  const { clientId, clientSecret } = oauthClient("lab-client");
  return { BASE_URL: baseUrl, CLIENT_ID: clientId, CLIENT_SECRET: clientSecret };
}
