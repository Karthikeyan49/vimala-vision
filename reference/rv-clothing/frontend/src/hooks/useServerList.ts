import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useScope } from "@/contexts/ScopeContext";
import { SCOPE_KEYS, type ScopeKey, type WorkingScope } from "@/lib/scope";
import { DEFAULT_PAGE_SIZE, type ApiEnvelope, type PaginationMeta, type SortDir } from "@/types/common";

/**
 * One list page's server-side state: page, page size, sort, search and filters.
 *
 * A list that fetches its whole table and filters it in the browser is fine at
 * forty rows and wrong at thousands, and it also meant the
 * filter you were looking at existed only in component state — reload, or press
 * Back, and it was gone. This hook moves all of it to the server and mirrors it
 * into the URL, so a filtered view is a link you can send someone.
 *
 * The URL owns page-local filters. In scoped modules, location and school
 * belong to the shared working scope; arriving URL values are adopted once.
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
  /** Shared keys this list follows; false keeps all filters local to its URL. */
  scope?: false | string[];
  /** API filter names with the same meaning as a scope key (e.g. unit_id). */
  scopeAliases?: Record<string, ScopeKey>;
  /**
   * An alias that only fits some kinds of location: `{ unit_id: ["unit"] }` follows the working location only when it is a
   * unit. For any other location the list shows everything, and clearing that filter leaves the working location alone.
   */
  scopeAliasTypes?: Record<string, string[]>;
  /**
   * Value a filter takes when the URL names none, e.g. `{ lifecycle: 'live' }`.
   *
   * A default is not "filtered": `isFiltered` ignores it and `clearFilters`
   * returns to it rather than to blank, so a page that opens on one panel of
   * its data stays on that panel when the filters are reset.
   */
  defaultFilters?: Record<string, string>;
  /**
   * Filter keys the page shows as tabs (Orders | Reprocess): picking a tab is not
   * "filtered", and clearing the filters keeps the tab you are on.
   */
  tabKeys?: string[];
  /** Debounce for the search box, in ms. */
  searchDebounceMs?: number;
}

export interface ServerList<T, S = unknown> {
  rows: T[];
  pagination: PaginationMeta | null;
  /** The `summary` the endpoint returned beside this page, if it returns one. */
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
  /** Set the order outright (the list's "Sort" control: column + Newest / Oldest first). */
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
    scope: scopeOption,
    scopeAliases,
    scopeAliasTypes,
    defaultFilters,
    tabKeys = [],
    searchDebounceMs = 300,
  } = options;

  const navigate = useNavigate();
  const location = useLocation();
  const { scope, setMany: setScope, active: scopeActive, locationTypes } = useScope();

  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);

  const urlSearch = params.get("q") ?? "";
  const urlPage   = Math.max(1, Number(params.get("page") ?? 1) || 1);
  const perPage   = Number(params.get("per_page") ?? defaultPerPage) || defaultPerPage;
  const sort      = params.get("sort") ?? defaultSort;
  // `defaultDir` is honoured, not ignored.
  //
  // This read used to be `params.get("dir") === "desc" ? "desc" : "asc"`, which
  // discarded the option entirely: on a clean URL every list asked the server
  // for ASCENDING order no matter what the page had configured. Six pages
  // declared `defaultDir: "desc"` and every one of them was quietly serving
  // oldest-first — a list opened on its oldest record.
  // Only an explicit ?dir= in the URL had any effect, which is why clicking a
  // column header "fixed" it and a fresh navigation broke it again.
  const dirParam  = params.get("dir");
  const dir       = (dirParam === "desc" || dirParam === "asc" ? dirParam : defaultDir) as SortDir;

  // Both of these are literals at every call site, so their identity churns on
  // every render; their CONTENTS are what the memos below actually depend on.
  const filterKeysKey = filterKeys.join(",");
  const defaultsKey   = JSON.stringify(defaultFilters ?? {});
  const scopeOptionsKey = JSON.stringify([scopeOption, scopeAliases, scopeAliasTypes]);
  /** The working value a filter key follows right now: "" when its alias does not fit the chosen kind of location. */
  const scopeFor = (key: string, canonical: ScopeKey): string => {
    const value = scope[canonical];
    const types = scopeAliasTypes?.[key];
    return !types || !value || types.includes(locationTypes[value] ?? "") ? value : "";
  };
  const scopedKeys = useMemo(() => {
    const out: Record<string, ScopeKey> = {};
    if (!scopeActive || scopeOption === false) return out;
    for (const key of filterKeys) {
      const canonical = scopeAliases?.[key] ?? (SCOPE_KEYS.includes(key as ScopeKey) ? key as ScopeKey : undefined);
      if (canonical && (!scopeOption || scopeOption.includes(canonical))) out[key] = canonical;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeActive, filterKeysKey, scopeOptionsKey]);
  const scopedValuesKey = JSON.stringify(Object.values(scopedKeys).map((key) => scope[key]));

  const filters = useMemo(() => {
    const defaults: Record<string, string> = defaultFilters ?? {};
    const out: Record<string, string> = {};
    for (const key of filterKeys) {
      const canonical = scopedKeys[key];
      const urlValue = params.get(key) ?? (canonical && canonical !== key ? params.get(canonical) : null);
      out[key] = canonical ? (urlValue === "all" ? "" : urlValue) ?? scopeFor(key, canonical) ?? defaults[key] ?? "" : params.get(key) ?? defaults[key] ?? "";
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, filterKeysKey, defaultsKey, scopedKeys, scopedValuesKey, locationTypes]);

  const scopeSignature = JSON.stringify(Object.keys(scopedKeys).map((key) => filters[key]));
  const previousScope = useRef(scopeSignature);
  const pendingUrl = useRef<{ pathname: string; from: string; to: string } | null>(null);
  // A change from the header or another tab fetches page one immediately.
  const scopeChanged = previousScope.current !== scopeSignature;
  const page = scopeChanged ? 1 : urlPage;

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
  const [summary, setSummary] = useState<S | null>(null);
  const [loading, setLoading]       = useState(true);
  const [initialLoading, setInitial] = useState(true);
  const [nonce, setNonce]           = useState(0);

  /** Write to the URL. `replace` avoids stacking a history entry per keystroke. */
  useEffect(() => {
    if (pendingUrl.current && (pendingUrl.current.pathname !== location.pathname || pendingUrl.current.from !== location.search)) pendingUrl.current = null;
  }, [location.pathname, location.search]);

  const patchUrl = useCallback(
    (patch: Record<string, string | null>, replace = false) => {
      // A data-router transition can leave the rendered URL one update behind.
      // Merge a simultaneous scope/page reset into the URL already requested.
      const pending = pendingUrl.current;
      const base = pending?.pathname === location.pathname && pending.from === location.search ? pending.to : location.search;
      const next = new URLSearchParams(base);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === "") next.delete(k);
        else next.set(k, v);
      }
      const qs = next.toString();
      const search = qs ? `?${qs}` : "";
      pendingUrl.current = { pathname: location.pathname, from: location.search, to: search };
      navigate({ pathname: location.pathname, search }, { replace });
    },
    [location.pathname, location.search, navigate],
  );

  useEffect(() => {
    const adopted: Partial<WorkingScope> = {};
    const removed: Record<string, null> = {};
    for (const [key, canonical] of Object.entries(scopedKeys)) {
      const value = params.get(key) ?? params.get(canonical);
      if (value === null) continue;
      adopted[canonical] = value === "all" ? "" : value;
      removed[key] = null;
      removed[canonical] = null;
    }
    if (Object.keys(adopted).length) setScope(adopted);
    if (scopeChanged && params.has("page")) removed.page = null;
    // Keep fetching page one while the router is committing that reset.
    if (!scopeChanged || !params.has("page")) previousScope.current = scopeSignature;
    if (Object.keys(removed).length) patchUrl(removed, true);
  }, [params, patchUrl, scopedKeys, scopeChanged, scopeSignature, setScope]);

  /** A filter whose default is a real value (status: "active"): "all" must be said out loud, in the URL and to the API. */
  const keepsAll = (key: string): boolean => {
    const fallback = defaultFilters?.[key] ?? "";
    return fallback !== "" && fallback !== "all";
  };

  const setFilters = (patch: Record<string, string>) => {
    const next: Record<string, string | null> = { page: null };
    const shared: Partial<WorkingScope> = {};
    for (const [key, value] of Object.entries(patch)) {
      const canonical = scopedKeys[key];
      if (canonical) {
        const chosen = value === "all" ? "" : value;
        // Clearing a filter that was not applied (a unit filter while a shop is chosen) must not clear the working location.
        if (chosen || scopeFor(key, canonical) === scope[canonical]) shared[canonical] = chosen;
        next[key] = null;
        next[canonical] = null;
      } else if (value === "all" || value === "") {
        // A filter with its own default (status: "active") keeps an explicit "all" in the URL;
        // dropping the key would bring the default straight back (the "Versions" / "All" tabs did nothing).
        next[key] = keepsAll(key) ? "all" : null;
      } else next[key] = value;
    }
    if (Object.keys(shared).length) setScope(shared);
    patchUrl(next, true);
  };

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
      for (const [k, v] of Object.entries(filters)) {
        // "all" is the <Select> placeholder for "no filter" and is not sent — except for a filter with its own
        // default, where the API would otherwise apply that default (status=active) itself.
        if (v && (v !== "all" || keepsAll(k))) out[k] = v;
      }
      return { ...out, ...over };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [page, perPage, sort, dir, urlSearch, filters, defaultsKey],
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
    .filter(([key, value]) => !tabKeys.includes(key) && value && value !== "all" && (!!scopedKeys[key] || value !== (defaultFilters?.[key] ?? "")))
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
    setFilter: (key, value) => setFilters({ [key]: value }),
    setFilters,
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
    resetFilters: (keys) => {
      const cleared: Record<string, null> = { page: null };
      const shared: Partial<WorkingScope> = {};
      for (const key of keys) {
        cleared[key] = null;
        if (scopedKeys[key]) { shared[scopedKeys[key]] = ""; cleared[scopedKeys[key]] = null; }
      }
      if (Object.keys(shared).length) setScope(shared);
      patchUrl(cleared, true);
    },
    clearFilters: () => {
      setSearchLocal("");
      searchRef.current = "";
      const cleared: Record<string, null> = { q: null, page: null };
      const shared: Partial<WorkingScope> = {};
      for (const key of filterKeys) {
        if (tabKeys.includes(key)) continue;
        cleared[key] = null;
        if (scopedKeys[key]) { shared[scopedKeys[key]] = ""; cleared[scopedKeys[key]] = null; }
      }
      if (Object.keys(shared).length) setScope(shared);
      patchUrl(cleared);
    },
  };
}
