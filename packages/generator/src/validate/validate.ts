import type { Diagnostics } from "../diagnostics.js";
import type { JsonObject } from "../load/document.js";
import { checkCircular } from "./circular.js";
import { checkCompatibility } from "./compatibility.js";
import { checkOpenApi } from "./openapi.js";
import { checkRefs } from "./refs.js";
import { checkVersion } from "./version.js";

/**
 * Runs the checks in dependency order and stops at the first step that finds errors:
 * later steps assume the version is right and every $ref resolves without cycles.
 */
export async function validateDocument(document: JsonObject, diagnostics: Diagnostics): Promise<void> {
  const steps = [checkVersion, checkRefs, checkCircular, checkOpenApi, checkCompatibility];
  for (const step of steps) {
    await step(document, diagnostics);
    if (diagnostics.hasErrors) return;
  }
}
