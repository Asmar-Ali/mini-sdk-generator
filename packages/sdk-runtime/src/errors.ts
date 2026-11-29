export interface ValidationIssue {
  path: string;
  message: string;
}

/**
 * Everything here is safe to log: it never holds credentials, request bodies,
 * resolved URLs or raw values from a response that failed validation.
 */
export interface ErrorContext {
  operationId: string;
  method: string;
  /** The path template, e.g. /v1/payments/{id}. Never the resolved path. */
  path: string;
  statusCode?: number;
  /** From the X-Request-Id response header. */
  requestId?: string;
  /** The attempt that produced this error, starting at 1. */
  attempt: number;
  /** Since the call started, including earlier attempts and backoff. */
  durationMs: number;
  /** True when repeating this call is safe and could succeed, even if the SDK has stopped trying. */
  retryable: boolean;
  /** Pass it back as options.idempotencyKey to repeat the call without repeating its effect. */
  idempotencyKey?: string;
  /** schema_mismatch only. Paths and messages, never raw values. */
  issues?: ValidationIssue[];
  /** The start of a non-2xx body that was not an error envelope, with secrets removed. */
  bodySnippet?: string;
  cause?: unknown;
}

export class SDKError extends Error {
  readonly context: ErrorContext | undefined;

  constructor(message: string, context?: ErrorContext) {
    super(message, context?.cause === undefined ? undefined : { cause: context.cause });
    this.name = new.target.name;
    this.context = context;
  }
}

/** Bad config, bad caller input or missing credentials; thrown before anything is sent. */
export class ConfigurationError extends SDKError {}

/** DNS failure, connection refused or reset, or an interrupted body. */
export class NetworkError extends SDKError {
  declare readonly context: ErrorContext;
  /** The underlying system code, such as ECONNREFUSED, when there is one. */
  readonly code: string | undefined;

  constructor(message: string, context: ErrorContext, code?: string) {
    super(message, context);
    this.code = code;
  }
}

export class TimeoutError extends NetworkError {
  constructor(
    message: string,
    context: ErrorContext,
    /** "attempt": one request was too slow. "total": the whole call ran out of time. */
    readonly scope: "attempt" | "total",
  ) {
    super(message, context);
  }
}

export type ResponseValidationKind = "invalid_json" | "unexpected_content_type" | "schema_mismatch";

export class ResponseValidationError extends SDKError {
  declare readonly context: ErrorContext;

  constructor(
    readonly kind: ResponseValidationKind,
    message: string,
    context: ErrorContext,
  ) {
    super(message, context);
  }
}

export interface ApiErrorBody {
  error: { type: string; message: string; requestId?: string };
}

/** Any non-2xx response. */
export class ApiError extends SDKError {
  declare readonly context: ErrorContext;

  constructor(
    message: string,
    readonly statusCode: number,
    /** The parsed error envelope, if the response had one. */
    readonly body: ApiErrorBody | undefined,
    context: ErrorContext,
  ) {
    super(message, context);
  }
}

export class AuthenticationError extends ApiError {}
export class AuthorizationError extends ApiError {}
export class NotFoundError extends ApiError {}
export class ConflictError extends ApiError {}
export class ServerError extends ApiError {}

export class RateLimitError extends ApiError {
  constructor(
    message: string,
    statusCode: number,
    body: ApiErrorBody | undefined,
    context: ErrorContext,
    /** From Retry-After, when the header was present and valid. */
    readonly retryAfterMs?: number,
  ) {
    super(message, statusCode, body, context);
  }
}

export function createApiError(
  message: string,
  status: number,
  body: ApiErrorBody | undefined,
  context: ErrorContext,
  retryAfterMs?: number,
): ApiError {
  if (status === 429) return new RateLimitError(message, status, body, context, retryAfterMs);
  const ErrorClass =
    status === 401 ? AuthenticationError
    : status === 403 ? AuthorizationError
    : status === 404 ? NotFoundError
    : status === 409 ? ConflictError
    : status >= 500 ? ServerError
    : ApiError;
  return new ErrorClass(message, status, body, context);
}
