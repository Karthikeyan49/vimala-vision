import { useEffect, useMemo, useState } from "react";
import { CARD_PAGE_SIZES, PAGE_SIZES } from "@/types/mptv/common";

/**
 * Client-side paging for a list a page already holds in full.
 *
 * ## Why slicing, and why here
 *
 * Rendering every row is fine at two hundred and ruinous at two thousand: the
 * browser lays out the lot, and then every filter keystroke re-renders the lot.
 * So exactly one page is rendered at a time.
 *
 * Slicing client-side is deliberate. Some list endpoints here accept
 * `page`/`per_page` (via `ListQuery`) and many do not; paging everything on the
 * server would mean a different shape of code per page and a backend change
 * before any of it worked. This hook only ever sees an array, so an endpoint
 * can move to server paging later — to `useServerList` — without the table or
 * the `<PaginationBar>` beneath it changing at all.
 *
 * For a list that is ALREADY on server paging, use `useServerList` instead.
 * Wrapping a server page in this hook would page the page.
 *
 * ## Usage
 *
 * ```tsx
 * const { rows, page, totalPages, total, size, setPage, setSize } = usePagedRows(filtered);
 * // render `rows`, then:
 * <PaginationBar page={page} totalPages={totalPages} total={total}
 *                onPage={setPage} perPage={size} onPerPage={setSize} />
 * ```
 */

/** Page size is a per-user preference, not per-list — one setting, everywhere. */
const SIZE_KEY = "eco_page_size";

/**
 * Cards keep their OWN remembered size, under their own key.
 *
 * Picking 5 rows for a ledger card must not shrink every record list the user
 * opens next, and 200 in a list must not blow a card open. The two are separate
 * preferences because they answer different questions — which is why the card
 * panels here used to have no picker at all rather than share this one.
 */
const CARD_SIZE_KEY = "eco_card_page_size";

function readStoredSize(key: string, sizes: readonly number[], fallback: number): number {
  try {
    const raw = Number(localStorage.getItem(key));
    // Guard the stored value against a size list that has changed since it was
    // written — an unlisted size would render a dropdown with no match selected.
    return sizes.includes(raw) ? raw : fallback;
  } catch {
    // Private mode and embedded webviews throw on access; a remembered page
    // size is not worth a blank screen.
    return fallback;
  }
}

export interface PagedRowsOptions {
  /** The sizes this pager's picker offers. Defaults to the record-list set. */
  sizes?: readonly number[];
  /** Where the chosen size is remembered. Defaults to the record-list key. */
  storageKey?: string;
}

export interface PagedRows<T> {
  /** The current page's rows — this is what the table renders. */
  rows: T[];
  /** 1-based. */
  page: number;
  totalPages: number;
  /** Row count across every page, for the "N records" line. */
  total: number;
  size: number;
  setPage: (page: number) => void;
  setSize: (size: number) => void;
}

export function usePagedRows<T>(all: T[], initialSize?: number, options?: PagedRowsOptions): PagedRows<T> {
  const sizes    = options?.sizes ?? (PAGE_SIZES as readonly number[]);
  const storeKey = options?.storageKey ?? SIZE_KEY;
  const fallback = sizes[0];
  const [size, setSizeState] = useState<number>(() => initialSize ?? readStoredSize(storeKey, sizes, fallback));
  const [page, setPageState] = useState(1);

  const total = all.length;
  // At least 1: "Page 1 of 0" on an empty table reads as a bug.
  const totalPages = Math.max(1, Math.ceil(total / size));

  /**
   * Filtering down to fewer pages while on page 6 snaps back to the last real
   * page. Left alone you get an empty table and no clue why — the rows are
   * gone, the pager still says 6, and nothing on screen connects the two.
   */
  useEffect(() => {
    if (page > totalPages) setPageState(totalPages);
  }, [page, totalPages]);

  const setSize = (next: number) => {
    setSizeState(next);
    // Row 30 is on page 2 at 25/page and page 1 at 50/page. Rather than guess
    // which row the reader was looking at, go back to the top — the one
    // position that is never a surprise.
    setPageState(1);
    try {
      localStorage.setItem(storeKey, String(next));
    } catch {
      // Not remembering the size is a smaller failure than not setting it.
    }
  };

  const setPage = (next: number) => {
    setPageState(Math.min(Math.max(1, next), totalPages));
  };

  const rows = useMemo(() => {
    // Clamp here as well as in setPage: `page` can be momentarily out of range
    // in the render between a filter shrinking the list and the effect above
    // correcting it, and that render must not slice past the end.
    const safe = Math.min(page, totalPages);
    const start = (safe - 1) * size;
    return all.slice(start, start + size);
  }, [all, page, size, totalPages]);

  return { rows, page: Math.min(page, totalPages), totalPages, total, size, setPage, setSize };
}


/**
 * Paging for a CARD on a detail page: 5 rows by default, 10 and 25 on offer.
 *
 * Same hook, its own size list and its own remembered value, so a card and a
 * record list cannot overwrite each other's preference.
 */
export function useCardPagedRows<T>(all: T[]): PagedRows<T> {
  return usePagedRows<T>(all, undefined, {
    sizes: CARD_PAGE_SIZES as readonly number[],
    storageKey: CARD_SIZE_KEY,
  });
}

export default usePagedRows;
