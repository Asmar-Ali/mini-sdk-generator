import { createHash } from "node:crypto";
import type { Request, RequestHandler } from "express";
import type { Principal } from "./auth.js";
import { HttpError, invalidRequest } from "./errors.js";

const LIFETIME_MS = 24 * 60 * 60 * 1000;

type Entry =
  | { fingerprint: string; expiresAt: number; state: "in_progress" }
  | { fingerprint: string; expiresAt: number; state: "done"; status: number; body: string };

export interface Result {
  status: number;
  body: unknown;
}

/** JSON with object keys sorted, so that key order does not change the fingerprint. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const entries = Object.entries(value)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`);
  return `{${entries.join(",")}}`;
}

/**
 * In-memory idempotency. Wraps a handler that returns its response, so the response can be
 * stored. Only successful responses are kept: a failed request changed nothing, so its key
 * is released and a corrected or repeated request runs normally.
 */
export function createIdempotency(now: () => number) {
  const entries = new Map<string, Entry>();

  return function idempotent<Params>(handle: (req: Request<Params>) => Promise<Result>): RequestHandler<Params> {
    return async (req, res) => {
      const key = req.get("idempotency-key");
      if (key === undefined) {
        const { status, body } = await handle(req);
        res.status(status).json(body);
        return;
      }
      if (key.length === 0 || key.length > 255) throw invalidRequest("Idempotency-Key must be 1 to 255 characters");

      for (const [existingKey, entry] of entries) {
        if (entry.expiresAt <= now()) entries.delete(existingKey);
      }
      const scopedKey = JSON.stringify([(res.locals.principal as Principal).id, key]);
      const path = req.originalUrl.split("?")[0];
      const fingerprint = createHash("sha256")
        .update(`${req.method}\n${path}\n${canonicalJson(req.body ?? null)}`)
        .digest("hex");

      const existing = entries.get(scopedKey);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new HttpError(422, "idempotency_key_reused", "This Idempotency-Key was already used for a different request");
        }
        if (existing.state === "in_progress") {
          throw new HttpError(409, "idempotency_in_progress", "The original request with this Idempotency-Key is still being processed");
        }
        res.status(existing.status).type("json").send(existing.body);
        return;
      }

      // Reserved before the first await, so two concurrent requests cannot both run.
      const expiresAt = now() + LIFETIME_MS;
      entries.set(scopedKey, { fingerprint, expiresAt, state: "in_progress" });
      let result: Result;
      try {
        result = await handle(req);
      } catch (error) {
        entries.delete(scopedKey);
        throw error;
      }
      // Serialized now: later changes to the record must not change the replayed response.
      const body = JSON.stringify(result.body);
      if (result.status < 300) entries.set(scopedKey, { fingerprint, expiresAt, state: "done", status: result.status, body });
      else entries.delete(scopedKey);
      res.status(result.status).type("json").send(body);
    };
  };
}

export type Idempotency = ReturnType<typeof createIdempotency>;
