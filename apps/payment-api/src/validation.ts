// The API validates its own input. It shares nothing with the OpenAPI spec or the SDK.
import { z } from "zod";
import { invalidRequest } from "./errors.js";

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => `${issue.path.map(String).join(".") || "body"}: ${issue.message}`)
    .join("; ");
  throw invalidRequest(message);
}

export const pageQuery = {
  limit: z
    .string()
    .regex(/^\d+$/, "must be an integer")
    .transform(Number)
    .pipe(z.number().min(1).max(100))
    .default(20),
  cursor: z.string().optional(),
};
