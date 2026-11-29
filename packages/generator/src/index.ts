export { formatDiagnostic, type Diagnostic } from "./diagnostics.js";
export type * from "./ir/types.js";
export { analyzeDocument, analyzeSpec, type AnalysisResult } from "./pipeline.js";
export { renderSdk, type RenderOptions } from "./render/render.js";
export { MANIFEST, OutputDirectoryError, writeSdk } from "./write.js";
