import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useService } from "@/lib/service";
import { type ApiEnvelope, DEFAULT_PAGE_SIZE, type PaginationMeta, type SortDir } from "@/types/mptv/common";

/**
 * One list page's server-side state: page, page size, sort, search and filters.
 *
 * Every the business list used to fetch its whole table and filter it in the browser.
 * That is fine at forty rows and wrong at eight hundred, and it also meant the
 * filter you were looking at existed only in component state — reload, or press
 * Back, and it was gone. This hook moves all of it to the server and mirrors it
 * into the URL, so a filtered view is a link you can send someone.
 *
 * The URL is the single source of truth. Every setter writes to the query
 * string and the fetch keys off what comes back out, rather than keeping a
 * second copy in state that can drift from it.
 *
 * `?q=` is read on arrival, which is how the global header search hands a term
 * to a list page — the same job `useSearchParamQuery` did for the old pages.
 */

export interface ServerListOptions {
  /** Sort key the API should use when the URL names none. Must be in the controller's whitelist. */
  defaultSort: string;
  defaultDir?: SortDir;
  defaultPerPage?: number;
  /** Filter keys this page owns, e.g. ['status', 'hub_id']. Anything not listed is ignored. */
  filterKeys?: string[];
  /**
   * Value a filter takes when the URL names none, e.g. `{ lifecycle: 'live' }`.
   *
   * A default is not "filtered": `isFiltered` ignores it and `clearFilters`
   * returns to it rather than to blank, so a page that opens on one panel of
   * its data stays on that panel when the filters are reset.
   */
  defaultFilters?: Record<string, string>;
  /** Filter keys the page shows as tabs: picking a tab is not "filtered", and clearing the filters keeps the tab. */
  tabKeys?: string[];
  /** false: this list is not about one service, so the header's service button leaves it alone. */
  byService?: boolean;
  /** Debounce for the search box, in ms. */
  searchDebounceMs?: number;
}

export interface ServerList<T, S = unknown> {
  rows: T[];
  pagination: PaginationMeta | null;
  /** The `summary` the endpoint returned beside this page (tab counts, totals), if it returns one. */
  summary: S | null;
  loading: boolean;
  /** True only for the very first load, so the page can show skeletons once. */
  initialLoading: boolean;

  /** What is in the search box right now — updates on every keystroke. */
  search: string;
  setSearch: (value: string) => void;

  filters: Record<string, string>;
  setFilter: (key: string, value: string) => void;
  /**
   * Change several filters at once.
   *
   * Two `setFilter` calls in the same tick both build their new query string
   * from the same rendered URL, so the second silently discards the first.
   * Anything that moves more than one filter together has to come through here.
   */
  setFilters: (patch: Record<string, string>) => void;

  sort: string;
  dir: SortDir;
  /** Click a column: same column flips direction, a new column starts ascending. */
  toggleSort: (key: string) => void;
  /** Set the order outright (the phone's "Sort" control). */
  setSort: (key: string, dir: SortDir) => void;

  page: number;
  setPage: (page: number) => void;
  perPage: number;
  setPerPage: (size: number) => void;

  /** Re-run the current query — call after a create, update or delete. */
  reload: () => void;

  /** Every row matching the current filters, ignoring paging. For exports. */
  fetchAll: () => Promise<T[]>;

  /** True when any filter or the search box is narrowing the list. */
  isFiltered: boolean;
  clearFilters: () => void;
  /** The filters (not tabs, not the search box) that narrow the list now: what the "Filters" button counts. */
  activeFilters: string[];
  /** Put these filters back to what the page opens with, and leave the rest. */
  resetFilters: (keys: string[]) => void;
}

type Fetcher<T, S> = (params: Record<string, string>) => Promise<ApiEnvelope<T[]> & { summary?: S }>;

export function useServerList<T, S = unknown>(fetcher: Fetcher<T, S>, options: ServerListOptions): ServerList<T, S> {
  const {
    defaultSort,
    defaultDir = "asc",
    defaultPerPage = DEFAULT_PAGE_SIZE,
    filterKeys = [],
    defaultFilters,
    tabKeys = [],
    byService = true,
    searchDebounceMs = 300,
  } = options;

  // The header's service button narrows every list that has a service.
  const chosenService = useService();
  const service = byService ? chosenService : "";

  const navigate = useNavigate();
  const location = useLocation();

  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);

  const urlSearch = params.get("q") ?? "";
  const shownService = useRef(service);
  // Another service: page 7 of the old list means nothing in the new one.
  const page = shownService.current === service ? Math.max(1, Number(params.get("page") ?? 1) || 1) : 1;
  const perPage   = Number(params.get("per_page") ?? defaultPerPage) || defaultPerPage;
  const sort      = params.get("sort") ?? defaultSort;
  // `defaultDir` is honoured, not ignored.
  //
  // This read used to be `params.get("dir") === "desc" ? "desc" : "asc"`, which
  // discarded the option entirely: on a clean URL every list asked the server
  // for ASCENDING order no matter what the page had configured. Six pages
  // declared `defaultDir: "desc"` and every one of them was quietly serving
  // oldest-first — the ticket board opened on the oldest ticket the business had.
  // Only an explicit ?dir= in the URL had any effect, which is why clicking a
  // column header "fixed" it and a fresh navigation broke it again.
  const dirParam  = params.get("dir");
  const dir       = (dirParam === "desc" || dirParam === "asc" ? dirParam : defaultDir) as SortDir;

  // Both of these are literals at every call site, so their identity churns on
  // every render; their CONTENTS are what the memos below actually depend on.
  const filterKeysKey = filterKeys.join(",");
  const defaultsKey   = JSON.stringify(defaultFilters ?? {});

  const filters = useMemo(() => {
    const defaults: Record<string, string> = defaultFilters ?? {};
    const out: Record<string, string> = {};
    for (const key of filterKeys) out[key] = params.get(key) ?? defaults[key] ?? "";
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, filterKeysKey, defaultsKey]);

  // The box is local so typing stays instant; the URL only catches up after the
  // debounce, which is what actually triggers a fetch.
  const [search, setSearchLocal] = useState(urlSearch);
  const searchRef = useRef(urlSearch);

  // An external change to ?q= — arriving from the global search — must win over
  // whatever is in the box, but typing must not be clobbered by its own echo.
  useEffect(() => {
    if (urlSearch !== searchRef.current) {
      searchRef.current = urlSearch;
      setSearchLocal(urlSearch);
    }
  }, [urlSearch]);

  const [rows, setRows]             = useState<T[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [summary, setSummary]       = useState<S | null>(null);
  const [loading, setLoading]       = useState(true);
  const [initialLoading, setInitial] = useState(true);
  const [nonce, setNonce]           = useState(0);

  /** Write to the URL. `replace` avoids stacking a history entry per keystroke. */
  const patchUrl = useCallback(
    (patch: Record<string, string | null>, replace = false) => {
      const next = new URLSearchParams(location.search);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === "") next.delete(k);
        else next.set(k, v);
      }
      const qs = next.toString();
      navigate({ pathname: location.pathname, search: qs ? `?${qs}` : "" }, { replace });
    },
    [location.pathname, location.search, navigate],
  );

  useEffect(() => {
    if (shownService.current === service) return;
    shownService.current = service;
    if (params.has("page")) patchUrl({ page: null }, true);
  }, [service, params, patchUrl]);

  /** A filter whose default is a real value: "all" must be said out loud, in the URL and to the API. */
  const keepsAll = (key: string): boolean => {
    const fallback = defaultFilters?.[key] ?? "";
    return fallback !== "" && fallback !== "all";
  };
  const filterPatch = (key: string, value: string): string | null => (value === "all" || value === "" ? (keepsAll(key) ? "all" : null) : value);

  const setSearch = useCallback(
    (value: string) => {
      setSearchLocal(value);
      searchRef.current = value;
    },
    [],
  );

  // Push the box into the URL once typing pauses. Any search change resets to
  // page 1 — staying on page 7 of a narrower result set shows an empty table.
  useEffect(() => {
    if (search === urlSearch) return;
    const t = setTimeout(() => patchUrl({ q: search || null, page: null }, true), searchDebounceMs);
    return () => clearTimeout(t);
  }, [search, urlSearch, patchUrl, searchDebounceMs]);

  /** The query string sent to the API, shared by the paged fetch and fetchAll. */
  const queryParams = useCallback(
    (over: Record<string, string> = {}): Record<string, string> => {
      const out: Record<string, string> = {
        page: String(page),
        per_page: String(perPage),
        sort,
        dir,
      };
      if (urlSearch) out.search = urlSearch;
      if (service) out.service = service;
      for (const [k, v] of Object.entries(filters)) {
        // "all" means "no filter" and is not sent, except for a filter with its own default,
        // where the API would otherwise apply that default itself.
        if (v && (v !== "all" || keepsAll(k))) out[k] = v;
      }
      return { ...out, ...over };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [page, perPage, sort, dir, urlSearch, filters, service, defaultsKey],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetcher(queryParams())
      .then((res) => {
        if (cancelled) return;
        setRows(res.data ?? []);
        setPagination(res.pagination ?? null);
        setSummary(res.summary ?? null);
      })
      .catch((err) => {
        if (cancelled) return;
        setRows([]);
        toast.error(err instanceof Error ? err.message : "Failed to load");
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
        setInitial(false);
      });
    return () => { cancelled = true; };
    // `fetcher` is a module-level api object method at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryParams, nonce]);

  const fetchAll = useCallback(async (): Promise<T[]> => {
    /*
     * `per_page=all` is safely capped by the API. An explicit export still
     * needs the complete matching result, so read successive safe pages until
     * the server reports that there are no more. This removes the former
     * 5,000-row export ceiling without making a normal API request unbounded.
     */
    const all: T[] = [];
    let exportPage = 1;

    while (true) {
      const res = await fetcher(queryParams({ per_page: "200", page: String(exportPage) }));
      const batch = res.data ?? [];
      all.push(...batch);

      const totalPages = res.pagination?.total_pages;
      if (batch.length === 0 || totalPages === undefined || exportPage >= totalPages) break;
      exportPage += 1;
    }

    return all;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryParams]);

  const toggleSort = useCallback(
    (key: string) => {
      const nextDir: SortDir = sort === key && dir === "asc" ? "desc" : "asc";
      patchUrl({ sort: key, dir: nextDir, page: null });
    },
    [sort, dir, patchUrl],
  );

  // A default value is the page's normal view, not a narrowing of it, so it
  // must not light up "Clear filters".
  const activeFilters = Object.entries(filters)
    .filter(([key, value]) => !tabKeys.includes(key) && value && value !== (defaultFilters?.[key] ?? "") && (value !== "all" || keepsAll(key)))
    .map(([key]) => key);
  const isFiltered = !!urlSearch || activeFilters.length > 0;

  return {
    rows,
    pagination,
    summary,
    loading,
    initialLoading,
    search,
    setSearch,
    filters,
    // `replace`, not push. A filter is a refinement of the view you are on, not
    // somewhere you navigated to; pushing one history entry per change — and per
    // keystroke, for the free-text filters — turns Back into "undo my last
    // twenty keystrokes" instead of "go back to where I came from".
    setFilter: (key, value) => patchUrl({ [key]: filterPatch(key, value), page: null }, true),
    setFilters: (patch) => {
      const next: Record<string, string | null> = { page: null };
      for (const [key, value] of Object.entries(patch)) {
        next[key] = filterPatch(key, value);
      }
      patchUrl(next, true);
    },
    sort,
    dir,
    toggleSort,
    setSort: (key, nextDir) => patchUrl({ sort: key, dir: nextDir, page: null }),
    page,
    setPage: (p) => patchUrl({ page: p <= 1 ? null : String(p) }),
    perPage,
    setPerPage: (size) => patchUrl({ per_page: String(size), page: null }),
    reload: () => setNonce((n) => n + 1),
    fetchAll,
    isFiltered,
    activeFilters,
    resetFilters: (keys) => patchUrl({ page: null, ...Object.fromEntries(keys.map((k) => [k, null])) }, true),
    clearFilters: () => {
      setSearchLocal("");
      searchRef.current = "";
      const cleared: Record<string, null> = { q: null, page: null };
      for (const key of filterKeys) if (!tabKeys.includes(key)) cleared[key] = null;
      patchUrl(cleared);
    },
  };
}
