import type { ServerList } from "@/hooks/useServerList";

/**
 * Rows that an endpoint sends all at once (no pages, no order of its own), in the shape ListShell draws. Search and
 * filters stay where the page keeps them; `clear` puts them back.
 */
export function fetchedList<T>({ rows, loading, search, setSearch, filters = {}, setFilter = () => undefined, reload }: {
  rows: T[];
  loading: boolean;
  search: string;
  setSearch: (value: string) => void;
  /** Filters behind the "Filters" button; the main one is not listed here. */
  filters?: Record<string, string>;
  setFilter?: (key: string, value: string) => void;
  reload: () => void;
}): ServerList<T> {
  const activeFilters = Object.keys(filters).filter((key) => filters[key]);
  const resetFilters = (keys: string[]) => keys.forEach((key) => setFilter(key, ""));
  return {
    rows, loading, initialLoading: loading && rows.length === 0, search, setSearch, filters, setFilter,
    setFilters: (patch) => Object.entries(patch).forEach(([key, value]) => setFilter(key, value)),
    pagination: null, summary: null, sort: "", dir: "asc", toggleSort: () => undefined, setSort: () => undefined,
    page: 1, setPage: () => undefined, perPage: rows.length, setPerPage: () => undefined,
    reload, fetchAll: async () => rows,
    isFiltered: !!search || activeFilters.length > 0, activeFilters, resetFilters,
    clearFilters: () => { setSearch(""); resetFilters(activeFilters); },
  };
}
