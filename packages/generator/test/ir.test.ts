import { beforeAll, describe, expect, it } from "vitest";
import type { ApiDefinition } from "../src/ir/types.js";
import { camelCase, deriveMethodName, kebabCase, pascalCase } from "../src/ir/naming.js";
import { analyzeSpec } from "../src/pipeline.js";
import { mustAnalyze, PAYMENT_SPEC } from "./helpers.js";

describe("naming", () => {
  it.each([
    ["getPayment", "getPayment"],
    ["get_payment", "getPayment"],
    ["Get-Payment", "getPayment"],
    ["URLList", "urlList"],
    ["ID", "id"],
    ["2fa", "_2fa"],
  ])("camelCase(%s) = %s", (input, expected) => expect(camelCase(input)).toBe(expected));

  it("handles PascalCase, kebab-case and derived method names", () => {
    expect(pascalCase("payment methods")).toBe("PaymentMethods");
    expect(kebabCase("CreatePaymentRequest")).toBe("create-payment-request");
    expect(kebabCase("APIKey")).toBe("api-key");
    expect(deriveMethodName("get", "/v1/payments/{id}")).toBe("getV1PaymentsById");
    expect(deriveMethodName("get", "/v1/customers/{customerId}/payments/{id}")).toBe("getV1CustomersPaymentsByCustomerIdAndId");
  });
});

describe("IR for payment-api.yaml", () => {
  let api: ApiDefinition;
  beforeAll(async () => {
    api = (await analyzeSpec(PAYMENT_SPEC)).api!;
  });
  const operation = (id: string) => api.services.flatMap((service) => service.operations).find((candidate) => candidate.id === id)!;

  it("has the API metadata, services and operations", () => {
    expect(api).toMatchObject({ name: "Payment API", version: "1.0.0", defaultBaseUrl: "http://localhost:4000" });
    expect(api.services.map((service) => [service.name, service.operations.map((op) => op.id)])).toEqual([
      ["Health", ["getHealth"]],
      ["Customers", ["listCustomers", "createCustomer", "getCustomer"]],
      ["Payments", ["listPayments", "createPayment", "getPayment", "refundPayment"]],
    ]);
  });

  it("creates models for object schemas only and inlines the enum alias", () => {
    expect(api.models.map((model) => model.name)).not.toContain("PaymentStatus");
    const payment = api.models.find((model) => model.name === "Payment")!;
    expect(payment.properties.find((property) => property.name === "status")?.type).toMatchObject({ kind: "enum" });
    const list = api.models.find((model) => model.name === "PaymentList")!;
    expect(list.properties.find((property) => property.name === "nextCursor")?.type).toMatchObject({ nullable: true });
  });

  it("describes security as OR of ANDs, with public overrides", () => {
    expect(operation("getPayment").security).toEqual([["oauth2"], ["apiKeyAuth"]]);
    expect(operation("getHealth").security).toEqual([]);
    expect(api.securitySchemes).toEqual([
      {
        name: "oauth2",
        type: "oauth2ClientCredentials",
        tokenUrl: "/oauth/token",
        scopes: ["payments:read", "payments:write", "refunds:write"],
      },
      { name: "apiKeyAuth", type: "apiKey", in: "header", parameterName: "X-API-Key" },
    ]);
  });

  it("describes parameters, bodies, responses and idempotency", () => {
    expect(operation("listPayments")).toMatchObject({ method: "GET", successStatus: 200, idempotent: "always" });
    expect(operation("listPayments").queryParams.map((param) => param.name)).toEqual(["customerId", "status", "limit", "cursor"]);
    expect(operation("createPayment")).toMatchObject({
      body: { kind: "model", name: "CreatePaymentRequest", nullable: false },
      bodyRequired: true,
      successStatus: 201,
      idempotent: "with-key",
      headerParams: [],
    });
    expect(operation("createCustomer").idempotent).toBe("never");
    expect(operation("getPayment").pathParams).toMatchObject([{ name: "id", required: true }]);
  });
});

describe("security requirements and idempotency in the IR", () => {
  const document = {
    openapi: "3.0.3",
    info: { title: "T", version: "1" },
    security: [{ a: [] }],
    components: {
      securitySchemes: { a: { type: "http", scheme: "bearer" }, b: { type: "apiKey", in: "query", name: "k" } },
    },
    paths: {
      "/things": {
        get: { operationId: "inherits", responses: { "204": { description: "ok" } } },
        post: {
          operationId: "combined",
          security: [{ a: [], b: [] }, { b: [] }],
          responses: { "204": { description: "ok" } },
        },
        put: {
          operationId: "keyedPut",
          security: [],
          parameters: [{ name: "idempotency-key", in: "header", required: true, schema: { type: "string" } }],
          responses: { "204": { description: "ok" } },
        },
      },
    },
  };

  it("inherits, combines and overrides global security", async () => {
    const [inherits, keyedPut, combined] = (await mustAnalyze(document)).services[0]!.operations;
    expect(inherits!.security).toEqual([["a"]]);
    expect(combined!.security).toEqual([["a", "b"], ["b"]]);
    expect(keyedPut!.security).toEqual([]);
  });

  it("marks any operation that declares the header as with-key, so the key is sent", async () => {
    const keyedPut = (await mustAnalyze(document)).services[0]!.operations[1]!;
    expect(keyedPut).toMatchObject({ idempotent: "with-key", headerParams: [] });
  });
});
