import { kebabCase, schemaName } from "../ir/naming.js";
import type { ModelDefinition } from "../ir/types.js";
import { docComment, HEADER, modelsIn, propertyKey, typeExpression, zodExpression } from "./code.js";

const dependencies = (model: ModelDefinition) =>
  [...model.properties.reduce((found, property) => modelsIn(property.type, found), new Set<string>())].sort();

export function renderModel(model: ModelDefinition): string {
  const imports = dependencies(model)
    .map((name) => `import type { ${name} } from "./${kebabCase(name)}.js";\n`)
    .join("");
  const properties = model.properties
    .map(
      (property) =>
        `${docComment("  ", property.description)}  ${propertyKey(property.wireName)}${property.required ? "" : "?"}: ${typeExpression(property.type)};\n`,
    )
    .join("");
  return `${HEADER}${imports}\n${docComment("", model.description)}export interface ${model.name} {\n${properties}}\n`;
}

export function renderSchema(model: ModelDefinition): string {
  const imports = dependencies(model)
    .map((name) => `import { ${schemaName(name)} } from "./${kebabCase(name)}.js";\n`)
    .join("");
  const shape = model.properties
    .map((property) => `    ${propertyKey(property.wireName)}: ${zodExpression(property.type)}${property.required ? "" : ".optional()"},\n`)
    .join("");
  // A schema made only of model references never mentions `z`.
  const zodImport = shape.includes("z.") ? 'import { z } from "zod";\n' : "";
  return `${HEADER}import { objectFor, schemaFactory, type SchemaFactory } from "@mini/sdk-runtime";
${zodImport}${imports}
export const ${schemaName(model.name)}: SchemaFactory = schemaFactory((mode) =>
  objectFor(mode, {
${shape}  }),
);
`;
}
