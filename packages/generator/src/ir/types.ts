export interface ApiDefinition {
  /** info.title */
  name: string;
  /** info.version */
  version: string;
  /** servers[0].url, or "" when the spec declares none */
  defaultBaseUrl: string;
  services: ServiceDefinition[];
  models: ModelDefinition[];
  securitySchemes: SecuritySchemeDefinition[];
}

export interface ServiceDefinition {
  /** "Payments" → class PaymentsService, client.payments */
  name: string;
  operations: OperationDefinition[];
}

export interface OperationDefinition {
  /** Method name */
  id: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  /** In the order they appear in the path */
  pathParams: ParameterDefinition[];
  queryParams: ParameterDefinition[];
  /** Idempotency-Key is excluded; see idempotent */
  headerParams: ParameterDefinition[];
  body?: TypeRef;
  /** False only when the spec says requestBody.required: false */
  bodyRequired: boolean;
  response: TypeRef | "void";
  successStatus: number;
  /** OR of ANDs; [] = public */
  security: string[][];
  idempotent: "always" | "with-key" | "never";
  deprecated: boolean;
  description?: string;
}

export interface ParameterDefinition {
  /** The TypeScript argument name for path params; the wire name otherwise */
  name: string;
  wireName: string;
  type: TypeRef;
  required: boolean;
  description?: string;
}

export interface Constraints {
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
}

export type TypeRef =
  | { kind: "primitive"; type: "string" | "number" | "integer" | "boolean"; format?: string; nullable: boolean; constraints: Constraints }
  | { kind: "enum"; values: string[]; nullable: boolean }
  | { kind: "array"; items: TypeRef; nullable: boolean }
  | { kind: "record"; values: TypeRef; nullable: boolean }
  | { kind: "model"; name: string; nullable: boolean };

export interface ModelDefinition {
  name: string;
  properties: PropertyDefinition[];
  description?: string;
}

export interface PropertyDefinition {
  name: string;
  wireName: string;
  type: TypeRef;
  required: boolean;
  description?: string;
}

export type SecuritySchemeDefinition =
  | { name: string; type: "apiKey"; in: "header" | "query"; parameterName: string }
  | { name: string; type: "bearer" }
  | { name: string; type: "oauth2ClientCredentials"; tokenUrl: string; scopes: string[] };
