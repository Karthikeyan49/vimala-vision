import type { SerialCheckPayload } from "@/types/mptv/serviceCases";

/** What the desk answered at one turn: ticked "same", or typed what is on the box. */
export interface SerialCheckValue {
  same: boolean;
  serial: string;
}

export const EMPTY_SERIAL_CHECK: SerialCheckValue = { same: false, serial: "" };

/** Why this answer cannot be saved yet, or null when it can. */
export function serialCheckError(value: SerialCheckValue, expected: string | null | undefined): string | null {
  if (value.same && (expected ?? "").trim()) return null;
  if (!value.serial.trim()) {
    return (expected ?? "").trim()
      ? "Tick \"same serial\" or type the serial on the box"
      : "Type the serial on the box";
  }
  return null;
}

/** The answer as the API takes it. */
export function serialCheckPayload(value: SerialCheckValue, expected: string | null | undefined): SerialCheckPayload {
  return value.same && (expected ?? "").trim()
    ? { serial_matches: true }
    : { serial_matches: false, serial_no: value.serial.trim() };
}
