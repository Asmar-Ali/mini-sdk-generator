export const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504]);

/** Name resolution failures. A new attempt moments later is very unlikely to help. */
const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "EAI_NODATA", "EAI_NONAME"]);
export const isDnsFailure = (code: string | undefined) => code !== undefined && DNS_CODES.has(code);

/** Full jitter: random(0, min(maxDelayMs, initialDelayMs × 2^(retry-1))). */
export function backoffDelayMs(
  retry: number,
  { initialDelayMs, maxDelayMs }: { initialDelayMs: number; maxDelayMs: number },
  random: () => number,
): number {
  return Math.round(random() * Math.min(maxDelayMs, initialDelayMs * 2 ** (retry - 1)));
}

const IMF_OR_RFC850 = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*, .+ GMT$/;
const ASCTIME = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/;

/** Retry-After as delay seconds or an HTTP date; undefined when absent or invalid. */
export function parseRetryAfterMs(header: string | null, nowEpochMs: number): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  // Date.parse accepts almost anything ("-1", "1.5"), so check the shape first.
  let date: number;
  if (IMF_OR_RFC850.test(value)) date = Date.parse(value);
  else if (ASCTIME.test(value)) date = Date.parse(`${value} GMT`);
  else return undefined;
  return Number.isNaN(date) ? undefined : Math.max(0, date - nowEpochMs);
}
