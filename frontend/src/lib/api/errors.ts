import { ApiError } from "@/lib/api/client";

/** `{ field: "message" }`: one message per field, ready for inline display. */
export type FieldErrors = Record<string, string>;

export const isApiError = (error: unknown): error is ApiError => error instanceof ApiError;

/**
 * The server read this save and said no. Sent again with the same key it would only repeat that answer, so what the
 * person corrects needs a new key. A lost connection or a busy server keeps its key: that save may have gone through.
 */
export const isRefusal = (error: unknown): boolean => isApiError(error) && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status);

export const isAbortError = (error: unknown): boolean =>
  !!error && typeof error === "object" && (error as { name?: unknown }).name === "AbortError";

/** What to put in a toast for any thrown value. */
export function errorMessage(error: unknown, fallback = "Something went wrong. Please try again."): string {
  if (error instanceof TypeError) return "Cannot reach the server. Check the connection and try again.";
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return fallback;
}

/** Field messages for inline display, from any thrown value. */
export const fieldErrorsOf = (error: unknown): FieldErrors => (error instanceof ApiError ? error.errors : {});
