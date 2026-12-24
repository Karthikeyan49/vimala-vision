import { humanise } from "@/lib/format";

/** Mode of payment as people write it: "UPI", "Bank", "Cash". */
export const modeWord = (method: string | null | undefined): string => (method?.toLowerCase() === "upi" ? "UPI" : humanise(method));

/** "2026-12" → "December 2026". */
export const monthWord = (ym: string): string =>
  /^\d{4}-\d{2}$/.test(ym) ? new Date(`${ym}-01T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" }) : ym;

/** A note the server wrote as a code ("rate_difference") becomes words; anything a person typed stays as it is. */
export const plainNote = (text: string | null | undefined): string => (text && /^[a-z]+(_[a-z]+)+$/.test(text) ? humanise(text) : text ?? "");
