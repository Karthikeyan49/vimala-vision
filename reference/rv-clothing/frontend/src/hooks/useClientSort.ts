import { useMemo, useState } from "react";
import type { SortDir } from "@/types/common";

export type ClientSortValue = string | number | boolean | Date | null | undefined;

export interface UseClientSortOptions<T> {
  /** Initial active sort key. Pass `null` / omit to preserve incoming row order until a header is clicked. */
  defaultSort?: string | null;
  /** Direction used initially (when `defaultSort` is set) and when clicking a newly selected column. */
  defaultDir?: SortDir;
  /** Override starting sort key without changing the default sort column. */
  initialSort?: string | null;
  /** Override starting direction without changing the direction used for newly clicked columns. */
  initialDir?: SortDir;
  /** Extractors keyed by sortKey; falls back to `row[sortKey]` when a key is not mapped. */
  accessors?: Record<string, (row: T) => ClientSortValue>;
  /** Optional tie-breaker applied in the active direction when primary values match. */
  tieBreaker?: (row: T) => ClientSortValue;
}

const ISO_DATE_TIME_RE =
  /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?)?$/;
const NUMERIC_STRING_RE = /^-?\d+(?:\.\d+)?$/;

function isMissing(value: ClientSortValue): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "number") return Number.isNaN(value);
  if (value instanceof Date) return Number.isNaN(value.getTime());
  if (typeof value === "string") return value.trim() === "";
  return false;
}

function parseIsoTimestamp(raw: string): number | null {
  const m = ISO_DATE_TIME_RE.exec(raw.trim());
  if (!m) return null;
  const datePart = m[1];
  const timePart = m[2] ?? "00:00:00";
  const tzPart = m[3] ?? "Z";
  const ms = Date.parse(`${datePart}T${timePart}${tzPart}`);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Compare two non-missing values ascending.
 * Handles Dates, numbers, numeric strings, ISO date/datetime strings, booleans, and natural strings.
 */
function compareNonMissingAsc(a: ClientSortValue, b: ClientSortValue): number {
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() - b.getTime();
  }
  if (typeof a === "number" && typeof b === "number") {
    return a - b;
  }
  if (typeof a === "boolean" && typeof b === "boolean") {
    return Number(a) - Number(b);
  }

  const sa = a instanceof Date ? a.toISOString() : String(a).trim();
  const sb = b instanceof Date ? b.toISOString() : String(b).trim();

  const da = parseIsoTimestamp(sa);
  const db = parseIsoTimestamp(sb);
  if (da !== null && db !== null) {
    return da - db;
  }

  if (NUMERIC_STRING_RE.test(sa) && NUMERIC_STRING_RE.test(sb)) {
    const na = Number(sa);
    const nb = Number(sb);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  }

  return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: "base" });
}

/**
 * Pure comparator helper: sorts null / undefined / empty string / NaN / Invalid Date LAST
 * in BOTH ascending and descending order.
 */
export function compareClientValues(a: ClientSortValue, b: ClientSortValue, dir: SortDir): number {
  const aMissing = isMissing(a);
  const bMissing = isMissing(b);
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;

  const cmp = compareNonMissingAsc(a, b);
  return dir === "desc" ? -cmp : cmp;
}

function readField<T>(row: T, key: string, accessors?: Record<string, (row: T) => ClientSortValue>): ClientSortValue {
  if (accessors && key in accessors) {
    return accessors[key](row);
  }
  if (row && typeof row === "object") {
    return (row as Record<string, unknown>)[key] as ClientSortValue;
  }
  return undefined;
}

/**
 * Client-side sorting state for MiniTable / ReportView / sub-tables.
 * Guarantees missing values always land last regardless of sort direction.
 */
export function useClientSort<T>(rows: T[], options: UseClientSortOptions<T> = {}) {
  const { defaultSort = null, defaultDir = "desc", initialSort, initialDir, accessors, tieBreaker } = options;
  const [sort, setSortKey] = useState<string>((initialSort === undefined ? defaultSort : initialSort) ?? "");
  const [dir, setDir] = useState<SortDir>(initialDir ?? defaultDir);

  /** Set the order outright (the visible "Sort" control: column + Newest / Oldest first). */
  function setOrder(key: string, nextDir: SortDir) {
    setSortKey(key);
    setDir(nextDir);
  }

  function toggleSort(key: string) {
    if (sort === key) {
      setDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setDir(defaultDir);
    }
  }

  const sortedRows = useMemo(() => {
    if (!sort) return rows;
    return [...rows].sort((a, b) => {
      const primary = compareClientValues(readField(a, sort, accessors), readField(b, sort, accessors), dir);
      if (primary !== 0 || !tieBreaker) return primary;
      return compareClientValues(tieBreaker(a), tieBreaker(b), dir);
    });
  }, [rows, sort, dir, accessors, tieBreaker]);

  return {
    rows: sortedRows,
    sort: sort || undefined,
    dir,
    toggleSort,
    setOrder,
  };
}
