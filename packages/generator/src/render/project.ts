import {
  camelCase,
  clientClassName,
  escapeReserved,
  kebabCase,
  paramsTypeName,
  RUNTIME_ERROR_EXPORTS,
  RUNTIME_TYPE_EXPORTS,
  schemaName,
  serviceClassName,
} from "../ir/naming.js";
import type { ApiDefinition, OperationDefinition, SecuritySchemeDefinition, ServiceDefinition } from "../ir/types.js";
import { HEADER, literal, propertyKey } from "./code.js";
import { paramsRequired } from "./services.js";

export function clientProperty(service: ServiceDefinition): string {
  const property = camelCase(service.name);
  return property === "constructor" ? "constructor_" : escapeReserved(property);
}

const CREDENTIAL_TYPES: Record<SecuritySchemeDefinition["type"], string> = {
  apiKey: "ApiKeyCredentials",
  bearer: "BearerCredentials",
  oauth2ClientCredentials: "OAuth2Credentials",
};

/** The scheme as the runtime needs it. */
function runtimeScheme(scheme: SecuritySchemeDefinition): string {
  const fields = [`type: ${literal(scheme.type)}`];
  if (scheme.type === "apiKey") fields.push(`in: ${literal(scheme.in)}`, `name: ${literal(scheme.parameterName)}`);
  if (scheme.type === "oauth2ClientCredentials") fields.push(`tokenUrl: ${literal(scheme.tokenUrl)}`);
  return `{ ${fields.join(", ")} }`;
}

export function renderClient(api: ApiDefinition): string {
  const className = clientClassName(api.name);
  const schemes = api.securitySchemes;
  const credentialTypes = [...new Set(schemes.map((scheme) => CREDENTIAL_TYPES[scheme.type]))].sort();
  const runtimeTypes = ["type ClientConfig", ...credentialTypes.map((name) => `type ${name}`)];
  const imports = api.services
    .map((service) => `import { ${serviceClassName(service.name)} } from "./services/${kebabCase(service.name)}.js";\n`)
    .join("");

  // With no schemes in the spec there is nothing to configure, so `auth` is removed from the type.
  const auth =
    schemes.length === 0
      ? ""
      : ` & {
  /** Configure the schemes you have credentials for. */
  auth?: {
${schemes.map((scheme) => `    ${propertyKey(scheme.name)}?: ${CREDENTIAL_TYPES[scheme.type]};\n`).join("")}  };
}`;
  const defaults = [`baseUrl: ${literal(api.defaultBaseUrl)}`];
  if (schemes.length > 0) {
    const entries = schemes.map((scheme) => `        ${propertyKey(scheme.name)}: ${runtimeScheme(scheme)},\n`).join("");
    defaults.push(`securitySchemes: {\n${entries}      }`);
  }

  const fields = api.services.map((service) => `  readonly ${clientProperty(service)}: ${serviceClassName(service.name)};\n`).join("");
  const wiring = api.services.map((service) => `    this.${clientProperty(service)} = new ${serviceClassName(service.name)}(http);\n`).join("");
  return `${HEADER}import { HttpClient, ${runtimeTypes.join(", ")} } from "@mini/sdk-runtime";
${imports}
export type ${className}Config = Omit<ClientConfig, "auth">${auth};

export class ${className} {
${fields}
  constructor(config: ${className}Config = {}) {
    const http = new HttpClient(config, {
${defaults.map((entry) => `      ${entry},\n`).join("")}    });
${wiring}  }
}
`;
}

export function renderIndex(api: ApiDefinition): string {
  const className = clientClassName(api.name);
  const lines = [`export { ${className}, type ${className}Config } from "./client.js";`];
  for (const service of api.services) {
    const params = service.operations
      .filter((operation) => operation.queryParams.length + operation.headerParams.length > 0)
      .map((operation) => `type ${paramsTypeName(operation.id)}`);
    lines.push(`export { ${[serviceClassName(service.name), ...params].join(", ")} } from "./services/${kebabCase(service.name)}.js";`);
  }
  for (const model of api.models) {
    lines.push(`export type { ${model.name} } from "./models/${kebabCase(model.name)}.js";`);
    lines.push(`export { ${schemaName(model.name)} } from "./schemas/${kebabCase(model.name)}.js";`);
  }
  lines.push(`export {\n${RUNTIME_ERROR_EXPORTS.map((name) => `  ${name},\n`).join("")}} from "@mini/sdk-runtime";`);
  lines.push(`export type {\n${RUNTIME_TYPE_EXPORTS.map((name) => `  ${name},\n`).join("")}} from "@mini/sdk-runtime";`);
  return `${HEADER}${lines.join("\n")}\n`;
}

export function renderPackageJson(api: ApiDefinition, packageName: string): string {
  const version = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(api.version) ? api.version : "0.0.0";
  const manifest = {
    name: packageName,
    version,
    type: "module",
    engines: { node: ">=22" },
    exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
    files: ["dist"],
    scripts: { build: "tsc -p tsconfig.json" },
    dependencies: { "@mini/sdk-runtime": "workspace:*", zod: "^4.6.7" },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function renderTsconfig(): string {
  const config = {
    compilerOptions: {
      target: "ES2023",
      // DOM supplies the fetch and AbortSignal types without depending on @types/node.
      lib: ["ES2023", "DOM"],
      types: [],
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      verbatimModuleSyntax: true,
      declaration: true,
      skipLibCheck: true,
      rootDir: "src",
      outDir: "dist",
    },
    include: ["src"],
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

function exampleCall(service: ServiceDefinition, operation: OperationDefinition): string {
  const args = operation.pathParams.map((param) => (param.type.kind === "primitive" && param.type.type !== "string" ? "1" : literal(`<${param.wireName}>`)));
  const declarations: string[] = [];
  if (operation.body) {
    declarations.push("declare const body: Parameters<typeof client." + `${clientProperty(service)}.${operation.id}>[${args.length}];`);
    args.push("body");
  }
  if (paramsRequired(operation)) {
    declarations.push("declare const params: Parameters<typeof client." + `${clientProperty(service)}.${operation.id}>[${args.length}];`);
    args.push("params");
  }
  const call = `client.${clientProperty(service)}.${operation.id}(${args.join(", ")})`;
  const statement = operation.response === "void" ? `await ${call};` : `const result = await ${call};`;
  return [...declarations, statement].join("\n");
}

/** Placeholder values only: the snippet must type-check without Node's types. */
function exampleCredentials(scheme: SecuritySchemeDefinition): string {
  if (scheme.type === "apiKey") return `{ apiKey: "<api key>" }`;
  if (scheme.type === "bearer") return `{ token: "<token>" }`;
  const scopes = scheme.scopes.length > 0 ? `, scopes: [${scheme.scopes.map(literal).join(", ")}]` : "";
  return `{ clientId: "<client id>", clientSecret: "<client secret>"${scopes} }`;
}

export function renderReadme(api: ApiDefinition, packageName: string): string {
  const className = clientClassName(api.name);
  const baseUrl = api.defaultBaseUrl || "https://api.example.com";
  const examples = api.services
    .map((service) => {
      const operation = service.operations[0]!;
      return `### ${service.name}\n\n\`\`\`ts\n${exampleCall(service, operation)}\n\`\`\`\n`;
    })
    .join("\n");
  const credentials = api.securitySchemes
    .map((scheme) => `    ${propertyKey(scheme.name)}: ${exampleCredentials(scheme)},\n`)
    .join("");
  const auth = credentials ? `  auth: {\n${credentials}  },\n` : "";
  const authNotes = credentials
    ? "Configure only the schemes you have credentials for. Each call uses the first security requirement in the spec that your credentials satisfy. OAuth tokens are fetched, cached and refreshed for you.\n\n"
    : "";
  return `# ${packageName}

TypeScript SDK for ${api.name.replaceAll(/[\r\n]+/g, " ")} ${api.version.replaceAll(/[\r\n]+/g, " ")}. Generated by mini-sdk-gen; do not edit.

ESM only, Node 22 or later.

## Install

\`\`\`sh
npm install ${packageName}
\`\`\`

## Construct a client

\`\`\`ts
import { ${className} } from ${literal(packageName)};

const client = new ${className}({
  baseUrl: ${literal(baseUrl)},
${auth}  timeoutMs: 10_000, // per attempt
  totalTimeoutMs: 30_000, // whole call, including retries
  retry: { maxRetries: 2, initialDelayMs: 500, maxDelayMs: 5_000 },
  validation: "compatible", // "strict" | "compatible" | "off"
  onEvent: (event) => console.log(event),
});
\`\`\`

${authNotes}## Retries and idempotency

Network errors, attempt timeouts, 429, 502, 503 and 504 are retried for GET, PUT and DELETE, and for operations that declare an \`Idempotency-Key\` header. Other operations are never retried. The SDK generates the key if you do not pass \`idempotencyKey\`; a failed call reports it as \`error.context.idempotencyKey\`.

## Errors

Every error extends \`SDKError\` and, except \`ConfigurationError\`, carries \`context\` (operation, attempt, status, request ID, whether a retry is safe). Cancelling with your own \`signal\` rethrows its abort reason.

## Examples

${examples}`;
}
