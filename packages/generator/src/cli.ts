#!/usr/bin/env node
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { formatDiagnostic } from "./diagnostics.js";
import { analyzeSpec } from "./pipeline.js";
import { renderSdk } from "./render/render.js";
import { OutputDirectoryError, writeSdk } from "./write.js";

const USAGE = `Usage:
  mini-sdk-gen validate --spec <file>
  mini-sdk-gen inspect  --spec <file>
  mini-sdk-gen generate --spec <file> --output <dir>`;

/** Exit codes: 0 success, 1 the spec or output directory was rejected, 2 bad usage. */
async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { spec: { type: "string" }, output: { type: "string" }, help: { type: "boolean", short: "h" } },
    });
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  const [command, ...extra] = positionals;
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const known = command === "validate" || command === "inspect" || command === "generate";
  if (!known || extra.length > 0 || !values.spec || (command === "generate" && !values.output)) {
    console.error(USAGE);
    return 2;
  }

  const { api, diagnostics } = await analyzeSpec(values.spec);
  // stderr keeps `inspect` output pipeable.
  for (const diagnostic of diagnostics) console.error(formatDiagnostic(diagnostic));
  if (!api) return 1;

  if (command === "validate") {
    console.log(`${values.spec} is valid (${diagnostics.length} warning${diagnostics.length === 1 ? "" : "s"}).`);
  } else if (command === "inspect") {
    console.log(JSON.stringify(api, null, 2));
  } else {
    const output = resolve(values.output!);
    const packageName = basename(output).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[._]+/, "") || "sdk";
    const files = renderSdk(api, { packageName });
    try {
      await writeSdk(output, files);
    } catch (error) {
      if (!(error instanceof OutputDirectoryError)) throw error;
      console.error(error.message);
      return 1;
    }
    console.log(`Generated ${files.size} files in ${values.output}`);
  }
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
