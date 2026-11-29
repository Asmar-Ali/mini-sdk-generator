import { readFile } from "node:fs/promises";
import { parseDocument } from "yaml";
import type { Diagnostics } from "../diagnostics.js";
import { isObject, type JsonObject } from "./document.js";

/** Reads YAML or JSON (JSON is valid YAML). Returns undefined after reporting syntax errors. */
export async function loadSpec(path: string, diagnostics: Diagnostics): Promise<JsonObject | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    diagnostics.error("syntax", "FILE_NOT_READABLE", `Cannot read ${path}: ${(error as Error).message}`);
    return undefined;
  }
  return parseSpec(text, diagnostics);
}

export function parseSpec(text: string, diagnostics: Diagnostics): JsonObject | undefined {
  const parsed = parseDocument(text, { prettyErrors: true });
  if (parsed.errors.length > 0) {
    for (const error of parsed.errors) {
      const line = error.linePos?.[0].line;
      diagnostics.list.push({
        level: "error",
        stage: "syntax",
        code: "INVALID_SYNTAX",
        message: `Fix the YAML/JSON syntax. ${error.message.split("\n")[0]}`,
        ...(line === undefined ? {} : { line }),
      });
    }
    return undefined;
  }
  let value: unknown;
  try {
    value = parsed.toJS();
    JSON.stringify(value); // rejects self-referencing YAML aliases
  } catch (error) {
    diagnostics.error("syntax", "INVALID_DOCUMENT", `The document cannot be expanded: ${(error as Error).message}`);
    return undefined;
  }
  if (!isObject(value)) {
    diagnostics.error("syntax", "INVALID_DOCUMENT", "The document root must be an object");
    return undefined;
  }
  return value;
}
