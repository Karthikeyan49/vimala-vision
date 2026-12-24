import { useMemo, useState } from "react";
import type { SortDir } from "@/types/mptv/common";

/**
 * Client-side sorting for a list a page already holds in full.
 *
 * ## Why this exists
 *
 * `usePagedRows` slices an array into pages; it deliberately knows nothing
 * about order. But a table whose columns cannot be reordered is only useful
 * for the rows that happen to arrive first, so every list page needs sorting
 * too — and roughly a dozen pages had each grown their own `sortKey` /
 * `sortDir` pair and a locally-defined `SortIcon`, all subtly different. This
 * is that pattern, written once.
 *
 * Sort BEFORE paging. Sorting the current page only reorders the twenty-five
 * rows already on screen, which looks like it works and isn't:
 *
 * ```tsx
 * const sort   = useClientSort(filtered, "date", "desc");
 * const paging = usePagedRows(sort.sorted);
 * ```
 *
 * ## Ordering rules
 *
 * Comparison is by value type, not by column name. Numbers and dates compare
 * numerically, everything else compares as a locale string — so `"₹9"` sorts
 * below `"₹10"` when the accessor hands back the number, and text sorts the
 * way a reader expects rather than by character code.
 *
 * Blank values (`null`, `undefined`, `""`) always sink to the bottom, in both
 * directions. Flipping to descending to see the biggest amounts should not
 * fill the first screen with the rows that have no amount at all.
 */

/** Pull the sortable value out of a row. Return `null` for "no value". */
export type SortAccessor<T> = (row: T) => string | number | Date | null | undefined;

export interface ClientSort<T> {
  /** The active column key, or "" when the list is in its natural order. */
  sort: string;
  dir: SortDir;
  /** Click a heading: same column flips direction, a new column starts ascending. */
  toggleSort: (key: string) => void;
  /** The rows, ordered. Feed this to `usePagedRows`. */
  sorted: T[];
}

function isBlank(v: unknown): boolean {
  return v === null || v === undefined || v === "";
}

function compare(a: unknown, b: unknown): number {
  if (a instanceof Date || b instanceof Date) {
    return Number(a instanceof Date ? a.getTime() : a) - Number(b instanceof Date ? b.getTime() : b);
  }
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/**
 * The ordering itself, outside React so it can be tested directly.
 *
 * Returns a new array; the input is never reordered in place.
 */
export function sortRows<T>(rows: T[], read: SortAccessor<T>, dir: SortDir): T[] {
  return [...rows].sort((ra, rb) => {
    const a = read(ra);
    const b = read(rb);
    // Blanks sink regardless of direction, so the sign below is applied only
    // to the comparison of two real values.
    if (isBlank(a) && isBlank(b)) return 0;
    if (isBlank(a)) return 1;
    if (isBlank(b)) return -1;
    const cmp = compare(a, b);
    return dir === "asc" ? cmp : -cmp;
  });
}

export function useClientSort<T>(
  rows: T[],
  /**
   * Which column each sort key reads. A key with no entry here sorts by the
   * row's own property of that name, so a plain `{ name: string }` list needs
   * no map at all.
   */
  accessors: Record<string, SortAccessor<T>> = {},
  initialSort = "",
  initialDir: SortDir = "asc",
): ClientSort<T> {
  const [sort, setSort] = useState(initialSort);
  const [dir, setDir] = useState<SortDir>(initialDir);

  const toggleSort = (key: string) => {
    if (key === sort) {
      setDir((d) => (d === "asc" ? "desc" : "asc"));
      return;
    }
    setSort(key);
    setDir("asc");
  };

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const read: SortAccessor<T> =
      accessors[sort] ?? ((row: T) => (row as Record<string, unknown>)[sort] as string | number | null);

    return sortRows(rows, read, dir);
    // `accessors` is typically an inline object literal, so it is a new
    // identity every render; depending on it would re-sort on every render.
    // The key set is static per page, so `sort` is the honest dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sort, dir]);

  return { sort, dir, toggleSort, sorted };
}

export default useClientSort;
