import type { Diagnostics } from "../diagnostics.js";
import { arr, obj, operationsOf, parametersOf, pointer, resolvePointer, type JsonObject, type OperationEntry } from "../load/document.js";
import {
  camelCase,
  clientClassName,
  deriveMethodName,
  escapeReserved,
  isReserved,
  kebabCase,
  paramsTypeName,
  pascalCase,
  RUNTIME_ERROR_EXPORTS,
  RUNTIME_INTERNAL_IMPORTS,
  RUNTIME_TYPE_EXPORTS,
  schemaName,
  serviceClassName,
} from "./naming.js";
import type {
  ApiDefinition,
  Constraints,
  ModelDefinition,
  OperationDefinition,
  ParameterDefinition,
  SecuritySchemeDefinition,
  ServiceDefinition,
  TypeRef,
} from "./types.js";

/** Tracks the identifiers taken in one scope. */
class Scope {
  private readonly taken = new Map<string, string>();

  constructor(
    private readonly description: string,
    private readonly diagnostics: Diagnostics,
  ) {}

  claim(identifier: string, source: string, at?: string): void {
    if (identifier === "") {
      this.diagnostics.error("compatibility", "INVALID_NAME", `${source} has no letters or digits to build a name from. Rename it.`, at);
      return;
    }
    const other = this.taken.get(identifier);
    if (other === undefined) {
      this.taken.set(identifier, source);
      return;
    }
    this.diagnostics.error(
      "compatibility",
      "NAME_COLLISION",
      `${source} and ${other} both become "${identifier}" in the ${this.description} scope. Rename one of them.`,
      at,
    );
  }
}

const SCHEMA_PREFIX = "#/components/schemas/";

/** Builds the IR from a document that has passed validation. */
export function buildIr(document: JsonObject, diagnostics: Diagnostics): ApiDefinition {
  const schemas = obj(obj(document.components).schemas);
  /** Only object schemas with named fields become models; every other component is inlined where used. */
  const isModel = (schema: JsonObject) => schema.type === "object" && schema.additionalProperties === undefined;

  const typeRef = (value: unknown): TypeRef => {
    const schema = obj(value);
    if (typeof schema.$ref === "string") {
      const componentName = schema.$ref.slice(SCHEMA_PREFIX.length).replaceAll("~1", "/").replaceAll("~0", "~");
      const target = obj(resolvePointer(document, schema.$ref));
      return isModel(target)
        ? { kind: "model", name: escapeReserved(pascalCase(componentName)), nullable: target.nullable === true }
        : typeRef(target);
    }
    const nullable = schema.nullable === true;
    if (schema.enum !== undefined) {
      const values = arr(schema.enum).filter((item): item is string => typeof item === "string");
      return { kind: "enum", values: [...new Set(values)], nullable };
    }
    if (schema.type === "array") return { kind: "array", items: typeRef(schema.items), nullable };
    if (schema.type === "object") return { kind: "record", values: typeRef(schema.additionalProperties), nullable };

    const constraints: Constraints = {};
    for (const key of ["minimum", "maximum", "minLength", "maxLength"] as const) {
      if (typeof schema[key] === "number") constraints[key] = schema[key];
    }
    const result: TypeRef = {
      kind: "primitive",
      type: schema.type as "string" | "number" | "integer" | "boolean",
      nullable,
      constraints,
    };
    if (typeof schema.format === "string") result.format = schema.format;
    return result;
  };

  const info = obj(document.info);
  const title = String(info.title);

  // Everything exported from the SDK's index shares one namespace per kind (types, values).
  const typeScope = new Scope("exported type", diagnostics);
  const valueScope = new Scope("exported value", diagnostics);
  const modelFiles = new Scope("model file name", diagnostics);
  const serviceFiles = new Scope("service file name", diagnostics);
  for (const name of [...RUNTIME_ERROR_EXPORTS, ...RUNTIME_TYPE_EXPORTS, ...RUNTIME_INTERNAL_IMPORTS]) {
    typeScope.claim(name, `the runtime export "${name}"`);
  }
  typeScope.claim(clientClassName(title), "the client class");
  typeScope.claim(`${clientClassName(title)}Config`, "the client config type");

  // --- models ---
  const models: ModelDefinition[] = [];
  for (const [componentName, item] of Object.entries(schemas)) {
    const schema = obj(item);
    if (!isModel(schema)) continue;
    const at = pointer("components", "schemas", componentName);
    const name = escapeReserved(pascalCase(componentName));
    if (name !== pascalCase(componentName)) {
      diagnostics.warn("compatibility", "RESERVED_WORD_RENAMED", `Schema "${componentName}" is generated as "${name}".`, at);
    }
    const source = `schema "${componentName}"`;
    typeScope.claim(name, source, at);
    if (name) {
      valueScope.claim(schemaName(name), source, at);
      modelFiles.claim(kebabCase(name), source, at);
    }
    const required = new Set(arr(schema.required));
    const model: ModelDefinition = {
      name,
      properties: Object.entries(obj(schema.properties)).map(([wireName, property]) => {
        const definition = {
          name: wireName,
          wireName,
          type: typeRef(property),
          required: required.has(wireName),
        };
        const description = obj(property).description;
        return typeof description === "string" ? { ...definition, description } : definition;
      }),
    };
    if (typeof schema.description === "string") model.description = schema.description;
    models.push(model);
  }
  // --- operations ---
  const services = new Map<string, { service: ServiceDefinition; tag: string; methods: Scope }>();
  const clientMembers = new Scope("client property", diagnostics);

  const buildOperation = (entry: OperationEntry): OperationDefinition => {
    const { operation, method, path } = entry;
    const declaredId = operation.operationId;
    let baseName: string;
    if (typeof declaredId === "string") {
      baseName = camelCase(declaredId);
    } else {
      baseName = deriveMethodName(method, path);
      diagnostics.warn(
        "compatibility",
        "MISSING_OPERATION_ID",
        `${method.toUpperCase()} ${path} has no operationId; the method is named "${baseName}". Add an operationId to keep the name stable.`,
        entry.pointer,
      );
    }
    // "constructor" and "http" are already members of every generated service class.
    const id = baseName === "constructor" || baseName === "http" || isReserved(baseName) ? `${baseName}_` : baseName;
    if (id !== baseName) {
      diagnostics.warn("compatibility", "RESERVED_WORD_RENAMED", `Method "${baseName}" is generated as "${id}".`, entry.pointer);
    }

    const signature = new Scope(`signature of ${id}`, diagnostics);
    const paramKeys = new Scope(`params object of ${id}`, diagnostics);
    for (const name of ["body", "params", "options"]) signature.claim(name, `the "${name}" argument`);

    const pathParams: ParameterDefinition[] = [];
    const queryParams: ParameterDefinition[] = [];
    const headerParams: ParameterDefinition[] = [];
    let hasIdempotencyKey = false;

    for (const { parameter, pointer: at } of parametersOf(document, entry)) {
      const wireName = String(parameter.name);
      const lower = wireName.toLowerCase();
      if (parameter.in === "header") {
        if (lower === "idempotency-key") {
          hasIdempotencyKey = true;
          continue;
        }
        if (lower === "accept" || lower === "content-type" || lower === "authorization") {
          diagnostics.warn("compatibility", "IGNORED_HEADER_PARAMETER", `The "${wireName}" header is set by the SDK; the parameter is ignored.`, at);
          continue;
        }
      }
      const definition: ParameterDefinition = {
        name: wireName,
        wireName,
        type: typeRef(parameter.schema),
        required: parameter.required === true,
      };
      if (typeof parameter.description === "string") definition.description = parameter.description;

      if (parameter.in === "path") {
        definition.name = escapeReserved(camelCase(wireName));
        signature.claim(definition.name, `path parameter "${wireName}"`, at);
        pathParams.push(definition);
      } else {
        paramKeys.claim(wireName, `${String(parameter.in)} parameter "${wireName}"`, at);
        (parameter.in === "query" ? queryParams : headerParams).push(definition);
      }
    }
    pathParams.sort((a, b) => path.indexOf(`{${a.wireName}}`) - path.indexOf(`{${b.wireName}}`));

    if (queryParams.length + headerParams.length > 0) {
      typeScope.claim(paramsTypeName(id), `the params type of ${id}`, entry.pointer);
    }

    const responses = obj(operation.responses);
    const successStatus = Object.keys(responses).find((status) => /^2\d\d$/.test(status))!;
    const responseSchema = obj(obj(obj(responses[successStatus]).content)["application/json"]).schema;

    const requestBody = operation.requestBody === undefined ? undefined : obj(operation.requestBody);
    const security = arr(operation.security ?? document.security).map((requirement) => Object.keys(obj(requirement)));

    const result: OperationDefinition = {
      id,
      method: method.toUpperCase() as OperationDefinition["method"],
      path,
      pathParams,
      queryParams,
      headerParams,
      bodyRequired: requestBody !== undefined && requestBody.required !== false,
      response: responseSchema === undefined ? "void" : typeRef(responseSchema),
      successStatus: Number(successStatus),
      security,
      // A declared Idempotency-Key wins over the method, so that the key is actually sent.
      idempotent: hasIdempotencyKey ? "with-key" : ["get", "put", "delete"].includes(method) ? "always" : "never",
      deprecated: operation.deprecated === true,
    };
    if (requestBody) result.body = typeRef(obj(obj(requestBody.content)["application/json"]).schema);
    if (typeof operation.description === "string") result.description = operation.description;
    return result;
  };

  for (const entry of operationsOf(document)) {
    const tags = arr(entry.operation.tags);
    const tag = typeof tags[0] === "string" ? tags[0] : "Default";
    const name = pascalCase(tag);
    let group = services.get(name);
    if (!group) {
      const property = camelCase(tag);
      clientMembers.claim(property === "constructor" ? "constructor_" : escapeReserved(property), `tag "${tag}"`, entry.pointer);
      if (name) {
        typeScope.claim(serviceClassName(name), `the service for tag "${tag}"`, entry.pointer);
        serviceFiles.claim(kebabCase(name), `tag "${tag}"`, entry.pointer);
      }
      group = { service: { name, operations: [] }, tag, methods: new Scope(`${name} service method`, diagnostics) };
      services.set(name, group);
    } else if (group.tag !== tag) {
      diagnostics.error(
        "compatibility",
        "NAME_COLLISION",
        `Tags "${tag}" and "${group.tag}" both become the service "${name}". Use one spelling.`,
        entry.pointer,
      );
    }
    const operation = buildOperation(entry);
    group.methods.claim(operation.id, `${operation.method} ${operation.path}`, entry.pointer);
    group.service.operations.push(operation);
  }

  const securitySchemes = Object.entries(obj(obj(document.components).securitySchemes)).map(
    ([name, item]): SecuritySchemeDefinition => {
      const scheme = obj(item);
      if (scheme.type === "apiKey") {
        return { name, type: "apiKey", in: scheme.in as "header" | "query", parameterName: String(scheme.name) };
      }
      if (scheme.type === "http") return { name, type: "bearer" };
      const flow = obj(obj(scheme.flows).clientCredentials);
      return { name, type: "oauth2ClientCredentials", tokenUrl: String(flow.tokenUrl), scopes: Object.keys(obj(flow.scopes)) };
    },
  );

  return {
    name: title,
    version: String(info.version),
    defaultBaseUrl: String(obj(arr(document.servers)[0]).url ?? ""),
    services: [...services.values()].map((group) => group.service),
    models,
    securitySchemes,
  };
}
