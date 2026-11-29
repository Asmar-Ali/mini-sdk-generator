export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value as an object, or an empty one, so walkers survive malformed documents. */
export function obj(value: unknown): JsonObject {
  return isObject(value) ? value : {};
}

export function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Builds a JSON pointer: pointer("paths", "/v1/payments") → "/paths/~1v1~1payments" */
export function pointer(...segments: (string | number)[]): string {
  return segments.map((segment) => `/${String(segment).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");
}

/** Resolves a local "#/..." reference; undefined if the target does not exist. */
export function resolvePointer(document: unknown, ref: string): unknown {
  let current: unknown = document;
  for (const raw of ref.replace(/^#\/?/, "").split("/")) {
    const segment = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, segment)) return undefined;
    current = (current as JsonObject)[segment];
  }
  return current;
}

/** Follows $ref chains. Callers must have rejected missing and circular references first. */
export function deref(document: unknown, value: unknown): JsonObject {
  let current = obj(value);
  const seen = new Set<string>();
  while (typeof current.$ref === "string" && !seen.has(current.$ref)) {
    seen.add(current.$ref);
    current = obj(resolvePointer(document, current.$ref));
  }
  return current;
}

export const HTTP_METHODS = ["get", "put", "post", "delete", "patch"] as const;
export type HttpMethodKey = (typeof HTTP_METHODS)[number];

export interface OperationEntry {
  path: string;
  method: HttpMethodKey;
  pathItem: JsonObject;
  operation: JsonObject;
  pointer: string;
}

export function operationsOf(document: JsonObject): OperationEntry[] {
  const entries: OperationEntry[] = [];
  for (const [path, item] of Object.entries(obj(document.paths))) {
    if (path.startsWith("x-")) continue;
    const pathItem = obj(item);
    for (const method of HTTP_METHODS) {
      if (pathItem[method] === undefined) continue;
      entries.push({ path, method, pathItem, operation: obj(pathItem[method]), pointer: pointer("paths", path, method) });
    }
  }
  return entries;
}

export interface ResolvedParameter {
  parameter: JsonObject;
  pointer: string;
}

/** Path-item parameters merged with operation parameters; the operation wins on (in, name). */
export function parametersOf(document: JsonObject, entry: OperationEntry): ResolvedParameter[] {
  const merged = new Map<string, ResolvedParameter>();
  const sources: [unknown, string][] = [
    [entry.pathItem.parameters, pointer("paths", entry.path, "parameters")],
    [entry.operation.parameters, `${entry.pointer}/parameters`],
  ];
  for (const [list, base] of sources) {
    arr(list).forEach((item, index) => {
      const parameter = deref(document, item);
      merged.set(`${String(parameter.in)}:${String(parameter.name)}`, { parameter, pointer: `${base}/${index}` });
    });
  }
  return [...merged.values()];
}
