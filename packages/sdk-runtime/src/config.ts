import type { AuthCredentials } from "./auth.js";
import type { Clock } from "./clock.js";
import { ConfigurationError } from "./errors.js";
import type { SdkEvent } from "./events.js";
import type { ValidationMode } from "./schema.js";

export interface RetryOptions {
  /** Retries after the first attempt. */
  maxRetries?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
}

export interface ClientConfig {
  /** Defaults to servers[0].url from the spec. */
  baseUrl?: string;
  /** Keys are the spec's securitySchemes names. */
  auth?: Record<string, AuthCredentials | undefined>;
  /** Per attempt. Default 10 000. */
  timeoutMs?: number;
  /** The whole call, including token requests, retries and backoff. Default 30 000. */
  totalTimeoutMs?: number;
  retry?: RetryOptions;
  /** Defaults to "compatible". */
  validation?: ValidationMode;
  onEvent?: (event: SdkEvent) => void;
  /** Injectable for tests. */
  fetch?: typeof fetch;
  /** Injectable for tests. */
  clock?: Clock;
  /** Injectable for tests; returns a number in [0, 1). */
  random?: () => number;
}

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_TOTAL_TIMEOUT_MS = 30_000;
export const DEFAULT_RETRY: Required<RetryOptions> = { maxRetries: 2, initialDelayMs: 500, maxDelayMs: 5_000 };

/** setTimeout silently turns anything larger into 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;
const VALIDATION_MODES: readonly ValidationMode[] = ["strict", "compatible", "off"];

export function checkTimeout(name: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TIMER_MS) {
    throw new ConfigurationError(`${name} must be a number of milliseconds between 1 and ${MAX_TIMER_MS}`);
  }
  return value;
}

export function resolveConfig(config: ClientConfig, defaults: { baseUrl: string }) {
  const baseUrl = checkBaseUrl(config.baseUrl ?? defaults.baseUrl);

  const validation = config.validation ?? "compatible";
  if (!VALIDATION_MODES.includes(validation)) {
    throw new ConfigurationError(`validation must be one of ${VALIDATION_MODES.join(", ")}`);
  }

  const timeoutMs = checkTimeout("timeoutMs", config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const totalTimeoutMs = checkTimeout("totalTimeoutMs", config.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS);
  if (totalTimeoutMs < timeoutMs) {
    throw new ConfigurationError(`totalTimeoutMs (${totalTimeoutMs}) must not be less than timeoutMs (${timeoutMs}). Set both.`);
  }

  const retry = { ...DEFAULT_RETRY, ...config.retry };
  if (!Number.isInteger(retry.maxRetries) || retry.maxRetries < 0) {
    throw new ConfigurationError("retry.maxRetries must be a whole number, 0 or more");
  }
  for (const name of ["initialDelayMs", "maxDelayMs"] as const) {
    if (!Number.isFinite(retry[name]) || retry[name] < 0 || retry[name] > MAX_TIMER_MS) {
      throw new ConfigurationError(`retry.${name} must be a number of milliseconds, 0 or more`);
    }
  }

  return { baseUrl, validation, timeoutMs, totalTimeoutMs, retry };
}

function checkBaseUrl(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    // Don't echo the value: it may carry credentials.
    throw new ConfigurationError("baseUrl is not an absolute URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigurationError(`baseUrl must use http or https, got "${url.protocol}"`);
  }
  if (url.search || url.hash || url.username || url.password) {
    throw new ConfigurationError("baseUrl must not contain credentials, a query string or a fragment");
  }
  return baseUrl;
}
