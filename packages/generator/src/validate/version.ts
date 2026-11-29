import type { Diagnostics } from "../diagnostics.js";
import type { JsonObject } from "../load/document.js";

export function checkVersion(document: JsonObject, diagnostics: Diagnostics): void {
  if (document.swagger !== undefined) {
    diagnostics.error(
      "compatibility",
      "UNSUPPORTED_OPENAPI_VERSION",
      `OpenAPI ${String(document.swagger)} (Swagger) is not supported. Convert the spec to OpenAPI 3.0.x.`,
      "/swagger",
    );
  } else if (document.openapi === undefined) {
    diagnostics.error("openapi", "MISSING_OPENAPI_VERSION", 'Add an "openapi: 3.0.3" field.');
  } else if (typeof document.openapi !== "string" || !/^3\.0\.\d+$/.test(document.openapi)) {
    diagnostics.error(
      "compatibility",
      "UNSUPPORTED_OPENAPI_VERSION",
      `OpenAPI ${String(document.openapi)} is not supported. Use a 3.0.x version.`,
      "/openapi",
    );
  }
}
