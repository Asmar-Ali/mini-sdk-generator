import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { JsonObject } from "../src/load/document.js";
import { renderSdk } from "../src/render/render.js";
import { generateInto, mustAnalyze, PAYMENT_SPEC, tempDir, typeCheck, yamlDocument } from "./helpers.js";

const directories: string[] = [];
const freshDir = async () => {
  const dir = await tempDir();
  directories.push(dir);
  return dir;
};
afterAll(() => Promise.all(directories.map((dir) => rm(dir, { recursive: true, force: true }))));

const paymentDocument = async () => yamlDocument(await readFile(PAYMENT_SPEC, "utf8"));
const read = (dir: string, file: string) => readFile(join(dir, file), "utf8");

describe("payment SDK", () => {
  it("matches the snapshot", async () => {
    const api = await mustAnalyze(await paymentDocument());
    expect(Object.fromEntries(renderSdk(api, { packageName: "payment-sdk" }))).toMatchSnapshot();
  });

  it("type-checks with no edits, including the README examples", async () => {
    const dir = await freshDir();
    await generateInto(dir, await mustAnalyze(await paymentDocument()));
    const [setup, ...examples] = [...(await read(dir, "README.md")).matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1]!);
    const source = setup!.replace('"test-sdk"', '"./index.js"') + examples.map((example) => `{\n${example}}\n`).join("");
    await writeFile(join(dir, "src/readme-examples.ts"), source);
    typeCheck(dir);
  });

  it("types the auth config from the spec's security schemes", async () => {
    const dir = await freshDir();
    await generateInto(dir, await mustAnalyze(await paymentDocument()));
    await writeFile(
      join(dir, "src/auth-typing.ts"),
      `import { PaymentClient } from "./index.js";
new PaymentClient({ auth: { oauth2: { clientId: "a", clientSecret: "b" }, apiKeyAuth: { apiKey: "c" } } });
// @ts-expect-error not a scheme in the spec
new PaymentClient({ auth: { basicAuth: { apiKey: "c" } } });
// @ts-expect-error wrong credential shape for the scheme
new PaymentClient({ auth: { apiKeyAuth: { token: "c" } } });
`,
    );
    typeCheck(dir);
  });

  it("omits auth from the config type when the spec has no security schemes", async () => {
    const dir = await freshDir();
    const document = (await paymentDocument()) as any;
    delete document.security;
    delete document.components.securitySchemes;
    for (const item of Object.values(document.paths)) for (const op of Object.values(item as object)) delete (op as any).security;
    await generateInto(dir, await mustAnalyze(document));
    await writeFile(
      join(dir, "src/auth-typing.ts"),
      `import { PaymentClient } from "./index.js";
// @ts-expect-error there is nothing to authenticate with
new PaymentClient({ auth: {} });
`,
    );
    typeCheck(dir);
  });

  it("follows spec edits when regenerated, and removes stale files", async () => {
    const dir = await freshDir();
    await generateInto(dir, await mustAnalyze(await paymentDocument()));

    const document = (await paymentDocument()) as any;
    document.components.schemas.Payment.properties.reference = { type: "string" };
    document.components.schemas.Payment.required.push("reference");
    delete document.paths["/health"];
    delete document.components.schemas.Health;
    document.paths["/v1/payments/{id}"].delete = {
      tags: ["Payments"],
      operationId: "cancelPayment",
      parameters: [{ $ref: "#/components/parameters/Id" }],
      responses: { "204": { description: "cancelled" } },
    };
    delete document.paths["/v1/customers"];
    delete document.paths["/v1/customers/{id}"];
    for (const name of ["Customer", "CustomerList", "CreateCustomerRequest"]) delete document.components.schemas[name];
    await generateInto(dir, await mustAnalyze(document as JsonObject));

    expect(await read(dir, "src/models/payment.ts")).toContain("reference: string;");
    expect(await read(dir, "src/schemas/payment.ts")).toContain("reference: z.string(),");
    expect(await read(dir, "src/services/payments.ts")).toContain("async cancelPayment(id: string, options?: RequestOptions): Promise<void>");
    await expect(read(dir, "src/models/customer.ts")).rejects.toThrow("ENOENT");
    await expect(read(dir, "src/services/customers.ts")).rejects.toThrow("ENOENT");
    typeCheck(dir);
  });
});

/** Everything awkward the supported subset allows, in one spec. */
const KITCHEN_SINK = `
openapi: 3.0.3
info:
  title: 'Kitchen "Sink" */ API'
  version: not-semver
servers:
  - url: http://localhost:1/base
security:
  - key: []
  - token: []
    oauth: [read]
paths:
  /things/{thing-id}/parts/{default}:
    parameters:
      - { name: default, in: path, required: true, schema: { type: integer } }
      - { name: thing-id, in: path, required: true, schema: { type: string } }
    put:
      tags: [thing parts]
      operationId: replace_part
      deprecated: true
      description: "Ends the comment */ throw new Error('injected'); /*"
      parameters:
        - { name: X-Trace, in: header, required: true, schema: { type: string } }
        - { name: page-size, in: query, schema: { type: integer, minimum: 1 } }
      requestBody:
        required: false
        content:
          application/json:
            schema: { type: array, items: { $ref: "#/components/schemas/Record" } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: array, items: { $ref: "#/components/schemas/Record" } }
    delete:
      operationId: delete
      security: []
      responses:
        "204": { description: gone }
    get:
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Labels" }
  /errors:
    get:
      tags: [constructor]
      operationId: constructor
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Error" }
    post:
      tags: [constructor]
      operationId: http
      requestBody:
        content:
          application/json:
            schema: { $ref: "#/components/schemas/Error" }
      responses:
        "201": { description: created }
components:
  securitySchemes:
    key: { type: apiKey, in: query, name: api_key }
    token: { type: http, scheme: bearer }
    oauth:
      type: oauth2
      flows:
        clientCredentials: { tokenUrl: /oauth/token, scopes: { read: Read } }
  schemas:
    Labels:
      type: object
      additionalProperties: { type: string }
    Mood:
      type: string
      nullable: true
      enum: ['say "hi"', "back\\\\slash", null]
    Leaf:
      type: object
      nullable: true
      properties:
        n: { type: number, minimum: -1.5, maximum: 2 }
    Error:
      type: object
      description: "Shadows a global */"
      required: [leaf, "x-rate"]
      properties:
        leaf: { $ref: "#/components/schemas/Leaf" }
        x-rate: { type: number }
        mood: { $ref: "#/components/schemas/Mood" }
        grid: { type: array, items: { type: array, nullable: true, items: { type: boolean } } }
        labels: { $ref: "#/components/schemas/Labels" }
        byName: { type: object, additionalProperties: { $ref: "#/components/schemas/Leaf" } }
        moods: { type: array, items: { $ref: "#/components/schemas/Mood" } }
        maps: { type: array, items: { type: object, nullable: true, additionalProperties: { type: string } } }
        constraint: { type: string, format: uuid, nullable: true }
    Record:
      type: object
      properties:
        only: { $ref: "#/components/schemas/Error" }
`;

describe("kitchen-sink spec", () => {
  it("generates a SDK that type-checks and behaves", async () => {
    const dir = await freshDir();
    const api = await mustAnalyze(yamlDocument(KITCHEN_SINK));
    await generateInto(dir, api);
    typeCheck(dir);

    const parts = await read(dir, "src/services/thing-parts.ts");
    // An optional body before required params cannot use "?".
    expect(parts).toContain(
      "async replacePart(thingId: string, default_: number, body: Record_[] | undefined, params: ReplacePartParams, options?: RequestOptions)",
    );
    expect(parts).toContain('pathParams: { "thing-id": thingId, default: default_ }');
    expect(parts).toContain("@deprecated");
    const client_ = await read(dir, "src/client.ts");
    expect(client_).toContain('key: { type: "apiKey", in: "query", name: "api_key" },');
    expect(client_).toContain("token?: BearerCredentials;");
    expect(parts).toContain("*\\/ throw new Error");
    expect(JSON.parse(await read(dir, "package.json")).version).toBe("0.0.0");
    expect(await read(dir, "src/models/error.ts")).toContain("maps?: (Record<string, string> | null)[];");

    const requests: Request[] = [];
    const sdk = await import(/* @vite-ignore */ pathToFileURL(join(dir, "src/index.ts")).href);
    const respond = (body: unknown) => async (input: string | URL | Request, init?: RequestInit) => {
      requests.push(new Request(input, init));
      return Response.json(body);
    };
    // The spec's global security lists the query API key first.
    const Client = class extends sdk.KitchenSinkClient {
      constructor(config: object) {
        super({ auth: { key: { apiKey: "query-key" } }, ...config });
      }
    };

    const client = new Client({ fetch: respond([{}]) });
    await client.thingParts.replacePart("a/b", 7, undefined, { "X-Trace": "t", "page-size": 2 });
    expect(requests[0]!.url).toBe("http://localhost:1/base/things/a%2Fb/parts/7?page-size=2&api_key=query-key");
    expect(requests[0]!.headers.get("x-trace")).toBe("t");
    expect(requests[0]!.body).toBeNull();

    // Nullable model, record, nested nullable array and enum alias all validate in strict mode.
    const valid = {
      leaf: null,
      "x-rate": 1,
      mood: 'say "hi"',
      grid: [null, [true]],
      labels: { a: "b" },
      byName: { a: { n: 0 }, b: null },
      moods: [null, "back\\slash"],
      constraint: null,
    };
    const strict = new Client({ validation: "strict", fetch: respond(valid) });
    await expect(strict.constructor_.constructor_()).resolves.toEqual(valid);
    const invalid = new Client({ fetch: respond({ ...valid, byName: { a: { n: 3 } } }) });
    await expect(invalid.constructor_.constructor_()).rejects.toMatchObject({
      kind: "schema_mismatch",
      context: { issues: [{ path: "byName.a.n" }] },
    });
  });
});
