import { lazy, Suspense, useState, type ReactNode } from "react";
import { ExportMenu } from "@/components/ExportMenu";
import type { ServerList } from "@/hooks/useServerList";
import { todayIso } from "@/lib/format";

/** One column of an exported file: [id, heading, value]. */
export type ExportCol<T> = [key: string, label: string, value: (row: T) => string | number | null | undefined];
export interface ExportSpec<T> { key: string; title: string; columns: ExportCol<T>[]; date?: { label: string; value: (row: T) => string | null } }

// The spreadsheet library is large: loaded only when somebody exports.
const ExportDialog = lazy(() => import("@/components/ExportDialog").then((m) => ({ default: m.ExportDialog as (p: any) => JSX.Element })));

/** The ⋮ beside a page's main button, with "Export as Excel". A server list exports every row that fits its filters, not one page. */
export function ListExport<T>({ spec, list, rows, children }: {
  spec: ExportSpec<T>;
  list?: Pick<ServerList<T>, "rows" | "fetchAll" | "pagination">;
  rows?: T[];
  /** More ⋮ lines for the page, below Export. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ExportMenu onExport={() => setOpen(true)} ariaLabel={`More ${spec.title.toLowerCase()} actions`}>{children}</ExportMenu>
      {open && (
        <Suspense fallback={null}>
          <ExportDialog open onOpenChange={setOpen} reportKey={spec.key} title={spec.title} filename={`${spec.key}-${todayIso()}`} columns={spec.columns.map(([key, label, value]) => ({ key, label, value }))}
            rows={list?.rows ?? rows ?? []} fetchAll={list?.fetchAll} totalRows={list?.pagination?.total ?? rows?.length} dateRange={spec.date} />
        </Suspense>
      )}
    </>
  );
}

export default ListExport;
