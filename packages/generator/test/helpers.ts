import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type { JsonObject } from "../src/load/document.js";
import type { ApiDefinition } from "../src/ir/types.js";
import { analyzeDocument } from "../src/pipeline.js";
import { renderSdk } from "../src/render/render.js";
import { writeSdk } from "../src/write.js";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const PAYMENT_SPEC = join(ROOT, "specs/payment-api.yaml");

export const yamlDocument = (text: string) => parse(text) as JsonObject;

export async function mustAnalyze(document: JsonObject): Promise<ApiDefinition> {
  const { api, diagnostics } = await analyzeDocument(document);
  if (!api) throw new Error(JSON.stringify(diagnostics, null, 2));
  return api;
}

/** Inside the repo, so the generated code resolves @mini/sdk-runtime and zod. */
export async function tempDir(): Promise<string> {
  await mkdir(join(ROOT, ".tmp"), { recursive: true });
  return mkdtemp(join(ROOT, ".tmp/sdk-"));
}

export async function generateInto(dir: string, api: ApiDefinition): Promise<void> {
  await writeSdk(dir, renderSdk(api, { packageName: "test-sdk" }));
}

/** `tsc --noEmit` on a generated SDK. Needs the runtime to be built (`pnpm test` does that). */
export function typeCheck(dir: string): void {
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  try {
    execFileSync(process.execPath, [tsc, "--noEmit", "-p", dir], { encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    throw new Error(`tsc failed:\n${(error as { stdout: string }).stdout}`);
  }
}
