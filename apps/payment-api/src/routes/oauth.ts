import express, { Router } from "express";
import { issueToken, secretsMatch, type AuthOptions } from "../auth.js";
import { HttpError } from "../errors.js";

/** The client-credentials grant, with the credentials in a form-encoded body. */
export function oauthRouter(options: AuthOptions): Router {
  const router = Router();

  router.post("/token", express.urlencoded({ extended: false }), async (req, res) => {
    const form = (req.body ?? {}) as Record<string, unknown>;
    if (form.grant_type !== "client_credentials") {
      throw new HttpError(400, "unsupported_grant_type", "Send a form-encoded body with grant_type=client_credentials");
    }
    const client = options.credentials.clients.find((candidate) => candidate.id === form.client_id);
    if (!client || typeof form.client_secret !== "string" || !secretsMatch(client.secret, form.client_secret)) {
      throw new HttpError(401, "invalid_client", "Unknown client or wrong client secret");
    }
    const requested = typeof form.scope === "string" ? form.scope.split(" ").filter(Boolean) : [];
    const allowed: string[] = client.scopes;
    if (requested.some((scope) => !allowed.includes(scope))) {
      throw new HttpError(400, "invalid_scope", "The client is not allowed one of the requested scopes");
    }
    const scopes = requested.length > 0 ? requested : allowed;

    res.setHeader("Cache-Control", "no-store");
    res.json({
      access_token: await issueToken(client.id, scopes, options),
      token_type: "Bearer",
      expires_in: options.tokenTtlSeconds,
      scope: scopes.join(" "),
    });
  });

  return router;
}
