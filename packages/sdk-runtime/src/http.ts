import { resolveCredentials, selectSecurity, isHeaderSafe, type ResolvedScheme, type SecurityScheme } from "./auth.js";
import { sleep, systemClock, waitFor, type Clock } from "./clock.js";
import { checkTimeout, resolveConfig, type ClientConfig } from "./config.js";
import {
  AuthenticationError,
  ConfigurationError,
  createApiError,
  NetworkError,
  ResponseValidationError,
  SDKError,
  TimeoutError,
  type ApiErrorBody,
  type ErrorContext,
} from "./errors.js";
import { createEmitter, type Emit } from "./events.js";
import { leafValues, Redactor } from "./redact.js";
import { backoffDelayMs, isDnsFailure, parseRetryAfterMs, RETRYABLE_STATUSES } from "./retry.js";
import type { SchemaFactory } from "./schema.js";
import { TokenFailure, TokenManager } from "./token-manager.js";
import { buildUrl, type ParamValue, type QueryValue } from "./url.js";

export interface RequestOptions {
  /** Only for operations that declare an Idempotency-Key header. Generated when omitted. */
  idempotencyKey?: string;
  /** Per attempt; overrides the client setting. The client's totalTimeoutMs still applies. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Applied last, so they override anything the SDK sets. */
  headers?: Record<string, string>;
}

/** What a generated service method knows about its operation. */
export interface RequestDescriptor {
  operationId: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  pathParams?: Record<string, ParamValue>;
  query?: Record<string, QueryValue>;
  headers?: Record<string, ParamValue | null | undefined>;
  body?: unknown;
  /** OR of ANDs; [] means public. */
  security: string[][];
  /** "never" operations are not retried; "with-key" ones send an Idempotency-Key. */
  idempotent: "always" | "with-key" | "never";
  successStatus: number;
  /** Absent for operations that return no content. */
  responseSchema?: SchemaFactory;
}

const SNIPPET_LENGTH = 200;
const SENSITIVE_HEADER = /authorization|cookie|key|token|secret/i;

/** Everything about one call that stays the same across its attempts. */
interface Call {
  descriptor: RequestDescriptor;
  url: string;
  headers: Headers;
  overrides: [string, string][];
  body: string | undefined;
  security: ResolvedScheme[];
  idempotencyKey: string | undefined;
  signal: AbortSignal | undefined;
  timeoutMs: number;
  startedAt: number;
  deadline: number;
  /** Request values that must not appear in errors, even if the server echoes them. */
  sensitive: string[];
  emit: Emit;
}

/** A failed attempt, with what the retry loop needs to decide what happens next. */
interface Failure {
  error: SDKError;
  reason: string;
  retryAfterMs?: number;
  /** Set when the server rejected a managed OAuth token that can be refreshed. */
  rejectedTokens?: [TokenManager, string][];
}

class AttemptFailed {
  constructor(readonly failure: Failure) {}
}

export class HttpClient {
  readonly #settings: ReturnType<typeof resolveConfig>;
  readonly #config: ClientConfig;
  readonly #clock: Clock;
  readonly #fetch: typeof fetch;
  // Private fields keep credentials out of console.log(client).
  readonly #credentials: Map<string, ResolvedScheme>;
  readonly #tokens = new Map<ResolvedScheme, TokenManager>();
  readonly #redactor = new Redactor();

  constructor(config: ClientConfig, defaults: { baseUrl: string; securitySchemes?: Record<string, SecurityScheme> }) {
    this.#settings = resolveConfig(config, defaults);
    this.#config = config;
    this.#clock = config.clock ?? systemClock;
    this.#fetch = config.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#credentials = resolveCredentials(defaults.securitySchemes ?? {}, config.auth ?? {}, this.#settings.baseUrl);

    for (const scheme of this.#credentials.values()) {
      if (scheme.type === "apiKey") this.#redactor.add(scheme.apiKey);
      if (scheme.type === "bearer") this.#redactor.add(scheme.token);
      if (scheme.type !== "oauth2ClientCredentials") continue;
      this.#redactor.add(scheme.clientSecret);
      this.#tokens.set(
        scheme,
        new TokenManager({
          credentials: scheme,
          fetch: this.#fetch,
          clock: this.#clock,
          timeoutMs: this.#settings.timeoutMs,
          onToken: (token) => this.#redactor.addRotating(token),
        }),
      );
    }
  }

  async request<T>(descriptor: RequestDescriptor, options: RequestOptions = {}): Promise<T> {
    // Everything that can be rejected without sending is checked first.
    const emit = createEmitter(this.#config.onEvent, this.#clock, crypto.randomUUID());
    const call = this.#prepare(descriptor, options, emit);
    call.signal?.throwIfAborted();

    emit({ type: "request.start", operationId: descriptor.operationId });
    let ok = false;
    try {
      const result = await this.#run<T>(call);
      ok = true;
      return result;
    } finally {
      emit({ type: "request.end", ok, durationMs: Math.round(this.#clock.now() - call.startedAt) });
    }
  }

  #prepare(descriptor: RequestDescriptor, options: RequestOptions, emit: Emit): Call {
    const { operationId } = descriptor;
    const timeoutMs = options.timeoutMs === undefined ? this.#settings.timeoutMs : checkTimeout("timeoutMs", options.timeoutMs);
    const security = selectSecurity(operationId, descriptor.security, this.#credentials);

    let idempotencyKey = options.idempotencyKey;
    if (idempotencyKey !== undefined) {
      if (descriptor.idempotent !== "with-key") {
        throw new ConfigurationError(
          `${operationId} does not declare an Idempotency-Key header, so idempotencyKey would have no effect. Remove it.`,
        );
      }
      if (!isHeaderSafe(idempotencyKey) || idempotencyKey.length > 255) {
        throw new ConfigurationError("idempotencyKey must be 1 to 255 printable ASCII characters");
      }
    } else if (descriptor.idempotent === "with-key") {
      idempotencyKey = crypto.randomUUID();
    }

    const headers = new Headers({ accept: "application/json" });
    const setHeader = (target: Headers, name: string, value: string) => {
      try {
        target.set(name, value);
      } catch {
        // The native message quotes the value.
        throw new ConfigurationError(`${operationId}: the value for header "${name}" cannot be sent`);
      }
    };
    for (const [name, value] of Object.entries(descriptor.headers ?? {})) {
      if (value !== undefined && value !== null) setHeader(headers, name, String(value));
    }
    if (idempotencyKey !== undefined) headers.set("idempotency-key", idempotencyKey);
    let body: string | undefined;
    if (descriptor.body !== undefined) {
      headers.set("content-type", "application/json");
      try {
        body = JSON.stringify(descriptor.body);
      } catch {
        // The native message can name the caller's properties.
        throw new ConfigurationError(`${operationId}: the request body cannot be serialized to JSON (BigInt or circular value?)`);
      }
    }
    const overrides = Object.entries(options.headers ?? {});
    for (const [name, value] of overrides) setHeader(new Headers(), name, value);
    // An override is what actually goes on the wire, so report that key.
    const overriddenKey = overrides.find(([name]) => name.toLowerCase() === "idempotency-key")?.[1];
    if (overriddenKey !== undefined) idempotencyKey = overriddenKey;

    const query = { ...descriptor.query };
    for (const scheme of security) {
      if (scheme.type === "apiKey" && scheme.in === "query") query[scheme.name] = scheme.apiKey;
    }

    const startedAt = this.#clock.now();
    return {
      descriptor,
      url: buildUrl(this.#settings.baseUrl, descriptor.path, descriptor.pathParams, query),
      headers,
      overrides,
      body,
      security,
      idempotencyKey,
      signal: options.signal,
      timeoutMs,
      startedAt,
      deadline: startedAt + this.#settings.totalTimeoutMs,
      sensitive: [
        ...(body === undefined ? [] : [body, ...leafValues(descriptor.body)]),
        ...overrides.filter(([name]) => SENSITIVE_HEADER.test(name)).map(([, value]) => value),
      ],
      emit,
    };
  }

  /** Attempts until success, a final failure, or the deadline. */
  async #run<T>(call: Call): Promise<T> {
    const { emit } = call;
    const { retry } = this.#settings;
    let retries = 0;
    let refreshed = false;

    for (let attempt = 1; ; attempt++) {
      emit({ type: "attempt.start", attempt });
      const outcome = await this.#attempt<T>(call, attempt).catch((thrown: unknown) => {
        if (thrown instanceof AttemptFailed) return thrown;
        // The caller's own abort reason, passed through unchanged.
        emit({ type: "attempt.end", attempt, error: call.signal?.aborted ? "AbortError" : "Error" });
        throw thrown;
      });
      if (!(outcome instanceof AttemptFailed)) {
        emit({ type: "attempt.end", attempt, status: outcome.status });
        // A validation error thrown here is final, not a failed attempt.
        return outcome.value();
      }

      const { failure } = outcome;
      const { error } = failure;
      const status = error.context?.statusCode;
      emit({ type: "attempt.end", attempt, error: error.name, ...(status === undefined ? {} : { status }) });

      // A rejected token was refused before any work was done: refresh and repeat once,
      // whatever the method, without using up a retry.
      if (failure.rejectedTokens && !refreshed && this.#clock.now() < call.deadline) {
        refreshed = true;
        for (const [manager, token] of failure.rejectedTokens) manager.invalidate(token);
        emit({ type: "retry.scheduled", attempt, delayMs: 0, reason: "token_refresh" });
        continue;
      }

      if (!error.context?.retryable || retries >= retry.maxRetries) throw error;
      retries++;
      const delayMs = Math.max(backoffDelayMs(retries, retry, this.#config.random ?? Math.random), failure.retryAfterMs ?? 0);
      // Waiting past the deadline would only delay the same error.
      if (this.#clock.now() + delayMs >= call.deadline) throw error;
      emit({ type: "retry.scheduled", attempt, delayMs, reason: failure.reason });
      await sleep(this.#clock, delayMs, call.signal);
    }
  }

  /**
   * One request. Resolves with a deferred result so that response validation, which is not
   * part of the network attempt, runs after attempt.end.
   */
  async #attempt<T>(call: Call, attempt: number): Promise<{ status: number; value: () => T }> {
    const { descriptor, signal } = call;
    const headers = new Headers(call.headers);
    const tokens: [TokenManager, string][] = [];

    for (const scheme of call.security) {
      if (scheme.type === "apiKey" && scheme.in === "header") headers.set(scheme.name, scheme.apiKey);
      if (scheme.type === "bearer") headers.set("authorization", `Bearer ${scheme.token}`);
      if (scheme.type !== "oauth2ClientCredentials") continue;
      const manager = this.#tokens.get(scheme)!;
      const token = await this.#waitForToken(call, attempt, manager);
      headers.set("authorization", `Bearer ${token}`);
      tokens.push([manager, token]);
    }
    for (const [name, value] of call.overrides) headers.set(name, value);

    const remaining = call.deadline - this.#clock.now();
    if (remaining <= 0) throw this.#timeout(call, attempt, "total");
    const scope = remaining <= call.timeoutMs ? "total" : "attempt";
    const timeout = new AbortController();
    const timer = this.#clock.setTimeout(() => timeout.abort(), Math.min(call.timeoutMs, remaining));
    const init: RequestInit = {
      method: descriptor.method,
      headers,
      // A redirect would carry the API key to wherever it points; surface it as an error instead.
      redirect: "manual",
      signal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
    };
    if (call.body !== undefined) init.body = call.body;

    let response: Response | undefined;
    try {
      signal?.throwIfAborted();
      response = await this.#fetch(call.url, init);
      const context = this.#context(call, attempt, response);

      if (!response.ok) {
        // The status is already known, so a broken error body does not change the outcome.
        const text = await response.text().catch(() => "");
        signal?.throwIfAborted();
        throw this.#apiFailure(call, response, text, context, tokens, headers);
      }

      if (!descriptor.responseSchema) {
        await response.body?.cancel();
        return { status: response.status, value: () => undefined as T };
      }
      const contentType = response.headers.get("content-type") ?? "";
      if (!isJson(contentType)) {
        await response.body?.cancel();
        throw new AttemptFailed({
          reason: "unexpected_content_type",
          error: new ResponseValidationError(
            "unexpected_content_type",
            this.#redactor.scrub(
              `${descriptor.operationId}: expected a JSON response, got content type "${contentType || "(none)"}"`,
              call.sensitive,
            ),
            context,
          ),
        });
      }
      const text = await response.text();
      return { status: response.status, value: () => this.#parse<T>(call, text, context) };
    } catch (thrown) {
      if (thrown instanceof AttemptFailed) throw thrown;
      if (signal?.aborted) throw signal.reason;
      if (timeout.signal.aborted) throw this.#timeout(call, attempt, scope, response);
      throw this.#networkFailure(call, attempt, thrown, response);
    } finally {
      this.#clock.clearTimeout(timer);
    }
  }

  async #waitForToken(call: Call, attempt: number, manager: TokenManager): Promise<string> {
    const outOfTime = Symbol("out of time");
    try {
      return await waitFor(manager.getToken(call.emit), {
        clock: this.#clock,
        ms: Math.max(0, call.deadline - this.#clock.now()),
        onTimeout: () => outOfTime,
        signal: call.signal,
      });
    } catch (thrown) {
      if (call.signal?.aborted) throw call.signal.reason;
      if (thrown === outOfTime) throw this.#timeout(call, attempt, "total");
      if (!(thrown instanceof TokenFailure)) throw thrown;
      throw this.#tokenFailure(call, attempt, thrown);
    }
  }

  #context(call: Call, attempt: number, response?: Response): ErrorContext {
    const context: ErrorContext = {
      operationId: call.descriptor.operationId,
      method: call.descriptor.method,
      path: call.descriptor.path,
      attempt,
      durationMs: Math.round(this.#clock.now() - call.startedAt),
      retryable: false,
    };
    if (call.idempotencyKey !== undefined) context.idempotencyKey = call.idempotencyKey;
    if (response) {
      context.statusCode = response.status;
      const requestId = response.headers.get("x-request-id");
      if (requestId) context.requestId = requestId;
    }
    return context;
  }

  /** Retrying needs both a transient failure and an operation that is safe to repeat. */
  #retryable(call: Call, transient: boolean): boolean {
    return transient && call.descriptor.idempotent !== "never";
  }

  /** `response` is present when the headers arrived and the body then stalled. */
  #timeout(call: Call, attempt: number, scope: "attempt" | "total", response?: Response): AttemptFailed {
    const context = this.#context(call, attempt, response);
    context.retryable = this.#retryable(call, scope === "attempt");
    const message =
      scope === "total"
        ? `${call.descriptor.operationId}: the call exceeded its overall deadline`
        : `${call.descriptor.operationId}: attempt ${attempt} timed out after ${call.timeoutMs} ms`;
    return new AttemptFailed({ reason: "timeout", error: new TimeoutError(message, context, scope) });
  }

  #networkFailure(call: Call, attempt: number, thrown: unknown, response: Response | undefined): AttemptFailed {
    const { cause, code } = this.#describeCause(thrown, call.sensitive);
    const context = this.#context(call, attempt, response);
    context.cause = cause;
    context.retryable = this.#retryable(call, !isDnsFailure(code));
    const what = response ? "the response body was interrupted" : "network error";
    const message = `${call.descriptor.operationId}: ${what}${code ? ` (${code})` : ""}`;
    return new AttemptFailed({ reason: "network_error", error: new NetworkError(message, context, code) });
  }

  /** A scrubbed copy of a fetch error: the original can quote URLs, which may hold an API key. */
  #describeCause(thrown: unknown, sensitive: string[] = []): { cause: Error; code: string | undefined } {
    const root = ((thrown as { cause?: unknown } | null)?.cause ?? thrown) as { name?: unknown; message?: unknown; code?: unknown } | null;
    const code = typeof root?.code === "string" ? root.code : undefined;
    const cause = new Error(this.#redactor.scrub(String(root?.message || code || "unknown error"), sensitive));
    cause.name = String(root?.name ?? "Error");
    return { cause: code ? Object.assign(cause, { code }) : cause, code };
  }

  #apiFailure(
    call: Call,
    response: Response,
    text: string,
    context: ErrorContext,
    tokens: [TokenManager, string][],
    sent: Headers,
  ): AttemptFailed {
    const { status } = response;
    const scrub = (value: string) => this.#redactor.scrub(value, call.sensitive);
    context.retryable = this.#retryable(call, RETRYABLE_STATUSES.has(status));

    const envelope = parseEnvelope(text);
    let body: ApiErrorBody | undefined;
    if (envelope) {
      // Only the documented fields are kept.
      body = { error: { type: scrub(envelope.error.type), message: scrub(envelope.error.message) } };
      if (typeof envelope.error.requestId === "string") body.error.requestId = scrub(envelope.error.requestId);
    } else if (text) {
      // Scrub before truncating, so that half a secret cannot survive at the cut.
      context.bodySnippet = scrub(text).slice(0, SNIPPET_LENGTH);
    }

    const redirect = status >= 300 && status < 400 ? " Redirects are not followed; check baseUrl." : "";
    const detail = body ? ` ${body.error.type}: ${body.error.message}` : "";
    const retryAfterMs = status === 429 ? parseRetryAfterMs(response.headers.get("retry-after"), this.#clock.epochMs()) : undefined;
    const failure: Failure = {
      reason: `http_${status}`,
      error: createApiError(
        `${context.operationId} failed with HTTP ${status}.${detail}${redirect}`,
        status,
        body,
        context,
        retryAfterMs,
      ),
    };
    if (retryAfterMs !== undefined) failure.retryAfterMs = retryAfterMs;
    // Refresh only if the managed token is what was actually sent (the caller may override it).
    const used = tokens.filter(([, token]) => sent.get("authorization") === `Bearer ${token}`);
    if (status === 401 && used.length > 0) failure.rejectedTokens = used;
    return new AttemptFailed(failure);
  }

  #tokenFailure(call: Call, attempt: number, failure: TokenFailure): AttemptFailed {
    const { status, requestId, retryAfter } = failure.details;
    const context = this.#context(call, attempt);
    if (status !== undefined) context.statusCode = status;
    if (requestId !== undefined) context.requestId = requestId;
    const message = `${call.descriptor.operationId}: ${failure.message}`;
    let error: SDKError;
    let reason = `token_${failure.kind}`;
    let retryAfterMs: number | undefined;

    if (failure.kind === "timeout") {
      context.retryable = this.#retryable(call, true);
      error = new TimeoutError(message, context, "attempt");
    } else if (failure.kind === "network") {
      const { cause, code } = this.#describeCause(failure.details.cause);
      context.cause = cause;
      context.retryable = this.#retryable(call, !isDnsFailure(code));
      error = new NetworkError(`${message}${code ? ` (${code})` : ""}`, context, code);
    } else if (failure.kind === "invalid_response" || status === 400 || status === 401) {
      error = new AuthenticationError(message, status ?? 401, undefined, context);
    } else {
      context.retryable = this.#retryable(call, RETRYABLE_STATUSES.has(status!));
      if (status === 429) retryAfterMs = parseRetryAfterMs(retryAfter ?? null, this.#clock.epochMs());
      error = createApiError(message, status!, undefined, context, retryAfterMs);
      reason = `token_http_${status}`;
    }
    return new AttemptFailed({ error, reason, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });
  }

  #parse<T>(call: Call, text: string, context: ErrorContext): T {
    const { operationId, responseSchema } = call.descriptor;
    const { validation } = this.#settings;
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      // The parser's own message quotes the body, so it is deliberately not kept as the cause.
      throw new ResponseValidationError("invalid_json", `${operationId}: response body is not valid JSON`, context);
    }
    if (validation === "off") return body as T;

    const result = responseSchema!(validation).safeParse(body);
    call.emit({ type: "response.validated", ok: result.success });
    if (result.success) return result.data as T;
    const issues = result.error.issues.map((issue) => ({
      path: this.#redactor.scrub(issue.path.map(String).join(".")),
      message: this.#redactor.scrub(issue.message),
    }));
    const summary = issues
      .slice(0, 3)
      .map((issue) => `${issue.path || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new ResponseValidationError("schema_mismatch", `${operationId}: response does not match the schema (${summary})`, {
      ...context,
      issues,
    });
  }
}

function isJson(contentType: string): boolean {
  const mime = contentType.split(";")[0]!.trim().toLowerCase();
  return mime === "application/json" || mime.endsWith("+json");
}

function parseEnvelope(text: string): ApiErrorBody | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const error = (value as { error?: unknown } | null)?.error as Partial<ApiErrorBody["error"]> | undefined;
  return typeof error?.type === "string" && typeof error.message === "string" ? (value as ApiErrorBody) : undefined;
}
