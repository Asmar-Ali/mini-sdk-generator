import { pino } from "pino";
import { createApp } from "./app.js";

const logger = pino();

function integer(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value <= 0) {
    logger.fatal(`${name} must be a positive integer`);
    process.exit(1);
  }
  return value;
}

const port = integer("PORT", 4000);
const tokenTtlSeconds = integer("TOKEN_TTL_SECONDS", 300);
const faultsEnabled = process.env.FAULTS_ENABLED === "1";
const secret = process.env.JWT_SECRET;
if (secret !== undefined && Buffer.byteLength(secret) < 32) {
  logger.fatal("JWT_SECRET must be at least 32 bytes");
  process.exit(1);
}

const app = createApp({
  logger,
  faultsEnabled,
  tokenTtlSeconds,
  ...(secret === undefined ? {} : { jwtSecret: Buffer.from(secret) }),
});
app.listen(port, (error) => {
  if (error) {
    logger.fatal({ err: error }, "failed to start");
    process.exit(1);
  }
  if (faultsEnabled) logger.warn("fault injection is enabled: local callers can break responses through /__faults");
  logger.info({ port, faultsEnabled, tokenTtlSeconds }, "payment-api listening");
});
