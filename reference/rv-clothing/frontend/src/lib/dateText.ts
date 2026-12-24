import { todayIso } from "@/lib/format";

/*
 * Dates are typed and shown one way everywhere: 24-12-2026 (day first), as in every list and print.
 * The browser's own date box follows the computer's language, so many people saw 12/24/2026 on a form and
 * 24-12-2026 in the list beside it.
 */

const p2 = (n: number) => String(n).padStart(2, "0");

/** "2026-12-24" → "24-12-2026". Anything else gives "". */
export function isoToText(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : "";
}

function make(y: number, m: number, d: number): string | null {
  const x = new Date(y, m - 1, d);
  return y >= 1900 && y <= 2200 && x.getMonth() === m - 1 && x.getDate() === d ? `${y}-${p2(m)}-${p2(d)}` : null;
}

/** A finished date while typing: 24-12-2026, 24.12.2026, 24/12/2026, 24122026 or 2026-12-24. Null until all of it is there. */
export function completeDate(text: string): string | null {
  const t = text.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) return make(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[./\-\s](\d{1,2})[./\-\s](\d{4})$/.exec(t) ?? /^(\d{2})(\d{2})(\d{4})$/.exec(t);
  return m ? make(+m[3], +m[2], +m[1]) : null;
}

/** On leaving the box the short forms count too: "24.12" or "2412" is this year, "24.12.26" and "241226" are 2026. */
export function looseDate(text: string): string | null {
  const full = completeDate(text);
  if (full) return full;
  const t = text.trim();
  let m = /^(\d{1,2})[./\-\s](\d{1,2})[./\-\s](\d{2})$/.exec(t) ?? /^(\d{2})(\d{2})(\d{2})$/.exec(t);
  if (m) return make(2000 + +m[3], +m[2], +m[1]);
  m = /^(\d{1,2})[./\-\s](\d{1,2})$/.exec(t) ?? /^(\d{2})(\d{2})$/.exec(t);
  return m ? make(+todayIso().slice(0, 4), +m[2], +m[1]) : null;
}

/** The weeks of a month, Monday first, as ISO dates (the days before and after the month included). */
export function monthWeeks(ym: string): string[][] {
  const [y, m] = ym.split("-").map(Number);
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const days = new Date(y, m, 0).getDate();
  return Array.from({ length: Math.ceil((lead + days) / 7) }, (_, w) => Array.from({ length: 7 }, (_, d) => {
    const x = new Date(y, m - 1, 1 - lead + w * 7 + d);
    return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}`;
  }));
}

/** "2026-12" moved by months. */
export function shiftMonth(ym: string, by: number): string {
  const [y, m] = ym.split("-").map(Number);
  const x = new Date(y, m - 1 + by, 1);
  return `${x.getFullYear()}-${p2(x.getMonth() + 1)}`;
}
