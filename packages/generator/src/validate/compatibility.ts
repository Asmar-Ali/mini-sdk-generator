// The explicit allow-list from plan §4 (D1): anything not listed here is rejected.
import type { Diagnostics } from "../diagnostics.js";
import {
  arr,
  deref,
  HTTP_METHODS,
  isObject,
  obj,
  operationsOf,
  parametersOf,
  pointer,
  type JsonObject,
} from "../load/document.js";

const IGNORED_WITH_WARNING = new Set(["example", "examples", "externalDocs"]);
/** Pure annotations with no effect on generated code. */
const ANNOTATIONS = new Set(["title", "summary"]);
const COMPOSITION = new Set(["oneOf", "anyOf", "allOf", "not", "discriminator"]);
const UNSUPPORTED_METHODS = ["head", "options", "trace"];

const SCHEMA_KEYS: Record<string, string[]> = {
  string: ["enum", "minLength", "maxLength"],
  integer: ["minimum", "maximum"],
  number: ["minimum", "maximum"],
  boolean: [],
  array: ["items"],
  object: ["properties", "required", "additionalProperties"],
};
/** "format" is listed here so that it gets its own diagnostic below. */
const COMMON_SCHEMA_KEYS = ["type", "description", "nullable", "deprecated", "format"];

export function checkCompatibility(document: JsonObject, diagnostics: Diagnostics): void {
  const error = (code: string, message: string, at: string) => diagnostics.error("compatibility", code, message, at);
  const warn = (code: string, message: string, at: string) => diagnostics.warn("compatibility", code, message, at);

  /** Rejects every key outside the allow-list; x- extensions pass, annotations and ignorable keys are dropped. */
  const allowKeys = (node: JsonObject, allowed: string[], at: string) => {
    for (const key of Object.keys(node)) {
      if (allowed.includes(key) || key.startsWith("x-") || ANNOTATIONS.has(key)) continue;
      const where = `${at}${pointer(key)}`;
      if (IGNORED_WITH_WARNING.has(key)) warn("IGNORED_KEYWORD", `"${key}" is ignored.`, where);
      else if (COMPOSITION.has(key)) error("UNSUPPORTED_COMPOSITION", `"${key}" is not supported. Use a single concrete schema.`, where);
      else error("UNSUPPORTED_KEYWORD", `"${key}" is not supported here. Remove it.`, where);
    }
  };

  const checkSchema = (value: unknown, at: string, isComponent = false) => {
    if (!isObject(value)) return error("UNSUPPORTED_SCHEMA", "A schema must be an object.", at);
    if (value.$ref !== undefined) {
      if (!String(value.$ref).startsWith("#/components/schemas/")) {
        error("UNSUPPORTED_REF", "A schema may only reference #/components/schemas/<Name>.", `${at}/$ref`);
      }
      if (Object.keys(value).length > 1) {
        warn("IGNORED_REF_SIBLING", "OpenAPI 3.0 ignores keywords next to $ref (including nullable).", at);
      }
      return;
    }
    const composition = Object.keys(value).filter((key) => COMPOSITION.has(key));
    for (const key of composition) {
      error("UNSUPPORTED_COMPOSITION", `"${key}" is not supported. Use a single concrete schema.`, `${at}/${key}`);
    }
    if (composition.length > 0) return;

    const type = value.type;
    if (typeof type !== "string" || !Object.hasOwn(SCHEMA_KEYS, type)) {
      return error("UNSUPPORTED_SCHEMA_TYPE", `Set "type" to one of ${Object.keys(SCHEMA_KEYS).join(", ")}.`, at);
    }
    const format = value.format;
    if (format !== undefined && !(type === "string" && value.enum === undefined && (format === "uuid" || format === "date-time"))) {
      error(
        "UNSUPPORTED_FORMAT",
        `format "${String(format)}" is not supported here. Remove it; only strings may use uuid or date-time.`,
        `${at}/format`,
      );
    }
    if (value.enum !== undefined) {
      const values = arr(value.enum).filter((item) => !(item === null && value.nullable === true));
      if (type !== "string" || values.length === 0 || values.some((item) => typeof item !== "string")) {
        return error("NON_STRING_ENUM", "Only non-empty string enums are supported.", `${at}/enum`);
      }
      return allowKeys(value, [...COMMON_SCHEMA_KEYS, "enum"], at);
    }
    allowKeys(value, [...COMMON_SCHEMA_KEYS, ...SCHEMA_KEYS[type]!], at);

    if (type === "array") checkSchema(value.items, `${at}/items`);
    if (type !== "object") return;

    const { properties, additionalProperties } = value;
    if (additionalProperties !== undefined) {
      if (!isObject(additionalProperties) || properties !== undefined) {
        return error(
          "UNSUPPORTED_ADDITIONAL_PROPERTIES",
          "additionalProperties must be a schema, on an object with no properties. Unknown fields are controlled by the SDK validation mode.",
          `${at}/additionalProperties`,
        );
      }
      return checkSchema(additionalProperties, `${at}/additionalProperties`);
    }
    if (!isComponent) {
      return error("INLINE_OBJECT_SCHEMA", "Inline object schemas are not supported. Move this to components.schemas and $ref it.", at);
    }
    for (const [name, property] of Object.entries(obj(properties))) {
      const where = `${at}${pointer("properties", name)}`;
      // Zod reads input[name], which finds Object.prototype members on objects that lack the field.
      if (name === "__proto__" || (name in Object.prototype && !arr(value.required).includes(name))) {
        error("UNSUPPORTED_PROPERTY_NAME", `"${name}" clashes with a built-in object member. Rename the property (any name but __proto__ also works if required).`, where);
      }
      checkSchema(property, where);
    }
    for (const name of arr(value.required)) {
      if (!Object.hasOwn(obj(properties), String(name))) {
        error("REQUIRED_PROPERTY_UNDEFINED", `"${String(name)}" is required but not defined in properties.`, `${at}/required`);
      }
    }
  };

  const checkParameter = (parameter: JsonObject, at: string) => {
    const location = parameter.in;
    if (location === "cookie") return error("UNSUPPORTED_COOKIE_PARAMETER", "Cookie parameters are not supported.", at);
    allowKeys(parameter, ["name", "in", "required", "schema", "description", "deprecated", "style", "explode"], at);
    const expectedStyle = location === "query" ? "form" : "simple";
    const expectedExplode = location === "query";
    if (
      (parameter.style !== undefined && parameter.style !== expectedStyle) ||
      (parameter.explode !== undefined && parameter.explode !== expectedExplode)
    ) {
      error("UNSUPPORTED_PARAMETER_STYLE", `A ${String(location)} parameter must use style: ${expectedStyle}, explode: ${expectedExplode}.`, at);
    }
    if (parameter.schema === undefined) return error("UNSUPPORTED_PARAMETER", 'A parameter needs a "schema".', at);
    checkSchema(parameter.schema, `${at}/schema`);

    const schema = deref(document, parameter.schema);
    const isPrimitive = (node: JsonObject) => ["string", "integer", "number", "boolean"].includes(String(node.type));
    const supported =
      isPrimitive(schema) || (location === "query" && schema.type === "array" && isPrimitive(deref(document, schema.items)));
    if (!supported && typeof schema.type === "string") {
      error(
        "UNSUPPORTED_PARAMETER_SCHEMA",
        `${String(location)} parameters must be primitives${location === "query" ? " or arrays of primitives" : ""}.`,
        `${at}/schema`,
      );
    }
  };

  /** A request or response body: application/json holding a $ref or an array of $ref (D2). */
  const checkContent = (content: unknown, at: string) => {
    const types = Object.keys(obj(content));
    if (types.length !== 1 || types[0] !== "application/json") {
      return error("UNSUPPORTED_CONTENT_TYPE", `Only application/json is supported, found: ${types.join(", ") || "nothing"}.`, at);
    }
    const mediaAt = `${at}${pointer("application/json")}`;
    const media = obj(obj(content)["application/json"]);
    allowKeys(media, ["schema"], mediaAt);
    const schema = obj(media.schema);
    const isNamed = schema.$ref !== undefined || (schema.type === "array" && obj(schema.items).$ref !== undefined);
    if (!isNamed) {
      return error("INLINE_SCHEMA", "A body must be a $ref to a component schema, or an array of one.", `${mediaAt}/schema`);
    }
    checkSchema(media.schema, `${mediaAt}/schema`);
  };

  // --- document ---
  allowKeys(document, ["openapi", "info", "servers", "paths", "components", "security", "tags"], "");

  arr(document.servers).forEach((item, index) => {
    const server = obj(item);
    const at = `/servers/${index}`;
    if (server.variables !== undefined || /\{[^}]*\}/.test(String(server.url))) {
      warn("IGNORED_SERVER_VARIABLES", "Server variables are ignored. Pass baseUrl to the client.", at);
    }
    allowKeys(server, ["url", "description", "variables"], at);
  });

  const components = obj(document.components);
  allowKeys(components, ["schemas", "parameters", "securitySchemes"], "/components");
  for (const [name, schema] of Object.entries(obj(components.schemas))) {
    checkSchema(schema, pointer("components", "schemas", name), true);
  }
  for (const [name, parameter] of Object.entries(obj(components.parameters))) {
    checkParameter(deref(document, parameter), pointer("components", "parameters", name));
  }

  for (const [name, item] of Object.entries(obj(components.securitySchemes))) {
    const scheme = obj(item);
    const flows = Object.keys(obj(scheme.flows));
    const supported =
      (scheme.type === "apiKey" && (scheme.in === "header" || scheme.in === "query")) ||
      (scheme.type === "http" && String(scheme.scheme).toLowerCase() === "bearer") ||
      (scheme.type === "oauth2" && flows.length === 1 && flows[0] === "clientCredentials");
    if (name === "__proto__") error("UNSUPPORTED_PROPERTY_NAME", 'A security scheme cannot be named "__proto__".', "/components/securitySchemes/__proto__");
    if (!supported) {
      error(
        "UNSUPPORTED_SECURITY_SCHEME",
        "Use apiKey (header or query), http bearer, or oauth2 with only the clientCredentials flow.",
        pointer("components", "securitySchemes", name),
      );
    }
  }

  for (const [path, item] of Object.entries(obj(document.paths))) {
    if (path.startsWith("x-")) continue;
    const pathItem = obj(item);
    const at = pointer("paths", path);
    for (const method of UNSUPPORTED_METHODS) {
      if (pathItem[method] !== undefined) error("UNSUPPORTED_METHOD", `${method.toUpperCase()} operations are not supported.`, `${at}/${method}`);
    }
    allowKeys(pathItem, [...HTTP_METHODS, ...UNSUPPORTED_METHODS, "parameters", "description"], at);
  }

  for (const entry of operationsOf(document)) {
    const { operation } = entry;
    allowKeys(operation, ["tags", "operationId", "deprecated", "description", "parameters", "requestBody", "responses", "security"], entry.pointer);

    for (const { parameter, pointer: at } of parametersOf(document, entry)) checkParameter(parameter, at);

    if (operation.requestBody !== undefined) {
      const body = obj(operation.requestBody);
      allowKeys(body, ["description", "required", "content"], `${entry.pointer}/requestBody`);
      checkContent(body.content, `${entry.pointer}/requestBody/content`);
    }

    const responses = obj(operation.responses);
    const success = Object.keys(responses).filter((status) => /^2(\d\d|XX)$/i.test(status));
    if (success.length === 0) {
      error("MISSING_SUCCESS_RESPONSE", "Declare exactly one 2xx response.", `${entry.pointer}/responses`);
    } else if (success.length > 1) {
      error("MULTIPLE_SUCCESS_RESPONSES", `Declare exactly one 2xx response, found ${success.join(", ")}.`, `${entry.pointer}/responses`);
    }
    for (const [status, item] of Object.entries(responses)) {
      if (status.startsWith("x-")) continue;
      const response = obj(item);
      const at = `${entry.pointer}${pointer("responses", status)}`;
      allowKeys(response, ["description", "content", "headers"], at);
      if (!success.includes(status)) continue; // non-2xx responses are documentation only
      if (!/^\d+$/.test(status)) error("UNSUPPORTED_STATUS_RANGE", "Use a specific 2xx status code, not 2XX.", at);
      if (response.content === undefined || Object.keys(obj(response.content)).length === 0) continue;
      if (status === "204") error("UNSUPPORTED_RESPONSE", "A 204 response cannot have content.", `${at}/content`);
      else checkContent(response.content, `${at}/content`);
    }
  }
}
