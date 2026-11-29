import { z } from "zod";

export type ValidationMode = "strict" | "compatible" | "off";

/** A schema that depends on the validation mode (D8). */
export type SchemaFactory = (mode: ValidationMode) => z.ZodType;

/** Memoizes one schema per mode. */
export function schemaFactory(build: SchemaFactory): SchemaFactory {
  const cache = new Map<ValidationMode, z.ZodType>();
  return (mode) => {
    let schema = cache.get(mode);
    if (!schema) {
      schema = build(mode);
      cache.set(mode, schema);
    }
    return schema;
  };
}

/** strict rejects unknown properties; compatible keeps them instead of stripping them. */
export function objectFor<Shape extends z.core.$ZodLooseShape>(mode: ValidationMode, shape: Shape) {
  return mode === "strict" ? z.strictObject(shape) : z.looseObject(shape);
}
