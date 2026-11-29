import { camelCase, kebabCase, paramsTypeName, schemaName, serviceClassName } from "../ir/naming.js";
import type { OperationDefinition, ParameterDefinition, ServiceDefinition, TypeRef } from "../ir/types.js";
import { docComment, HEADER, literal, modelsIn, propertyAccess, propertyKey, typeExpression, zodExpression } from "./code.js";

const objectParams = (operation: OperationDefinition) => [...operation.queryParams, ...operation.headerParams];
export const paramsRequired = (operation: OperationDefinition) => objectParams(operation).some((param) => param.required);

/** method(...pathParams, body?, params?, options?) */
export function signatureOf(operation: OperationDefinition): string[] {
  const args = operation.pathParams.map((param) => `${param.name}: ${typeExpression(param.type)}`);
  const hasParams = objectParams(operation).length > 0;
  if (operation.body) {
    const type = typeExpression(operation.body);
    if (operation.bodyRequired) args.push(`body: ${type}`);
    // TypeScript forbids a required argument after an optional one.
    else if (hasParams && paramsRequired(operation)) args.push(`body: ${type} | undefined`);
    else args.push(`body?: ${type}`);
  }
  if (hasParams) args.push(`params${paramsRequired(operation) ? "" : "?"}: ${paramsTypeName(operation.id)}`);
  args.push("options?: RequestOptions");
  return args;
}

const isBareModel = (type: TypeRef) => type.kind === "model" && !type.nullable;
/** Never ends in "Schema", so it cannot clash with an imported model schema. */
const localSchemaName = (operation: OperationDefinition) => `${camelCase(operation.id)}ResponseValidator`;

function renderParamsType(operation: OperationDefinition): string {
  const fields = objectParams(operation)
    .map(
      (param) =>
        `${docComment("  ", param.description)}  ${propertyKey(param.wireName)}${param.required ? "" : "?"}: ${typeExpression(param.type)};\n`,
    )
    .join("");
  return `export interface ${paramsTypeName(operation.id)} {\n${fields}}\n\n`;
}

function renderMethod(operation: OperationDefinition): string {
  const optionalParams = !paramsRequired(operation);
  const record = (params: ParameterDefinition[], value: (param: ParameterDefinition) => string) =>
    `{ ${params
      .map((param) => {
        const key = propertyKey(param.wireName);
        const expression = value(param);
        return key === expression ? key : `${key}: ${expression}`;
      })
      .join(", ")} }`;
  const fromParams = (param: ParameterDefinition) => propertyAccess("params", param.wireName, optionalParams);

  const fields = [`operationId: ${literal(operation.id)}`, `method: ${literal(operation.method)}`, `path: ${literal(operation.path)}`];
  if (operation.pathParams.length > 0) fields.push(`pathParams: ${record(operation.pathParams, (param) => param.name)}`);
  if (operation.queryParams.length > 0) fields.push(`query: ${record(operation.queryParams, fromParams)}`);
  if (operation.headerParams.length > 0) fields.push(`headers: ${record(operation.headerParams, fromParams)}`);
  if (operation.body) fields.push("body");
  const security = operation.security.map((requirement) => `[${requirement.map(literal).join(", ")}]`).join(", ");
  fields.push(`security: [${security}]`, `idempotent: ${literal(operation.idempotent)}`, `successStatus: ${operation.successStatus}`);
  const { response } = operation;
  if (response !== "void") {
    const schema = isBareModel(response) && response.kind === "model" ? schemaName(response.name) : localSchemaName(operation);
    fields.push(`responseSchema: ${schema}`);
  }

  const returnType = response === "void" ? "void" : typeExpression(response);
  return `${docComment("  ", operation.description, operation.deprecated)}  async ${operation.id}(${signatureOf(operation).join(", ")}): Promise<${returnType}> {
    return this.http.request(
      {
${fields.map((field) => `        ${field},\n`).join("")}      },
      options,
    );
  }
`;
}

export function renderService(service: ServiceDefinition): string {
  const typeModels = new Set<string>();
  const schemaModels = new Set<string>();
  const localSchemas: string[] = [];

  for (const operation of service.operations) {
    for (const param of [...operation.pathParams, ...objectParams(operation)]) modelsIn(param.type, typeModels);
    if (operation.body) modelsIn(operation.body, typeModels);
    if (operation.response === "void") continue;
    modelsIn(operation.response, typeModels);
    modelsIn(operation.response, schemaModels);
    if (!isBareModel(operation.response)) {
      const expression = zodExpression(operation.response);
      const parameter = modelsIn(operation.response).size > 0 ? "(mode)" : "()";
      localSchemas.push(`const ${localSchemaName(operation)}: SchemaFactory = schemaFactory(${parameter} => ${expression});\n`);
    }
  }

  const runtimeValues = localSchemas.length > 0 ? 'import { schemaFactory, type SchemaFactory } from "@mini/sdk-runtime";\n' : "";
  const zodImport = localSchemas.some((line) => line.includes("z.")) ? 'import { z } from "zod";\n' : "";
  const sorted = (names: Set<string>) => [...names].sort();
  const imports = [
    'import type { HttpClient, RequestOptions } from "@mini/sdk-runtime";\n',
    runtimeValues,
    zodImport,
    ...sorted(typeModels).map((name) => `import type { ${name} } from "../models/${kebabCase(name)}.js";\n`),
    ...sorted(schemaModels).map((name) => `import { ${schemaName(name)} } from "../schemas/${kebabCase(name)}.js";\n`),
  ].join("");

  const paramsTypes = service.operations
    .filter((operation) => objectParams(operation).length > 0)
    .map(renderParamsType)
    .join("");
  const locals = localSchemas.length > 0 ? `${localSchemas.join("")}\n` : "";

  return `${HEADER}${imports}
${paramsTypes}${locals}export class ${serviceClassName(service.name)} {
  constructor(private readonly http: HttpClient) {}

${service.operations.map(renderMethod).join("\n")}}
`;
}
