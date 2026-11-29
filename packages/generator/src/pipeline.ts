import { Diagnostics, type Diagnostic } from "./diagnostics.js";
import { buildIr } from "./ir/build.js";
import type { ApiDefinition } from "./ir/types.js";
import type { JsonObject } from "./load/document.js";
import { loadSpec } from "./load/load.js";
import { validateDocument } from "./validate/validate.js";

export interface AnalysisResult {
  /** Present only when there are no errors. */
  api?: ApiDefinition;
  diagnostics: Diagnostic[];
}

/** load → validate → build IR. Naming collisions are only known once the IR is built. */
export async function analyzeSpec(path: string): Promise<AnalysisResult> {
  const diagnostics = new Diagnostics();
  const document = await loadSpec(path, diagnostics);
  return document ? analyzeDocument(document, diagnostics) : { diagnostics: diagnostics.list };
}

export async function analyzeDocument(document: JsonObject, diagnostics = new Diagnostics()): Promise<AnalysisResult> {
  await validateDocument(document, diagnostics);
  if (diagnostics.hasErrors) return { diagnostics: diagnostics.list };
  const api = buildIr(document, diagnostics);
  return diagnostics.hasErrors ? { diagnostics: diagnostics.list } : { api, diagnostics: diagnostics.list };
}
