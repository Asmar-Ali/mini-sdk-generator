import type { Diagnostics } from "../diagnostics.js";
import { isObject, obj, pointer, resolvePointer } from "../load/document.js";

const SUPPORTED_PREFIXES = ["#/components/schemas/", "#/components/parameters/"];
/** Keys that hold free-form data, where a "$ref" key means nothing. */
const DATA_KEYS = new Set(["example", "examples", "default", "enum"]);
/** Objects whose keys are user-chosen names, so "default" or "example" there are not keywords. */
const NAME_MAPS = new Set(["properties", "schemas", "parameters", "responses"]);

export function checkRefs(document: unknown, diagnostics: Diagnostics): void {
  const walk = (node: unknown, path: (string | number)[], isNameMap: boolean) => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, [...path, index], false));
      return;
    }
    if (!isObject(node)) return;
    if (!isNameMap && typeof node.$ref === "string") checkRef(node.$ref, pointer(...path, "$ref"));
    for (const [key, value] of Object.entries(node)) {
      if (!isNameMap && (DATA_KEYS.has(key) || key.startsWith("x-"))) continue;
      // A property that happens to be called "properties" is a schema, not another name map.
      walk(value, [...path, key], !isNameMap && NAME_MAPS.has(key));
    }
  };

  const checkRef = (ref: string, at: string) => {
    if (!ref.startsWith("#")) {
      diagnostics.error(
        "compatibility",
        "EXTERNAL_REF",
        `External reference "${ref}" is not supported. Copy the definition into #/components.`,
        at,
      );
    } else if (resolvePointer(document, ref) === undefined) {
      diagnostics.error("openapi", "MISSING_REF_TARGET", `"${ref}" does not exist. Define it or fix the reference.`, at);
    } else if (!SUPPORTED_PREFIXES.some((prefix) => ref.startsWith(prefix) && !ref.slice(prefix.length).includes("/"))) {
      diagnostics.error(
        "compatibility",
        "UNSUPPORTED_REF",
        `"${ref}" is not supported. Only #/components/schemas/<Name> and #/components/parameters/<Name> may be referenced.`,
        at,
      );
    }
  };

  walk(obj(document), [], false);
}
