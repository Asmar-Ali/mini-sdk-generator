import SwaggerParser from "@apidevtools/swagger-parser";
import type { Diagnostics } from "../diagnostics.js";
import { arr, obj, operationsOf, parametersOf, pointer, type JsonObject } from "../load/document.js";

/** Semantic checks with precise codes and pointers, then Swagger Parser as the catch-all. */
export async function checkOpenApi(document: JsonObject, diagnostics: Diagnostics): Promise<void> {
  checkOperationIds(document, diagnostics);
  checkPathParameters(document, diagnostics);
  checkSecurityReferences(document, diagnostics);
  if (diagnostics.hasErrors) return;

  try {
    // validate() mutates its input by inlining $refs, so it gets a copy.
    await SwaggerParser.validate(structuredClone(document) as never, { resolve: { external: false } });
  } catch (error) {
    diagnostics.error("openapi", "OPENAPI_SCHEMA_INVALID", (error as Error).message);
  }
}

function checkOperationIds(document: JsonObject, diagnostics: Diagnostics): void {
  const seen = new Map<string, string>();
  for (const entry of operationsOf(document)) {
    const id = entry.operation.operationId;
    if (typeof id !== "string") continue;
    const first = seen.get(id);
    if (first === undefined) {
      seen.set(id, entry.pointer);
    } else {
      diagnostics.error(
        "openapi",
        "DUPLICATE_OPERATION_ID",
        `operationId "${id}" is already used at ${first}. Give each operation a unique one.`,
        `${entry.pointer}/operationId`,
      );
    }
  }
}

function checkPathParameters(document: JsonObject, diagnostics: Diagnostics): void {
  for (const entry of operationsOf(document)) {
    const inTemplate = new Set([...entry.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!));
    const declared = parametersOf(document, entry).filter(({ parameter }) => parameter.in === "path");
    for (const name of inTemplate) {
      if (!declared.some(({ parameter }) => parameter.name === name)) {
        diagnostics.error(
          "openapi",
          "PATH_PARAM_MISMATCH",
          `The path uses {${name}} but the operation declares no "in: path" parameter with that name.`,
          entry.pointer,
        );
      }
    }
    for (const { parameter, pointer: at } of declared) {
      if (!inTemplate.has(String(parameter.name))) {
        diagnostics.error(
          "openapi",
          "PATH_PARAM_MISMATCH",
          `Path parameter "${String(parameter.name)}" does not appear in ${entry.path}.`,
          at,
        );
      } else if (parameter.required !== true) {
        diagnostics.error("openapi", "PATH_PARAM_NOT_REQUIRED", `Path parameter "${String(parameter.name)}" must set required: true.`, at);
      }
    }
  }
}

function checkSecurityReferences(document: JsonObject, diagnostics: Diagnostics): void {
  const schemes = obj(obj(document.components).securitySchemes);
  const check = (security: unknown, at: string) => {
    arr(security).forEach((requirement, index) => {
      for (const name of Object.keys(obj(requirement))) {
        if (!Object.hasOwn(schemes, name)) {
          diagnostics.error(
            "openapi",
            "UNDEFINED_SECURITY_SCHEME",
            `Security scheme "${name}" is not defined in components.securitySchemes.`,
            `${at}${pointer(index, name)}`,
          );
        }
      }
    });
  };
  check(document.security, "/security");
  for (const entry of operationsOf(document)) check(entry.operation.security, `${entry.pointer}/security`);
}
