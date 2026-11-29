import { isHeaderSafe, type ResolvedScheme } from "./auth.js";
import type { Clock } from "./clock.js";
import type { Emit } from "./events.js";

/** Refresh when a cached token has less than this left. */
export const REFRESH_MARGIN_MS = 30_000;

export type OAuthScheme = Extract<ResolvedScheme, { type: "oauth2ClientCredentials" }>;

/**
 * Why a token request failed. It is shared by every caller waiting on the same request,
 * so each caller turns it into its own error with its own context.
 */
export class TokenFailure extends Error {
  constructor(
    readonly kind: "timeout" | "network" | "http" | "invalid_response",
    message: string,
    readonly details: { status?: number; requestId?: string; cause?: unknown; retryAfter?: string | null } = {},
  ) {
    super(message);
  }
}

export interface TokenManagerDependencies {
  credentials: OAuthScheme;
  fetch: typeof fetch;
  clock: Clock;
  timeoutMs: number;
  /** Called with each new access token so it can be redacted. */
  onToken: (token: string) => void;
}

/** Client-credentials tokens, cached in memory with single-flight refresh. */
export class TokenManager {
  readonly #dependencies: TokenManagerDependencies;
  #cached: { value: string; expiresAt: number } | undefined;
  #inFlight: Promise<string> | undefined;

  constructor(dependencies: TokenManagerDependencies) {
    this.#dependencies = dependencies;
  }

  getToken(emit: Emit): Promise<string> {
    const cached = this.#cached;
    if (cached && cached.expiresAt - this.#dependencies.clock.now() >= REFRESH_MARGIN_MS) {
      return Promise.resolve(cached.value);
    }
    if (this.#inFlight) {
      emit({ type: "token.fetch", outcome: "joined" });
      return this.#inFlight;
    }
    // Cleared on success and failure alike, so one failed request does not poison later calls.
    const flight = this.#request().finally(() => {
      this.#inFlight = undefined;
    });
    this.#inFlight = flight;
    flight.then(
      () => emit({ type: "token.fetch", outcome: "ok" }),
      () => emit({ type: "token.fetch", outcome: "error" }),
    );
    return flight;
  }

  /** Drops the token a server rejected. A newer token is kept, so late 401s cause no extra refresh. */
  invalidate(token: string): void {
    if (this.#cached?.value === token) this.#cached = undefined;
  }

  async #request(): Promise<string> {
    const { credentials, clock, timeoutMs, onToken } = this.#dependencies;
    const form = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
    });
    if (credentials.scopes.length > 0) form.set("scope", credentials.scopes.join(" "));

    const requestedAt = clock.now();
    const controller = new AbortController();
    const timer = clock.setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.#dependencies.fetch(credentials.tokenUrl, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        // Following a redirect would resend the client secret to wherever it points.
        redirect: "manual",
        signal: controller.signal,
      });
      text = await response.text();
    } catch (cause) {
      if (controller.signal.aborted) throw new TokenFailure("timeout", `token request timed out after ${timeoutMs} ms`);
      throw new TokenFailure("network", "token request failed", { cause });
    } finally {
      clock.clearTimeout(timer);
    }

    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null) body = parsed as Record<string, unknown>;
    } catch {
      // handled below
    }

    if (!response.ok) {
      // Only a short machine-readable code is quoted; the rest of the body might echo credentials.
      const error = body.error as { type?: unknown } | string | undefined;
      const code = typeof error === "string" ? error : error?.type;
      const detail = typeof code === "string" && /^[a-z_]{1,64}$/.test(code) ? ` (${code})` : "";
      const requestId = response.headers.get("x-request-id");
      throw new TokenFailure("http", `token endpoint returned HTTP ${response.status}${detail}`, {
        status: response.status,
        retryAfter: response.headers.get("retry-after"),
        ...(requestId ? { requestId } : {}),
      });
    }

    const { access_token: token, token_type: tokenType, expires_in: expiresIn } = body;
    const lifetime = expiresIn === undefined ? Infinity : Number(expiresIn);
    const isBearer = tokenType === undefined || String(tokenType).toLowerCase() === "bearer";
    if (typeof token !== "string" || !isHeaderSafe(token) || !isBearer || !(lifetime >= 0)) {
      throw new TokenFailure("invalid_response", "token endpoint returned an unusable response", { status: response.status });
    }
    onToken(token);
    // Counted from when the request was sent, which errs on the side of refreshing early.
    this.#cached = { value: token, expiresAt: requestedAt + lifetime * 1000 };
    return token;
  }
}
