import { useId, useMemo, type ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { SortableHeader } from "@/components/SortableHeader";
import { sortDirLabel, sortKindOf } from "@/components/list/listSortHelpers";
import { useTableSort, type ClientSortValue } from "@/hooks/useTableSort";
import { useTableCards } from "@/hooks/useTableCards";
import { FieldLabelContext } from "@/lib/fieldLabel";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { cn } from "@/lib/utils";
import type { SortDir } from "@/types/common";
import "@/styles/card-table.css";

export interface MiniColumn<T> {
  label: string;
  render: (row: T) => ReactNode;
  align?: "right" | "left";
  /** Tailwind width for a column holding a box ("w-36" for an amount), as in LineEditor; text columns grow. */
  width?: string;
  /** The heading sorts the rows in the browser. */
  sortKey?: string;
  /** What to sort by; left out: `row[sortKey]`. */
  sortValue?: (row: T) => ClientSortValue;
}

/**
 * The small table inside a record or a pop-up (lines, receipts, a ledger): no search, no pager. Where it does not fit
 * (a phone, a side column) each row becomes a card, so nothing scrolls sideways.
 */
export function MiniTable<T>({ rows, columns, empty = "Nothing yet", onRowClick, footer, defaultSort = null, defaultDir = "desc", tieBreaker }: {
  rows: T[];
  columns: MiniColumn<T>[];
  empty?: ReactNode;
  /** Makes each row open something (a quotation, a document); Enter works on a focused row. */
  onRowClick?: (row: T) => void;
  /** Totals under the table, right-aligned like a printed bill; `strong` for the grand total. */
  footer?: { label: ReactNode; value: ReactNode; strong?: boolean }[];
  defaultSort?: string | null;
  defaultDir?: SortDir;
  tieBreaker?: (row: T) => ClientSortValue;
}) {
  // A box in a cell ("Now", "Qty") is named by its column heading, as a Field's label names its control.
  const uid = useId();
  const accessors = useMemo(() => {
    const map: Record<string, (row: T) => ClientSortValue> = {};
    for (const c of columns) if (c.sortKey && c.sortValue) map[c.sortKey] = c.sortValue;
    return map;
  }, [columns]);
  const { rows: sorted, sort, dir, toggleSort } = useTableSort(rows, { defaultSort, defaultDir, accessors, tieBreaker });
  const { box, cards } = useTableCards(`${rows.length}|${columns.map((c) => c.label).join("|")}`);
  if (!rows.length) return <p data-mini-empty="" className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{empty}</p>;

  // Cards have no headings to click, so the order gets a button of its own there.
  const orderCol = cards && rows.length > 1 ? columns.find((c) => c.sortKey && c.sortKey === sort) ?? columns.find((c) => c.sortKey && sortKindOf(c, c.sortKey) === "date") : undefined;
  const orderKind = orderCol ? sortKindOf(orderCol, orderCol.sortKey!) : "date";
  const ordered = !!orderCol && sort === orderCol.sortKey;
  return (
    <div data-mini-table="" className="min-w-0 rounded-lg border">
      {orderCol && (
        <div className="flex justify-end border-b px-2 py-1">
          <button type="button" data-mini-sort="" onClick={() => toggleSort(orderCol.sortKey!)}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {ordered && dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
            {ordered ? `${orderCol.label}: ${sortDirLabel(orderKind, dir)}` : `Sort by ${orderCol.label}`}
          </button>
        </div>
      )}
      <div ref={box} data-card-table="" data-cards={cards ? "" : undefined} className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            {/* Keyed by position: several columns may share a label (two unlabelled action columns, for one). */}
            <tr>{columns.map((c, ci) => (
              <SortableHeader key={ci} id={c.label ? `${uid}-col${ci}` : undefined} label={c.label} sortKey={c.sortKey} activeSort={sort} dir={dir}
                onSort={c.sortKey ? toggleSort : undefined} align={c.align} className={cn("whitespace-nowrap", c.width)} />
            ))}</tr>
          </thead>
          <tbody>
            {sorted.map((r, i) => (
              <tr key={i} className={cn("border-t", onRowClick && ROW_OPEN_CLASS)} {...(onRowClick ? rowOpenProps(() => onRowClick(r)) : {})}>
                {columns.map((c, ci) => {
                  const cell = c.render(r);
                  // A date or a number like BILL-0061 is never broken over two lines.
                  const whole = typeof cell === "string" && /^[A-Z\d]+(-\d+)+$/.test(cell);
                  return (
                    <td key={ci} data-label={c.label || undefined} data-control={c.label ? undefined : ""} className={cn("px-3 py-2 align-top", c.width, whole && "whitespace-nowrap", c.align === "right" && "text-right tabular-nums sm:whitespace-nowrap")}>
                      <FieldLabelContext.Provider value={c.label ? { labelId: `${uid}-col${ci}`, descId: null } : null}>{cell}</FieldLabelContext.Provider>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!!footer?.length && (
        <dl data-mini-totals="" className="ml-auto w-full max-w-sm space-y-1.5 px-4 py-3 text-sm">
          {footer.map((f, i) => (
            <div key={i} className={cn("flex justify-between gap-6", f.strong && "border-t pt-2 text-base font-semibold")}>
              <dt className={f.strong ? undefined : "text-muted-foreground"}>{f.label}</dt>
              <dd className={cn("tabular-nums", f.strong && "text-primary")}>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export default MiniTable;
