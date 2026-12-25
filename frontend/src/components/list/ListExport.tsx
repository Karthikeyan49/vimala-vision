import { useState, type ReactNode } from "react";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ServerList } from "@/hooks/useServerList";
import { pickValue, type ExportSpec } from "@/lib/exportColumns";
import type { ExportColumn, WorkbookOptions } from "@/lib/exportCsv";
import { todayIso } from "@/lib/format";

/**
 * A list page's ⋮ beside its primary button, with Export inside it
 *: the popup picks the columns and their order,
 * a date range where the list has one, and Excel. A server list
 * exports every row matching its filters; a client list exports what it holds.
 */
export function ListExport<T>({
  spec,
  list,
  rows,
  footerRows,
  children,
}: {
  spec: ExportSpec;
  list?: Pick<ServerList<T>, "rows" | "fetchAll" | "pagination">;
  rows?: T[];
  footerRows?: (rows: T[], columns: Array<ExportColumn<T>>) => WorkbookOptions["footerRows"];
  /** Further ⋮ items for the page, below Export. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const date = spec.date;
  return (
    <>
      <ExportMenu onExport={() => setOpen(true)} ariaLabel={`More ${spec.title.toLowerCase()} actions`}>{children}</ExportMenu>
      {open && (
        <ExportDialog<T>
          open
          onOpenChange={setOpen}
          reportKey={spec.key}
          title={spec.title}
          filename={`${spec.key}-${todayIso()}`}
          columns={spec.columns}
          rows={list?.rows ?? rows ?? []}
          fetchAll={list?.fetchAll}
          totalRows={list?.pagination?.total ?? rows?.length}
          footerRows={footerRows}
          dateRange={date ? { label: date.label, value: (row: T) => { const v = pickValue(row, date.key); return v === null || v === undefined ? null : String(v); } } : undefined}
        />
      )}
    </>
  );
}

export default ListExport;
