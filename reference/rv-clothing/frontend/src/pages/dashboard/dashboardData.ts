import { addDaysIso, monthStartIso, parseDate, todayIso } from "@/lib/format";

/** What GET /dashboard sends. A part this person may not see is not in the answer at all. */
export interface Metric {
  key: string; label: string; value: number; previous?: number; format: "money" | "count"; open?: string | null; detail?: string; tone?: string;
  /** To collect: how many invoices, and what is to be paid to suppliers. */
  documents?: number; to_pay?: number; to_pay_open?: string;
}
export interface Alert { key?: string; tone: string; text: string; open?: string | null }
export interface Todo { key: string; group: string; label: string; count: number; late: boolean; first: string; open: string }
export interface Block<T> { rows: T[]; count: number; total: number; open: string; returns?: number }
export interface SalesSum { cash: number; upi: number; other_tenders: number; cash_refunds: number; counter: number; counter_bills: number; counter_returns: number; counter_net_sales: number; invoices: number; total: number }
export interface DashboardData {
  period: { from: string; to: string; prev_from: string; prev_to: string };
  metrics: Metric[];
  alerts: Alert[];
  todo?: Todo[];
  sales?: { current: SalesSum; previous: SalesSum };
  trend?: { day: string; counter: number; orders: number; bills: number; invoices: number }[];
  trend_open?: string | null;
  stock_totals?: { uom: string; q: number }[];
  // Only with the right to see reports. Null: not kept by school or channel, and such a filter is on.
  collected?: { value: number; previous: number; given_back: number; open: string; sources: { key: string; label: string; value: number; open: string }[] } | null;
  modes?: { mode: string; label: string; value: number }[] | null;
  by_location?: Block<{ name: string; value: number; documents: number; open: string }> | null;
  top_items?: Block<{ name: string; sku: string; uom: string; qty: number; value: number; open: string }>;
  by_school?: Block<{ id: number; name: string; value: number; open: string }>;
}

export type Period = "today" | "yesterday" | "week" | "month";
export const PERIODS: { value: Period; label: string }[] = [
  { value: "today", label: "Today" }, { value: "yesterday", label: "Yesterday" }, { value: "week", label: "Last 7 days" }, { value: "month", label: "This month" },
];

export function rangeOf(p: Period): [string, string] {
  const t = todayIso();
  const y = addDaysIso(t, -1)!;
  return p === "today" ? [t, t] : p === "yesterday" ? [y, y] : p === "week" ? [addDaysIso(t, -6)!, t] : [monthStartIso(), t];
}

/** The button that is lit for these dates; on the 1st "This month" and "Today" are the same day, and Today wins. */
export const periodOf = (from: string, to: string): Period | null =>
  PERIODS.find((p) => { const [a, b] = rangeOf(p.value); return a === from && b === to; })?.value ?? null;

const say = (iso: string, o: Intl.DateTimeFormatOptions) => parseDate(iso)?.toLocaleDateString("en-IN", o) ?? iso;
/** Thursday, 24 December 2026 */
export const longDay = (iso: string) => say(iso, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
/** 24 Dec */
export const shortDay = (iso: string) => say(iso, { day: "2-digit", month: "short" });
/** Thu */
export const weekDay = (iso: string) => say(iso, { weekday: "short" });

export function greeting(now = new Date()): string {
  const h = now.getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/** The axis of a chart: ₹0, ₹500, ₹20k, ₹1.5L. */
export function axisRupees(n: number): string {
  const v = Math.abs(n);
  const cut = (x: number) => String(Math.round(x * 100) / 100);
  return `${n < 0 ? "-" : ""}₹${v >= 100_000 ? `${cut(v / 100_000)}L` : v >= 1000 ? `${cut(v / 1000)}k` : cut(v)}`;
}

export const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : more}`;
