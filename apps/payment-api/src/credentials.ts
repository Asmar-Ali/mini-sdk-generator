import { readFileSync } from "node:fs";
import { z } from "zod";

const scopes = z.array(z.enum(["payments:read", "payments:write", "refunds:write"]));
const credentialsSchema = z.object({
  apiKeys: z.array(z.object({ id: z.string(), key: z.string().min(1), scopes, revoked: z.boolean() })),
  clients: z.array(z.object({ id: z.string(), secret: z.string().min(1), scopes })),
});

export type Credentials = z.infer<typeof credentialsSchema>;
export type Scope = z.infer<typeof scopes>[number];

/** Resolves to apps/payment-api/seed from both src/ and dist/. */
export function loadSeedCredentials(): Credentials {
  const path = new URL("../seed/credentials.json", import.meta.url);
  return credentialsSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}
