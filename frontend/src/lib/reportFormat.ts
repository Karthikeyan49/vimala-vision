import { formatDate, formatDateTime, formatPeriod, humanise, inr } from "@/lib/mptv";
import type { FieldType, ReportColumn, ReportRow } from "@/types/reporting";

/**
 * How a report cell is rendered, decided by the column's declared type.
 *
 * The engine tells every response what each column is (`{key, label, type}`), so
 * one renderer serves forty reports. The alternative — a component per report —
 * is what produced the drift the owner is complaining about, where the same
 * figure is formatted three different ways on three screens.
 */

/**
 * Buckets carry a leading sort digit: '0 Under 4h', '2 1-3 days'.
 *
 * MySQL sorts CASE output as text, so an ageing report without the prefix comes
 * back "0-4 h, 1-3 days, 4-24 h" — alphabetical, and visibly wrong to anyone
 * reading it. The prefix fixes the order at the database and this strips it at
 * the last possible moment, so exactly one place in the stack knows about it.
 *
 * Deliberately narrow: a single digit, one space, then a non-digit. A customer
 * called "5 Star Cable" keeps its name because the character after the space is
 * a letter... and "5 Star" would in fact match. Hence the second guard: only
 * text produced by a bucket column is passed through here at all.
 */
const BUCKET_PREFIX = /^[0-9] (?=\S)/;

export function stripBucketPrefix(value: string): string {
  return value.replace(BUCKET_PREFIX, "");
}

/** Column keys whose values are ordering-prefixed buckets. */
const BUCKET_KEYS = new Set([
  "age_bucket", "sla_state", "ageing_bucket", "tenure_band",
  "size_band", "maintenance_state", "stock_state",
]);

/** The text to show in a cell. Never returns an empty string — an em dash instead. */
export function formatCell(
  value: string | number | boolean | null | undefined,
  type: FieldType | "hours",
  key?: string,
): string {
  if (value === null || value === undefined || value === "") return "—";

  switch (type) {
    case "money":
      return inr(Number(value));
    case "percent":
      return `${Number(value).toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`;
    case "hours":
      return `${Number(value).toLocaleString("en-IN", { maximumFractionDigits: 1 })} h`;
    case "number":
      return Number(value).toLocaleString("en-IN", { maximumFractionDigits: 2 });
    case "date":
      // A 'YYYY-MM' period is stored as text but arrives typed as a date on some
      // columns; formatDate would render it as the 1st of the month, which reads
      // as a precision the figure does not have.
      return /^\d{4}-\d{2}$/.test(String(value)) ? formatPeriod(String(value)) : formatDate(String(value));
    case "datetime":
      return formatDateTime(String(value));
    case "bool":
      return value ? "Yes" : "No";
    case "enum":
      return humanise(String(value));
    default: {
      const s = String(value);
      if (/^\d{4}-\d{2}$/.test(s)) return formatPeriod(s);
      return key && BUCKET_KEYS.has(key) ? stripBucketPrefix(s) : s;
    }
  }
}

/** Numbers right-align so their digits line up; everything else reads left. */
export function isNumericType(type: FieldType | "hours"): boolean {
  return type === "number" || type === "money" || type === "percent" || type === "hours";
}

/**
 * The value an export writes.
 *
 * Plain, unformatted and unlocalised: a CSV cell holding 1234.5 can be summed in
 * Excel and one holding "₹1,234.50" cannot. Only dates and buckets are
 * normalised, because their raw form is genuinely less usable.
 */
export function exportCell(
  value: string | number | boolean | null | undefined,
  type: FieldType | "hours",
  key?: string,
): string | number {
  if (value === null || value === undefined) return "";
  if (isNumericType(type)) return Number(value);
  if (type === "bool") return value ? "Yes" : "No";
  const s = String(value);
  return key && BUCKET_KEYS.has(key) ? stripBucketPrefix(s) : s;
}

/**
 * A chart-ready copy of a series.
 *
 * recharts wants one flat object per point with numeric values; the engine
 * returns the group column as the first entry and the measures after it. The
 * first column is therefore the x-axis by construction — no per-chart config.
 */
export function toChartData(columns: ReportColumn[], rows: ReportRow[]): Array<Record<string, string | number>> {
  const [x, ...measures] = columns;
  if (!x) return [];
  return rows.map((r) => {
    const point: Record<string, string | number> = {
      __x: formatCell(r[x.key], x.type, x.key),
    };
    for (const m of measures) {
      const v = r[m.key];
      point[m.key] = v === null || v === undefined ? 0 : Number(v);
    }
    return point;
  });
}
