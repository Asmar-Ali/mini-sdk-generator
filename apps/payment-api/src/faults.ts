// Failure injection for the lab. Mounted only when faults are enabled (FAULTS_ENABLED=1).
import { STATUS_CODES } from "node:http";
import express, { Router, type Request, type RequestHandler, type Response } from "express";
import type { Logger } from "pino";
import { z } from "zod";
import { HttpError } from "./errors.js";
import { parse } from "./validation.js";

const common = {
  /** How many matching requests the fault applies to. */
  count: z.number().int().min(1).default(1),
  /** A path prefix, matched on whole segments. Every path when omitted. */
  match: z.string().startsWith("/").optional(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
};
const delayMs = (fallback: number) => z.number().int().min(0).max(60_000).default(fallback);
const field = (fallback: string) => z.string().min(1).default(fallback);

// One strict object per shape, so an option that a scenario would ignore is rejected.
const faultSchema = z.discriminatedUnion("scenario", [
  z.strictObject({ ...common, scenario: z.literal("latency"), delayMs: delayMs(15_000) }),
  z.strictObject({ ...common, scenario: z.literal("slow-write"), delayMs: delayMs(1_000) }),
  z.strictObject({ ...common, scenario: z.enum(["drop-connection", "commit-then-drop"]) }),
  z.strictObject({ ...common, scenario: z.enum(["http-500", "http-503"]) }),
  z.strictObject({
    ...common,
    scenario: z.literal("http-429"),
    /** Sent as is, so that invalid values can be tested. */
    retryAfter: z
      .string()
      .max(200)
      .regex(/^[\x20-\x7e]*$/, "must be printable ASCII")
      .optional(),
  }),
  z.strictObject({ ...common, scenario: z.literal("html-body"), status: z.number().int().min(400).max(599).default(502) }),
  z.strictObject({ ...common, scenario: z.enum(["malformed-json", "wrong-content-type", "amount-as-string"]) }),
  z.strictObject({ ...common, scenario: z.literal("null-field"), field: field("currency") }),
  z.strictObject({ ...common, scenario: z.literal("missing-field"), field: field("createdAt") }),
  z.strictObject({ ...common, scenario: z.literal("extra-field"), field: field("riskScore") }),
  z.strictObject({ ...common, scenario: z.literal("unknown-enum"), field: field("status") }),
]);

export type Fault = z.output<typeof faultSchema>;
export type FaultInput = z.input<typeof faultSchema>;

const CONTROL_PATH = "/__faults";
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
export const isLoopback = (address: string | undefined) => address !== undefined && LOOPBACK.has(address);

export interface Faults {
  /** POST queues a fault; DELETE clears the queue. */
  control: Router;
  /** Applies the oldest queued fault that matches the request. */
  inject: RequestHandler;
}

export function createFaults(logger: Logger): Faults {
  const queue: { fault: Fault; remaining: number }[] = [];

  const control = Router();
  // The control endpoint has no credentials, so it is not offered to the network.
  control.use((req, _res, next) => {
    if (!isLoopback(req.socket.remoteAddress)) throw new HttpError(403, "forbidden", "Fault control accepts local connections only");
    next();
  });
  control.post("/", express.json(), (req, res) => {
    const fault = parse(faultSchema, req.body);
    queue.push({ fault, remaining: fault.count });
    res.status(201).json(fault);
  });
  control.delete("/", (_req, res) => {
    queue.length = 0;
    res.status(204).end();
  });

  const inject: RequestHandler = (req, res, next) => {
    const index = isUnder(req.path, CONTROL_PATH) ? -1 : queue.findIndex(({ fault }) => matches(fault, req));
    const entry = queue[index];
    if (!entry) return next();
    if (--entry.remaining === 0) queue.splice(index, 1);

    const { fault } = entry;
    // The access log has no entry for a dropped connection, so the fault is logged here.
    logger.warn(
      { requestId: res.locals.requestId, fault: fault.scenario, method: req.method, path: req.path },
      "fault injected",
    );

    switch (fault.scenario) {
      case "drop-connection":
        req.socket.destroy();
        return;
      case "http-500":
        throw new HttpError(500, "internal_error", "Injected fault: internal server error");
      case "http-503":
        throw new HttpError(503, "service_unavailable", "Injected fault: service unavailable");
      case "http-429":
        if (fault.retryAfter !== undefined) res.setHeader("Retry-After", fault.retryAfter);
        throw new HttpError(429, "rate_limited", "Injected fault: too many requests");
      case "html-body": {
        const title = `${fault.status} ${STATUS_CODES[fault.status] ?? "Error"}`;
        res
          .status(fault.status)
          .type("html")
          .send(`<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1><hr>lab-proxy</body></html>`);
        return;
      }
      case "slow-write":
        // Read by the write handlers, which wait while holding the idempotency key.
        res.locals.writeDelayMs = fault.delayMs;
        break;
      case "commit-then-drop":
        // The handler runs to completion; only its response is lost.
        interceptSend(res, () => req.socket.destroy());
        break;
      case "latency":
        // The work happens at once and the answer is late.
        interceptSend(res, (body, send) => {
          if (req.socket.destroyed) return;
          const timer = setTimeout(() => send(body), fault.delayMs);
          res.once("close", () => clearTimeout(timer));
        });
        break;
      default:
        interceptSend(res, (body, send) => {
          // Only successful JSON responses are corrupted; errors pass through.
          const successful = res.statusCode >= 200 && res.statusCode < 300 && typeof body === "string";
          send(successful ? corrupt(fault, body, res) : body);
        });
    }
    next();
  };

  return { control, inject };
}

const isUnder = (path: string, prefix: string) =>
  path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);

const matches = (fault: Fault, req: Request) =>
  (fault.method === undefined || fault.method === req.method) && (fault.match === undefined || isUnder(req.path, fault.match));

/** Replaces the next `res.send`, which is where every JSON response ends up. */
function interceptSend(res: Response, replacement: (body: unknown, send: (body: unknown) => void) => void): void {
  const send = res.send.bind(res);
  res.send = (body: unknown) => {
    res.send = send;
    replacement(body, send);
    return res;
  };
}

/** Rewrites a successful JSON body according to a contract or encoding fault. */
function corrupt(fault: Fault, body: string, res: Response): string {
  if (fault.scenario === "malformed-json") return body.slice(0, Math.floor(body.length / 2));
  if (fault.scenario === "wrong-content-type") {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return body;
  }

  const parsed = JSON.parse(body) as Record<string, unknown>;
  const page = Array.isArray(parsed.data) ? (parsed.data as Record<string, unknown>[]) : undefined;
  const records = page ?? [parsed];
  if (fault.scenario === "amount-as-string") {
    for (const record of records) if (typeof record.amount === "number") record.amount = String(record.amount);
  } else if ("field" in fault) {
    // One record only: a single bad row in a page is the realistic case.
    const record = records[0];
    if (record && fault.scenario === "extra-field") record[fault.field] = "unexpected";
    else if (record && fault.field in record) {
      if (fault.scenario === "null-field") record[fault.field] = null;
      if (fault.scenario === "missing-field") delete record[fault.field];
      if (fault.scenario === "unknown-enum") record[fault.field] = "disputed";
    }
  }
  return JSON.stringify(parsed);
}
