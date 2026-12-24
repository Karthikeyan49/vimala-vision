/**
 * Every failed API call becomes an `ApiError`.
 *
 * The PHP envelope carries a machine-readable `code` on every error
 * (`{ success:false, message, code, errors? }`), so a screen can tell a
 * validation error from a permission error from a conflict without parsing
 * sentences (architecture doc §32). A network failure — no response at all —
 * is `network_error`, status 0.
 *
 * Raw server text is never shown for a 5xx: in local mode PHP puts the
 * exception message in the envelope, and a SQL error is not something the
 * counter should read. It is kept on `detail` for the console.
 */

export type KnownApiErrorCode =
  | "bad_request"
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "method_not_allowed"
  | "conflict"
  | "invalid_state"
  | "business_rule"
  | "validation_error"
  | "idempotency_key_reused"
  | "request_in_progress"
  | "payload_too_large"
  | "unsupported_media_type"
  | "rate_limited"
  | "server_error"
  | "unavailable"
  | "network_error"
  | "error";

/** Known codes, plus any new one a module's controller introduces. */
export type ApiErrorCode = KnownApiErrorCode | (string & {});

/** `{ field: "message" }` — one message per field, ready for inline display. */
export type FieldErrors = Record<string, string>;

const CODE_BY_STATUS: Record<number, KnownApiErrorCode> = {
  400: "bad_request",
  401: "unauthenticated",
  403: "forbidden",
  404: "not_found",
  405: "method_not_allowed",
  409: "conflict",
  413: "payload_too_large",
  415: "unsupported_media_type",
  422: "validation_error",
  429: "rate_limited",
  500: "server_error",
  502: "unavailable",
  503: "unavailable",
  504: "unavailable",
};

export const DEFAULT_ERROR_MESSAGES: Record<KnownApiErrorCode, string> = {
  bad_request: "The request was not accepted. Check the details and try again.",
  unauthenticated: "Your session has expired. Please sign in again.",
  forbidden: "You do not have permission to do this.",
  not_found: "That record could not be found.",
  method_not_allowed: "That action is not available.",
  conflict: "This record changed while you were working on it. Reload and try again.",
  invalid_state: "This action is not allowed at the record's current stage.",
  business_rule: "This action breaks a shop rule.",
  validation_error: "Please check the highlighted fields.",
  idempotency_key_reused: "This action was already submitted with different details. Start it again.",
  request_in_progress: "This is already being processed. Please wait a moment.",
  payload_too_large: "The file is too large.",
  unsupported_media_type: "That file type is not accepted.",
  rate_limited: "Too many attempts. Please wait a minute and try again.",
  server_error: "Something went wrong on the server. Please try again.",
  unavailable: "The server is not responding. Please try again shortly.",
  network_error: "Cannot reach the server. Check the connection and try again.",
  error: "The request failed. Please try again.",
};

function defaultMessage(code: ApiErrorCode): string {
  return (DEFAULT_ERROR_MESSAGES as Record<string, string>)[code] ?? DEFAULT_ERROR_MESSAGES.error;
}

/** `{ a: "x" }` and `{ a: ["x", "y"] }` both become `{ a: "x" }`. */
export function normaliseFieldErrors(raw: unknown): FieldErrors {
  const out: FieldErrors = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [field, value] of Object.entries(raw as Record<string, unknown>)) {
    const first = Array.isArray(value) ? value.find((v) => typeof v === "string" && v.trim()) : value;
    if (typeof first === "string" && first.trim()) out[field] = first.trim();
  }
  return out;
}

export class ApiError extends Error {
  /** HTTP status; 0 when no response arrived. */
  readonly status: number;
  readonly code: ApiErrorCode;
  /** Field-level messages from a 422 — `{}` otherwise. */
  readonly errors: FieldErrors;
  /** The server's own message, kept for logs even when a friendlier one is shown. */
  readonly detail?: string;
  /** The envelope's `errors` as sent, for codes that carry more than field messages (e.g. `device_limit`). */
  readonly raw?: unknown;

  constructor(init: { status: number; code: ApiErrorCode; message?: string; errors?: unknown; detail?: string; raw?: unknown }) {
    super(init.message || defaultMessage(init.code));
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.errors = normaliseFieldErrors(init.errors);
    this.detail = init.detail;
    this.raw = init.raw;
  }

  get isNetworkError(): boolean {
    return this.code === "network_error";
  }

  get isValidation(): boolean {
    return this.code === "validation_error";
  }
}

/** Build the error for a non-2xx response from its (possibly missing) JSON body. */
export function apiErrorFromResponse(status: number, body: unknown): ApiError {
  const obj = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const code: ApiErrorCode =
    typeof obj.code === "string" && obj.code.trim()
      ? obj.code.trim()
      : CODE_BY_STATUS[status] ?? (status >= 500 ? "server_error" : "error");
  const serverMessage = typeof obj.message === "string" ? obj.message.trim() : "";
  const errors = normaliseFieldErrors(obj.errors);

  let message: string;
  if (code === "server_error" || code === "unavailable" || status >= 500) {
    message = defaultMessage(code === "unavailable" ? "unavailable" : "server_error");
  } else if (code === "validation_error") {
    message = Object.values(errors)[0] || serverMessage || defaultMessage(code);
  } else {
    message = serverMessage || defaultMessage(code);
  }

  return new ApiError({ status, code, message, errors, detail: serverMessage || undefined, raw: obj.errors });
}

export function networkError(): ApiError {
  return new ApiError({ status: 0, code: "network_error" });
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** An aborted fetch — a superseded search, an unmounted screen. Never worth a toast. */
export function isAbortError(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { name?: unknown }).name === "AbortError";
}

/** What to put in a toast for any thrown value. */
export function errorMessage(error: unknown, fallback = "Something went wrong. Please try again."): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return fallback;
}

/** Field messages for inline display, from any thrown value. */
export function fieldErrorsOf(error: unknown): FieldErrors {
  return error instanceof ApiError ? error.errors : {};
}
