import { ConfigurationError } from "./errors.js";

export interface ApiKeyCredentials {
  apiKey: string;
}
export interface BearerCredentials {
  token: string;
}
export interface OAuth2Credentials {
  clientId: string;
  clientSecret: string;
  /** Omit to receive every scope the client is allowed. */
  scopes?: string[];
  /** Defaults to the spec's tokenUrl, resolved against baseUrl. */
  tokenUrl?: string;
}
export type AuthCredentials = ApiKeyCredentials | BearerCredentials | OAuth2Credentials;

/** A security scheme as the generated client describes it. */
export type SecurityScheme =
  | { type: "apiKey"; in: "header" | "query"; name: string }
  | { type: "bearer" }
  | { type: "oauth2ClientCredentials"; tokenUrl: string };

/** Credentials matched with their scheme and validated. */
export type ResolvedScheme =
  | { type: "apiKey"; in: "header" | "query"; name: string; apiKey: string }
  | { type: "bearer"; token: string }
  | { type: "oauth2ClientCredentials"; tokenUrl: string; clientId: string; clientSecret: string; scopes: string[] };

/** Visible ASCII and inner spaces: anything else makes fetch throw an error that quotes the value. */
export const isHeaderSafe = (value: string) => /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value);

export function resolveCredentials(
  schemes: Record<string, SecurityScheme>,
  auth: Record<string, AuthCredentials | undefined>,
  baseUrl: string,
): Map<string, ResolvedScheme> {
  const resolved = new Map<string, ResolvedScheme>();
  for (const [name, credentials] of Object.entries(auth)) {
    if (credentials === undefined) continue;
    if (!Object.hasOwn(schemes, name)) {
      const known = Object.keys(schemes).join(", ") || "none";
      throw new ConfigurationError(`auth.${name} does not match a security scheme in the spec (known: ${known})`);
    }
    const scheme = schemes[name]!;
    const given = credentials as unknown as Record<string, unknown>;
    // Messages name the field but never repeat its value.
    const text = (field: string, headerBound = false): string => {
      const value = given[field];
      if (typeof value !== "string" || value === "") {
        throw new ConfigurationError(`auth.${name}.${field} must be a non-empty string (is an environment variable unset?)`);
      }
      if (headerBound && !isHeaderSafe(value)) {
        throw new ConfigurationError(`auth.${name}.${field} has characters that cannot be sent in a header (check for a stray newline)`);
      }
      return value;
    };

    if (scheme.type === "apiKey") {
      resolved.set(name, { ...scheme, apiKey: text("apiKey", scheme.in === "header") });
    } else if (scheme.type === "bearer") {
      resolved.set(name, { type: "bearer", token: text("token", true) });
    } else {
      const scopes = given.scopes ?? [];
      if (!Array.isArray(scopes) || !scopes.every((scope) => typeof scope === "string")) {
        throw new ConfigurationError(`auth.${name}.scopes must be an array of strings`);
      }
      resolved.set(name, {
        type: scheme.type,
        clientId: text("clientId"),
        clientSecret: text("clientSecret"),
        scopes,
        tokenUrl: resolveTokenUrl(given.tokenUrl === undefined ? scheme.tokenUrl : text("tokenUrl"), baseUrl, name),
      });
    }
  }
  return resolved;
}

/** RFC 3986 resolution: "token" is relative to the base path, "/token" to the origin. */
function resolveTokenUrl(tokenUrl: string, baseUrl: string, name: string): string {
  let url: URL;
  try {
    url = new URL(tokenUrl, `${baseUrl.replace(/\/+$/, "")}/`);
  } catch {
    throw new ConfigurationError(`The token URL for auth.${name} is not a valid URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigurationError(`The token URL for auth.${name} must use http or https`);
  }
  return url.href;
}

/** The first requirement the configured credentials fully satisfy; [] when the operation is public. */
export function selectSecurity(
  operationId: string,
  security: string[][],
  configured: ReadonlyMap<string, ResolvedScheme>,
): ResolvedScheme[] {
  if (security.length === 0) return [];
  const usable = security.find((requirement) => requirement.every((name) => configured.has(name)));
  if (!usable) {
    const options = security.map((requirement) => requirement.join(" + ")).join(", or ");
    throw new ConfigurationError(`${operationId} needs credentials that are not configured. Set auth for: ${options}`);
  }
  return usable.map((name) => configured.get(name)!);
}
