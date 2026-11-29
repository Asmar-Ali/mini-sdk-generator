import { randomBytes, randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler, type Express } from "express";
import { pino, type Logger } from "pino";
import { authenticate, type AuthOptions, type Principal } from "./auth.js";
import { loadSeedCredentials, type Credentials } from "./credentials.js";
import { HttpError, notFound } from "./errors.js";
import { createFaults } from "./faults.js";
import { createIdempotency } from "./idempotency.js";
import { customersRouter } from "./routes/customers.js";
import { oauthRouter } from "./routes/oauth.js";
import { paymentsRouter } from "./routes/payments.js";
import { createStore, type Store } from "./store.js";

export { loadSeedCredentials, type Credentials } from "./credentials.js";
export type { Fault, FaultInput } from "./faults.js";
export { createStore, type Store } from "./store.js";

export interface AppOptions {
  store?: Store;
  /** Silent by default so tests and lab scripts stay readable. */
  logger?: Logger;
  /** Mounts /__faults, which lets a local caller break responses on purpose. */
  faultsEnabled?: boolean;
  credentials?: Credentials;
  /** At least 32 bytes. Random by default, so a restart invalidates every issued token. */
  jwtSecret?: Uint8Array;
  tokenTtlSeconds?: number;
  /** Epoch milliseconds; injectable to expire tokens and idempotency records. */
  now?: () => number;
}

export function createApp({
  store = createStore(),
  logger = pino({ level: "silent" }),
  faultsEnabled = false,
  credentials = loadSeedCredentials(),
  jwtSecret = randomBytes(32),
  tokenTtlSeconds = 300,
  now = () => Date.now(),
}: AppOptions = {}): Express {
  const auth: AuthOptions = { credentials, jwtSecret, tokenTtlSeconds, now };
  const app = express();
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    const requestId = randomUUID();
    const started = performance.now();
    res.locals.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);
    // Captured here because routers rewrite req.url. Query values are left out of the log:
    // a client may put a credential there.
    const [path] = req.originalUrl.split("?");
    const queryKeys = Object.keys(req.query);
    res.on("finish", () => {
      logger.info({
        requestId,
        method: req.method,
        path,
        ...(queryKeys.length > 0 ? { queryKeys } : {}),
        principal: (res.locals.principal as Principal | undefined)?.id,
        status: res.statusCode,
        durationMs: Math.round(performance.now() - started),
      });
    });
    next();
  });

  if (faultsEnabled) {
    const faults = createFaults(logger);
    app.use("/__faults", faults.control);
    // Ahead of authentication: many failures come from infrastructure in front of the API.
    app.use(faults.inject);
  }

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.use("/oauth", oauthRouter(auth));

  // Authentication runs before the body is read.
  app.use("/v1", authenticate(auth), express.json());
  app.use("/v1/customers", customersRouter(store));
  app.use("/v1/payments", paymentsRouter({ store, idempotent: createIdempotency(now) }));

  app.use((req) => {
    throw notFound(`No route for ${req.method} ${req.path}`);
  });

  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    const requestId = res.locals.requestId as string;
    let status = 500;
    let type = "internal_error";
    let message = "Internal server error";
    if (error instanceof HttpError) {
      ({ status, type, message } = error);
    } else if (error?.type === "entity.parse.failed") {
      [status, type, message] = [400, "invalid_request", "Request body is not valid JSON"];
    } else if (typeof error?.status === "number" && error.status < 500) {
      [status, type, message] = [error.status, "invalid_request", "Request could not be processed"];
    } else {
      logger.error({ requestId, err: error });
    }
    if (status === 401) res.setHeader("WWW-Authenticate", "Bearer");
    res.status(status).json({ error: { type, message, requestId } });
  };
  app.use(handleError);

  return app;
}
