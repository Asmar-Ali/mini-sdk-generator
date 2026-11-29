import type { Diagnostics } from "../diagnostics.js";
import { arr, isObject, obj, pointer, type JsonObject } from "../load/document.js";

const SCHEMA_PREFIX = "#/components/schemas/";

/** Names of the component schemas a schema refers to, at any depth. */
function referencedSchemas(schema: unknown, found: Set<string> = new Set()): Set<string> {
  if (!isObject(schema)) return found;
  if (typeof schema.$ref === "string" && schema.$ref.startsWith(SCHEMA_PREFIX)) {
    found.add(schema.$ref.slice(SCHEMA_PREFIX.length).replaceAll("~1", "/").replaceAll("~0", "~"));
  }
  // Follow only the keywords that hold schemas, so property names are never mistaken for keywords.
  const children = [schema.items, schema.additionalProperties, schema.not, ...Object.values(obj(schema.properties))];
  for (const key of ["allOf", "anyOf", "oneOf"]) children.push(...arr(schema[key]));
  for (const child of children) referencedSchemas(child, found);
  return found;
}

export function checkCircular(document: JsonObject, diagnostics: Diagnostics): void {
  const schemas = obj(obj(document.components).schemas);
  const done = new Set<string>();
  const stack: string[] = [];

  const visit = (name: string) => {
    const index = stack.indexOf(name);
    if (index !== -1) {
      diagnostics.error(
        "compatibility",
        "CIRCULAR_REFERENCE",
        `Circular schema reference ${[...stack.slice(index), name].join(" → ")}. Break the cycle, for example by referring to an ID instead.`,
        pointer("components", "schemas", name),
      );
      return;
    }
    if (done.has(name) || !Object.hasOwn(schemas, name)) return;
    stack.push(name);
    for (const next of referencedSchemas(schemas[name])) visit(next);
    stack.pop();
    done.add(name);
  };

  for (const name of Object.keys(schemas)) visit(name);
}
