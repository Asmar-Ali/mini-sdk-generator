import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeDocument, analyzeSpec } from "../src/pipeline.js";
import { PAYMENT_SPEC, ROOT, yamlDocument } from "./helpers.js";

const BROKEN = join(ROOT, "specs/broken");
const fixtures = readdirSync(BROKEN).filter((file) => file.endsWith(".yaml"));

describe("broken fixtures", () => {
  it("covers every M1 edge case", () => {
    expect(fixtures).toEqual(
      expect.arrayContaining(
        [
          "invalid-yaml",
          "missing-ref-target",
          "external-ref",
          "duplicate-operation-id",
          "path-param-mismatch",
          "undefined-security-scheme",
          "missing-operation-id",
          "circular-reference",
          "openapi-3.1",
          "swagger-2.0",
          "reserved-keyword",
          "name-collision",
          "one-of",
        ].map((name) => `${name}.yaml`),
      ),
    );
  });

  it.each(fixtures)("%s produces exactly its expected diagnostics", async (file) => {
    const expected = JSON.parse(readFileSync(join(BROKEN, file.replace(/\.yaml$/, ".expected.json")), "utf8"));
    const { api, diagnostics } = await analyzeSpec(join(BROKEN, file));
    expect(diagnostics.map(({ level, stage, code }) => ({ level, stage, code }))).toEqual(expected);
    // Warnings still produce an IR; errors never do.
    expect(api === undefined).toBe(diagnostics.some(({ level }) => level === "error"));
  });

  it("reports the line of a syntax error", async () => {
    const { diagnostics } = await analyzeSpec(join(BROKEN, "invalid-yaml.yaml"));
    expect(diagnostics[0]?.line).toBeGreaterThan(1);
  });
});

describe("payment-api.yaml", () => {
  it("is valid with no warnings", async () => {
    const { api, diagnostics } = await analyzeSpec(PAYMENT_SPEC);
    expect(diagnostics).toEqual([]);
    expect(api).toBeDefined();
  });
});

describe("compatibility allow-list", () => {
  /** A valid spec with one component schema and one operation, both overridable. */
  const analyze = (parts: { schema?: object; operation?: object; root?: object }) =>
    analyzeDocument({
      openapi: "3.0.3",
      info: { title: "T", version: "1.0.0" },
      paths: {
        "/things": {
          get: {
            operationId: "listThings",
            responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Thing" } } } } },
            ...parts.operation,
          },
        },
      },
      components: { schemas: { Thing: { type: "object", properties: { value: parts.schema ?? { type: "string" } } } } },
      ...parts.root,
    });

  it("accepts the baseline document", async () => {
    expect((await analyze({})).diagnostics).toEqual([]);
  });

  it.each([
    ["UNSUPPORTED_COMPOSITION", { schema: { anyOf: [{ type: "string" }] } }],
    ["UNSUPPORTED_COMPOSITION", { schema: { type: "string", not: { type: "integer" } } }],
    ["UNSUPPORTED_KEYWORD", { schema: { type: "string", pattern: "^a" } }],
    ["UNSUPPORTED_FORMAT", { schema: { type: "string", format: "email" } }],
    ["UNSUPPORTED_FORMAT", { schema: { type: "integer", format: "int64" } }],
    ["UNSUPPORTED_FORMAT", { schema: { type: "integer", format: "uuid" } }],
    ["NON_STRING_ENUM", { schema: { type: "integer", enum: [1, 2] } }],
    ["INLINE_OBJECT_SCHEMA", { schema: { type: "object", properties: { a: { type: "string" } } } }],
    ["UNSUPPORTED_ADDITIONAL_PROPERTIES", { schema: { type: "object", additionalProperties: false } }],
    ["UNSUPPORTED_SCHEMA_TYPE", { schema: { description: "no type" } }],
    ["MULTIPLE_SUCCESS_RESPONSES", { operation: { responses: { "200": { description: "a" }, "201": { description: "b" } } } }],
    ["MISSING_SUCCESS_RESPONSE", { operation: { responses: { "404": { description: "a" } } } }],
    ["UNSUPPORTED_CONTENT_TYPE", { operation: { requestBody: { content: { "multipart/form-data": { schema: { type: "object" } } } } } }],
    ["UNSUPPORTED_COOKIE_PARAMETER", { operation: { parameters: [{ name: "s", in: "cookie", schema: { type: "string" } }] } }],
    [
      "UNSUPPORTED_PARAMETER_STYLE",
      { operation: { parameters: [{ name: "q", in: "query", explode: false, schema: { type: "array", items: { type: "string" } } }] } },
    ],
    ["UNSUPPORTED_PARAMETER_SCHEMA", { operation: { parameters: [{ name: "q", in: "query", schema: { $ref: "#/components/schemas/Thing" } }] } }],
    ["UNSUPPORTED_KEYWORD", { operation: { callbacks: {} } }],
    [
      "UNSUPPORTED_SECURITY_SCHEME",
      { root: { components: { schemas: { Thing: { type: "object" } }, securitySchemes: { b: { type: "http", scheme: "basic" } } } } },
    ],
  ])("rejects with %s", async (code, parts) => {
    const { api, diagnostics } = await analyze(parts);
    expect(diagnostics.filter(({ level }) => level === "error").map((diagnostic) => diagnostic.code)).toContain(code);
    expect(api).toBeUndefined();
  });

  it("warns about ignored keywords without failing", async () => {
    const { api, diagnostics } = await analyze({ schema: { type: "string", example: "x" } });
    expect(diagnostics).toMatchObject([{ level: "warning", code: "IGNORED_KEYWORD" }]);
    expect(api).toBeDefined();
  });

  it.each([
    ["two models", { Payment: { type: "object" }, payment: { type: "object" } }],
    ["a model and a runtime export", { Thing: { type: "object" }, NotFoundError: { type: "object" } }],
    ["a model and a runtime type used by generated code", { Thing: { type: "object" }, SchemaFactory: { type: "object" } }],
    ["a model and a credentials type", { Thing: { type: "object" }, OAuth2Credentials: { type: "object" } }],
    ["a model and a params type", { Thing: { type: "object" }, ListThingsParams: { type: "object" } }],
  ])("reports a name collision between %s", async (_label, schemas) => {
    const { diagnostics } = await analyze({
      operation: { parameters: [{ name: "q", in: "query", schema: { type: "string" } }] },
      root: { components: { schemas: { Thing: { type: "object" }, ...schemas } } },
    });
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain("NAME_COLLISION");
  });

  it.each(["properties", "example", "default", "schemas"])("checks refs under a property named %s", async (name) => {
    const withRef = (target: string) =>
      analyze({ root: { components: { schemas: { Thing: { type: "object", properties: { [name]: { $ref: target } } } } } } });
    const codes = async (target: string) => (await withRef(target)).diagnostics.map((diagnostic) => diagnostic.code);
    expect(await codes("#/components/schemas/Nope")).toEqual(["MISSING_REF_TARGET"]);
    expect(await codes("#/components/schemas/Thing")).toEqual(["CIRCULAR_REFERENCE"]);
  });

  it("rejects an optional property that clashes with Object.prototype", async () => {
    // OpenAPI forbids an empty "required" array, so it is left out entirely.
    const thing = (extra: object) =>
      analyze({ root: { components: { schemas: { Thing: { type: "object", ...extra, properties: { toString: { type: "string" } } } } } } });
    expect((await thing({})).diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["UNSUPPORTED_PROPERTY_NAME"]);
    expect((await thing({ required: ["toString"] })).diagnostics).toEqual([]);
  });

  it("never fetches a remote $ref", async () => {
    const document = yamlDocument(`
openapi: 3.0.3
info: { title: T, version: "1" }
paths: {}
components:
  schemas:
    A: { $ref: "http://127.0.0.1:1/never.yaml" }
`);
    expect((await analyzeDocument(document)).diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["EXTERNAL_REF"]);
  });

  it("survives a malformed document", async () => {
    const { diagnostics } = await analyzeDocument({ openapi: "3.0.3", paths: "nope", components: 4 });
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain("OPENAPI_SCHEMA_INVALID");
  });
});
