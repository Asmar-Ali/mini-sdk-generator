import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { jwtVerify, SignJWT } from "jose";
import type { Credentials, Scope } from "./credentials.js";
import { HttpError } from "./errors.js";

const ISSUER = "payment-api";

export interface Principal {
  /** "client:<id>" or "key:<id>"; idempotency keys are scoped to it. */
  id: string;
  scopes: ReadonlySet<string>;
}

export interface AuthOptions {
  credentials: Credentials;
  jwtSecret: Uint8Array;
  tokenTtlSeconds: number;
  /** Epoch milliseconds. */
  now: () => number;
}

/** Compares digests, so the time taken does not depend on how much of the secret matched. */
export function secretsMatch(a: string, b: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

const unauthorized = (message: string) => new HttpError(401, "unauthorized", message);

export function issueToken(clientId: string, scopes: string[], { jwtSecret, tokenTtlSeconds, now }: AuthOptions): Promise<string> {
  const issuedAt = Math.floor(now() / 1000);
  return new SignJWT({ scope: scopes.join(" ") })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(ISSUER)
    .setSubject(clientId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + tokenTtlSeconds)
    .sign(jwtSecret);
}

/**
 * Accepts a bearer token or an X-API-Key header. If an Authorization header is present it
 * is the only credential considered, so a bad token is never masked by a good key.
 */
export function authenticate(options: AuthOptions): RequestHandler {
  const { credentials, jwtSecret, now } = options;

  const fromToken = async (header: string): Promise<Principal> => {
    const token = /^Bearer (\S+)$/i.exec(header)?.[1];
    if (!token) throw unauthorized("Authorization must be a bearer token");
    try {
      const { payload } = await jwtVerify(token, jwtSecret, {
        algorithms: ["HS256"],
        issuer: ISSUER,
        audience: ISSUER,
        requiredClaims: ["exp", "sub"],
        currentDate: new Date(now()),
      });
      return { id: `client:${payload.sub}`, scopes: new Set(String(payload.scope ?? "").split(" ").filter(Boolean)) };
    } catch {
      throw unauthorized("Invalid or expired access token");
    }
  };

  const fromApiKey = (key: string): Principal => {
    const match = credentials.apiKeys.find((candidate) => secretsMatch(candidate.key, key));
    if (!match) throw unauthorized("Invalid API key");
    if (match.revoked) throw unauthorized("API key has been revoked");
    return { id: `key:${match.id}`, scopes: new Set(match.scopes) };
  };

  return async (req, res, next) => {
    const authorization = req.get("authorization");
    const apiKey = req.get("x-api-key");
    if (authorization !== undefined) res.locals.principal = await fromToken(authorization);
    else if (apiKey !== undefined) res.locals.principal = fromApiKey(apiKey);
    else throw unauthorized("Missing credentials: send a bearer token or an X-API-Key header");
    next();
  };
}

/** Generic over the route parameters, so it does not widen them for later handlers. */
export function requireScope<Params>(scope: Scope): RequestHandler<Params> {
  return (_req, res, next) => {
    if (!(res.locals.principal as Principal).scopes.has(scope)) {
      throw new HttpError(403, "forbidden", `Missing required scope: ${scope}`);
    }
    next();
  };
}
