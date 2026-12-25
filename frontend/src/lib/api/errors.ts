import { ApiError } from "@/lib/api/client";

/** `{ field: "message" }`: one message per field, ready for inline display. */
export type FieldErrors = Record<string, string>;

export const isApiError = (error: unknown): error is ApiError => error instanceof ApiError;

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
