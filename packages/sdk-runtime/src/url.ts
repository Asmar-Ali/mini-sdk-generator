import { ConfigurationError } from "./errors.js";

export type ParamValue = string | number | boolean;
export type QueryValue = ParamValue | null | undefined | ReadonlyArray<ParamValue | null>;

/** base URL + path with encoded path params + serialized query (arrays as ?a=1&a=2). */
export function buildUrl(
  baseUrl: string,
  template: string,
  pathParams: Record<string, ParamValue> = {},
  query: Record<string, QueryValue> = {},
): string {
  const path = template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const value: unknown = pathParams[name];
    const text = value === undefined || value === null ? "" : String(value);
    // encodeURIComponent leaves "." alone, and URL normalization would turn "." or ".."
    // into a different route. An empty value would hit the collection route instead.
    if (text === "" || text === "." || text === "..") {
      throw new ConfigurationError(`Path parameter "${name}" of ${template} must not be empty, "." or ".."`);
    }
    try {
      return encodeURIComponent(text);
    } catch {
      throw new ConfigurationError(`Path parameter "${name}" of ${template} is not valid Unicode`);
    }
  });

  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined && item !== null) search.append(name, String(item));
    }
  }
  const queryString = search.toString();

  return baseUrl.replace(/\/+$/, "") + path + (queryString ? `?${queryString}` : "");
}
