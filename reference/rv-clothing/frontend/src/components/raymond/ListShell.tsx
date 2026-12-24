import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Columns3 } from "lucide-react";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { SortableHeader } from "@/components/SortableHeader";
import { TableSkeleton } from "@/components/TableSkeleton";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { PaginationBar } from "@/components/PaginationBar";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { SearchInput } from "@/components/SearchInput";
import { ListCards } from "@/components/raymond/ListCards";
import { MoreFilters, splitFilters } from "@/components/raymond/ListFilters";
import { ListSortControl } from "@/components/raymond/ListSortControl";
import type { SortableColumn } from "@/components/raymond/listSortHelpers";
import { Button } from "@/components/ui/button";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { usePhone } from "@/hooks/usePhone";
import type { ServerList } from "@/hooks/useServerList";
import { cn } from "@/lib/utils";

export interface Column<T> {
  key: string;
  label: string;
  sortKey?: string;
  align?: "left" | "right" | "center";
  className?: string;
  /** Nice to know, not needed to find or act on a row: left out, last one first, when the screen is too narrow for all. */
  minor?: boolean;
  render: (row: T) => ReactNode;
}

const ALL_COLUMNS_KEY = "rv.allColumns:";

/**
 * Fits a table to the screen. Lists with ten to thirteen columns ran off the right edge, and what fell off was the
 * status. Minor columns now drop out one by one until the rest fits; "Show n more columns" under the list brings them back (remembered
 * for this list on this device), and the table then scrolls sideways as before.
 */
function useFittedColumns<T>(columns: Column<T>[], deps: unknown, phone: boolean) {
  const { pathname } = useLocation();
  const box = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(() => { try { return localStorage.getItem(ALL_COLUMNS_KEY + pathname) === "1"; } catch { return false; } });
  const [drop, setDrop] = useState(0);
  // The last resort before scrolling: long names may take a second line.
  const [wrap, setWrap] = useState(false);
  const minors = columns.filter((c) => c.minor).map((c) => c.key);
  const hidden = new Set(all ? [] : minors.slice(Math.max(0, minors.length - drop)));
  const names = columns.map((c) => c.key).join();
  const width = useRef(0);

  // A wider or narrower screen, or another set of columns: start again from all of them.
  useLayoutEffect(() => {
    setDrop(0); setWrap(false);
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { const w = el.clientWidth; if (Math.abs(w - width.current) > 8) { width.current = w; setDrop(0); setWrap(false); } });
    ro.observe(el);
    return () => ro.disconnect();
  }, [names]);
  useLayoutEffect(() => {
    const table = box.current?.querySelector("table");
    const view = table?.parentElement;
    if (all || !table || !view || table.scrollWidth <= view.clientWidth + 2) return;
    if (drop < minors.length) setDrop(drop + 1); else if (!wrap) setWrap(true);
  }, [drop, wrap, all, deps, names, minors.length, phone]);

  const toggle = () => { try { localStorage.setItem(ALL_COLUMNS_KEY + pathname, all ? "0" : "1"); } catch { /* only not remembered */ } setDrop(0); setWrap(false); setAll(!all); };
  return { box, shown: columns.filter((c) => !hidden.has(c.key)), hiddenCount: phone && !all ? minors.length : hidden.size, all: all && minors.length > 0, wrap, toggle };
}

/**
 * The list-page register: one card holding one line of controls (the main dropdown, the search box, and
 * a "Filters" button for the rest), a ScrollableX table with sortable headers, 5 skeleton rows, the
 * empty row, rows that open the record, an optional ⋮ actions column, and the
 * pager. On a phone each row is a card (ListCards) instead. Put it inside `RecordListPage` so `record-list.css` gives it the
 * register's row height, type scale, discs and pills.
 */
export function ListShell<T extends { id?: number | string }>({
  list,
  columns,
  searchPlaceholder,
  searchAction,
  mainFilter,
  moreFilters,
  filters,
  moreSorts,
  rowHref,
  onRowClick,
  rowActions,
  rowLabel,
  empty = "No records found",
  itemLabel = "records",
  toolbar,
  rowClassName,
}: {
  list: ServerList<T>;
  columns: Column<T>[];
  searchPlaceholder?: string;
  searchAction?: ReactNode;
  /** The one dropdown that stays beside the search box. */
  mainFilter?: ReactNode;
  /** Every other filter: behind the "Filters" button, which counts those that are on. */
  moreFilters?: ReactNode;
  /** All of them in one go, as older pages pass them: the first is the main one, the rest go behind the button. */
  filters?: ReactNode;
  /** Orders the server knows that no column heading gives (a second fact in a cell: age, due date). */
  moreSorts?: SortableColumn[];
  rowHref?: (row: T) => string | null;
  /** For records with no page of their own: the row opens a preview instead. */
  onRowClick?: (row: T) => void;
  /** Menu items (DropdownMenuItem) for the row's ⋮ menu; null for none. */
  rowActions?: (row: T) => ReactNode;
  /** Names a row for the ⋮ button's screen-reader label. */
  rowLabel?: (row: T) => string;
  empty?: string;
  itemLabel?: string;
  toolbar?: ReactNode;
  rowClassName?: (row: T) => string | undefined;
}) {
  const navigate = useNavigate();
  const p = list.pagination;
  const phone = usePhone();
  const fit = useFittedColumns(columns, list.rows, phone);
  const unit = phone ? "detail" : "column";
  const colCount = fit.shown.length + (rowActions ? 1 : 0);
  const opener = (row: T) => {
    const href = rowHref?.(row);
    return href ? () => navigate(href) : onRowClick ? () => onRowClick(row) : null;
  };
  const canSort = columns.some((c) => c.sortKey);
  const searchClassName = "w-full sm:w-auto sm:min-w-[15rem] sm:flex-1";
  const search = searchPlaceholder !== undefined && (
    <SearchInput
      placeholder={searchPlaceholder}
      value={list.search}
      onChange={(e) => list.setSearch(e.target.value)}
      containerClassName={searchAction ? "min-w-0 flex-1" : searchClassName}
    />
  );
  const parts = splitFilters({ mainFilter, moreFilters, filters });
  const sorter = (phone ? canSort || !!moreSorts?.length : !!moreSorts?.length) && (
    <ListSortControl columns={[...columns, ...(moreSorts ?? [])]} sort={list.sort} dir={list.dir} onSort={list.setSort} />
  );
  return (
    <div ref={fit.box} data-list-card="" className="bg-card rounded-xl border shadow-sm">
      {/* No strip at all for a register with nothing to filter (recent
          movements): an empty 4.6rem bar reads as a control that failed to load. */}
      {(parts.main.length > 0 || parts.more.length > 0 || searchPlaceholder !== undefined || toolbar || parts.buttons.length > 0 || list.isFiltered || sorter) && (
        <div data-list-filters="" className="p-4 border-b flex flex-wrap items-center gap-2">
          {parts.main}
          {search && (searchAction
            ? <div className={cn(searchClassName, "flex min-w-0 items-center gap-2")}>{search}{searchAction}</div>
            : search)}
          <MoreFilters list={list} main={parts.main} more={!phone && sorter ? [...parts.more, <div key="more-sorts" className="border-t pt-3">{sorter}</div>] : parts.more} />
          {/* On a wide screen the column headings sort, and the other orders are behind Filters; cards have no headings. */}
          {phone && sorter}
          {list.isFiltered && <Button type="button" variant="ghost" size="sm" aria-label="Clear search and filters" onClick={list.clearFilters}>Clear</Button>}
          {(toolbar || parts.buttons.length > 0) && <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">{parts.buttons}{toolbar}</div>}
        </div>
      )}
      {phone ? (
        <ListCards rows={list.rows} columns={columns} showMinor={fit.all} initialLoading={list.initialLoading} loading={list.loading} empty={empty}
          open={opener} rowActions={rowActions} rowLabel={rowLabel} rowClassName={rowClassName} />
      ) : (
      <ScrollableX>
        <table data-list-wrap={fit.wrap ? "" : undefined} className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/50">
              {fit.shown.map((c) => (
                <SortableHeader
                  key={c.key}
                  label={c.label}
                  sortKey={c.sortKey}
                  activeSort={list.sort}
                  dir={list.dir}
                  onSort={list.toggleSort}
                  align={c.align}
                  className="whitespace-nowrap"
                />
              ))}
              {rowActions && <th data-list-actions="" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {list.initialLoading ? (
              <TableSkeleton cols={colCount} />
            ) : list.rows.length === 0 ? (
              <EmptyTableRow colSpan={colCount} message={empty} />
            ) : (
              list.rows.map((row, i) => {
                const actions = rowActions?.(row);
                const open = opener(row);
                return (
                  <tr
                    key={String(row.id ?? i)}
                    className={cn("border-b hover:bg-muted/30 transition-colors", open && ROW_OPEN_CLASS, rowClassName?.(row), list.loading && "opacity-70")}
                    {...(open ? rowOpenProps(open) : {})}
                  >
                    {fit.shown.map((c) => (
                      <td
                        key={c.key}
                        className={cn(
                          "py-3 px-4 text-card-foreground align-top",
                          c.align === "right" && "text-right tabular-nums",
                          c.align === "center" && "text-center",
                          c.className,
                        )}
                      >
                        {c.render(row)}
                      </td>
                    ))}
                    {rowActions && (
                      <td data-list-actions="">
                        {actions && <RowActionsMenu ariaLabel={`Actions for ${rowLabel?.(row) ?? "this row"}`}>{actions}</RowActionsMenu>}
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </ScrollableX>
      )}
      {p && (
        <div className="p-4 border-t">
          {(fit.hiddenCount > 0 || fit.all) && !(phone && !list.rows.length) && (
            <button type="button" onClick={fit.toggle} title={phone ? undefined : fit.all ? "Show only what fits on the screen" : "Show every column; the table then scrolls sideways"}
              className="mx-3 mb-1 mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Columns3 className="h-3.5 w-3.5" /> {fit.all ? `Hide the extra ${unit}s` : `Show ${fit.hiddenCount} more ${unit}${fit.hiddenCount === 1 ? "" : "s"}`}
            </button>
          )}
          <PaginationBar
            page={list.page}
            totalPages={p.total_pages}
            total={p.total}
            onPage={list.setPage}
            perPage={list.perPage}
            onPerPage={list.setPerPage}
            itemLabel={itemLabel}
            loading={list.loading}
          />
        </div>
      )}
    </div>
  );
}

export default ListShell;
