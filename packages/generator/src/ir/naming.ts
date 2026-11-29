const RESERVED = new Set(
  [
    // ECMAScript and TypeScript keywords
    "arguments any async await bigint boolean break case catch class const continue debugger default delete do else enum",
    "eval export extends false finally for function if implements import in instanceof interface let never new null",
    "number object package private protected public return static string super switch symbol this throw true try typeof",
    "undefined unknown var void while with yield",
    // Globals that generated code refers to
    "Array Promise Record",
  ].flatMap((line) => line.split(" ")),
);

function words(text: string): string[] {
  return text.split(/[^A-Za-z0-9]+/).filter(Boolean);
}

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const noLeadingDigit = (name: string) => (/^[0-9]/.test(name) ? `_${name}` : name);

export function pascalCase(text: string): string {
  return noLeadingDigit(words(text).map(capitalize).join(""));
}

export function camelCase(text: string): string {
  const [first = "", ...rest] = words(text);
  // Lowercase a leading acronym as a unit: "URLList" → "urlList", "ID" → "id".
  const head = first
    .replace(/^[A-Z]+(?=[A-Z][a-z]|[0-9]|$)/, (acronym) => acronym.toLowerCase())
    .replace(/^[A-Z]/, (letter) => letter.toLowerCase());
  return noLeadingDigit(head + rest.map(capitalize).join(""));
}

export function kebabCase(text: string): string {
  return words(text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2"))
    .join("-")
    .toLowerCase();
}

export const isReserved = (name: string) => RESERVED.has(name);
export const escapeReserved = (name: string) => (isReserved(name) ? `${name}_` : name);
export const isIdentifier = (name: string) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);

/** GET /v1/payments/{id} → getV1PaymentsById */
export function deriveMethodName(method: string, path: string): string {
  const segments = path.split("/").filter(Boolean);
  const fixed = segments.filter((segment) => !segment.includes("{"));
  const params = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => pascalCase(match[1]!));
  const suffix = params.length > 0 ? ` by ${params.join(" and ")}` : "";
  return camelCase(`${method} ${fixed.join(" ")}${suffix}`);
}

export const serviceClassName = (service: string) => `${service}Service`;
export const paramsTypeName = (methodName: string) => `${pascalCase(methodName)}Params`;
export const schemaName = (model: string) => `${camelCase(model)}Schema`;

/** "Payment API" → "PaymentClient" */
export function clientClassName(title: string): string {
  return `${pascalCase(title.replace(/\bapi\b/gi, " ")) || "Api"}Client`;
}

/** Runtime exports that the generated SDK re-exports from its index. */
export const RUNTIME_ERROR_EXPORTS = [
  "SDKError",
  "ConfigurationError",
  "NetworkError",
  "TimeoutError",
  "ResponseValidationError",
  "ApiError",
  "AuthenticationError",
  "AuthorizationError",
  "NotFoundError",
  "ConflictError",
  "RateLimitError",
  "ServerError",
];
export const RUNTIME_TYPE_EXPORTS = [
  "ApiErrorBody",
  "ApiKeyCredentials",
  "BearerCredentials",
  "ErrorContext",
  "OAuth2Credentials",
  "RequestOptions",
  "ResponseValidationKind",
  "RetryOptions",
  "SdkEvent",
  "ValidationIssue",
  "ValidationMode",
];
/** Runtime names that generated files import without re-exporting. */
export const RUNTIME_INTERNAL_IMPORTS = ["HttpClient", "ClientConfig", "SchemaFactory"];
