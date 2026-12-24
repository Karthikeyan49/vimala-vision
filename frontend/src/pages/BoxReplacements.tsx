import { useCallback, useEffect, useState } from "react";
import { ArrowLeftRight, IndianRupee, Plus, Repeat, Search } from "lucide-react";
import { toast } from "sonner";
import { ListAvatar } from "@/components/ListAvatar";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { StatCard } from "@/components/StatCard";
import { PaginationBar } from "@/components/PaginationBar";
import { SortableHeader } from "@/components/SortableHeader";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import { useServerList } from "@/hooks/useServerList";
import { operatorApi } from "@/lib/api/mptv/operators";
import { operatorDuesApi } from "@/lib/api/mptv/sales";
import { ReplacementDialog } from "@/pages/OperatorDues";
import { dash, formatDate, inr } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Operator } from "@/types/mptv/operators";
import type { BoxReplacement } from "@/types/mptv/sales";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * Box adjustments — every box that came back, and what went out in its place.
 *
 * The register already existed in the database (migration 148) and was already
 * being written to by the Operator Dues page. It was readable at
 * GET /admin/box-replacements and NOTHING opened it, so the one question the
 * table exists to answer — "we swapped this operator's box, when, and which
 * unit did they get" — had no screen. Worse, the endpoint had no response
 * statement at all: it ran the query and returned an empty body. Both are
 * fixed; this page is what reads it.
 *
 * TWO KINDS OF ROW, and they are not variations of one thing:
 *
 *   swap  a faulty box came back and a unit of ours went out. Stock moves, no
 *         money changes hands, and the operator's balance is untouched.
 *   cash  no replacement was available, so the operator was paid instead. No
 *         stock moves and the money lands on their ledger as a credit — which
 *         is why a cash row can leave MP TV owing an operator.
 *
 * The desk calls both of them adjustments, so that is the word on the page;
 * the mode column is what separates them.
 */
export default function BoxReplacements() {
  const [operators, setOperators] = useState<Operator[]>([]);
  const [addOpen, setAddOpen]     = useState(false);
  const [exportOpen, setExport]   = useState(false);

  const fetchRows = useCallback(
    (params: Record<string, string>) => operatorDuesApi.replacements(params),
    [],
  );
  const list = useServerList<BoxReplacement>(fetchRows, {
    defaultSort: "replaced_on",
    defaultDir: "desc",
    filterKeys: ["mode", "operator_id"],
  });

  useEffect(() => {
    operatorApi.list({ status: "active", per_page: "all" })
      .then((r) => setOperators(r.data ?? []))
      // The list is only needed to record a new one; losing it costs the
      // dialog's operator picker, not the register.
      .catch(() => undefined);
  }, []);

  // Counted off the page in view, and said so. Summing every cash payout ever
  // made would need its own endpoint, and quoting a page total as if it were
  // the lifetime figure is the kind of number that gets repeated in a meeting.
  const swaps    = list.rows.filter((r) => r.mode === "swap").length;
  const cashRows = list.rows.filter((r) => r.mode === "cash");
  const cashPaid = cashRows.reduce((s, r) => s + r.cash_amount, 0);

  const EXPORT_COLUMNS: Array<ExportColumn<BoxReplacement>> = [
    { key: "replaced_on", label: "Date",         value: (r) => r.replaced_on },
    { key: "operator",    label: "Operator",     value: (r) => r.operator_name ?? "" },
    { key: "code",        label: "TCCL ID", value: (r) => r.operator_code ?? "" },
    { key: "mode",        label: "Adjustment",   value: (r) => (r.mode === "swap" ? "Box swapped" : "Cash instead") },
    { key: "old",         label: "Box returned", value: (r) => r.old_code ?? r.old_serial },
    { key: "new",         label: "Box issued",   value: (r) => r.new_code ?? "" },
    { key: "new_serial",  label: "New serial",   value: (r) => r.new_serial ?? "", offByDefault: true },
    { key: "cash",        label: "Cash paid",    value: (r) => (r.mode === "cash" ? String(r.cash_amount) : "") },
    { key: "notes",       label: "Notes",        value: (r) => r.notes ?? "", offByDefault: true },
    /* The fields the matching report offers and this list did not. Already
       on the row; nothing extra is fetched to write them out. */
    { key: "old_serial",  label: "Old serial",   value: (r) => r.old_serial ?? "", offByDefault: true },
    { key: "new_serial",  label: "New serial",   value: (r) => r.new_serial ?? "", offByDefault: true },
  ];

  return (
    <RecordListPage>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Box Adjustments</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Every box an operator sent back, and what they got for it — a
            replacement unit, or cash when there was none to give.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" /> Record an adjustment
          </Button>
          <ExportMenu onExport={() => setExport(true)} ariaLabel="More adjustment actions" />
        </div>
      </div>

      <ExportDialog
        open={exportOpen} onOpenChange={setExport}
        reportKey="box-replacements"
        title="Box adjustments"
        filename={`mptv-box-adjustments-${new Date().toISOString().slice(0, 10)}`}
        columns={EXPORT_COLUMNS}
        rows={list.rows}
        fetchAll={list.fetchAll}
      />

      <ReplacementDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        operators={operators}
        onSuccess={() => { setAddOpen(false); list.reload(); toast.success("Recorded"); }}
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard title="Adjustments" value={String(list.pagination?.total ?? list.rows.length)}
                  subtitle={list.isFiltered ? "matching these filters" : "on record"}
                  icon={ArrowLeftRight} accent="sky" />
        <StatCard title="Boxes swapped" value={String(swaps)}
                  subtitle="on this page" icon={Repeat} accent="teal"
                  subtitleColor={swaps > 0 ? "primary" : "muted"} />
        <StatCard title="Paid instead of a box" value={inr(cashPaid)}
                  subtitle={cashRows.length
                    ? `${cashRows.length} payout${cashRows.length === 1 ? "" : "s"} on this page`
                    : "no cash paid on this page"}
                  icon={IndianRupee} accent="amber"
                  subtitleColor={cashPaid > 0 ? "primary" : "muted"} />
      </div>

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <h2 className="text-base font-semibold text-card-foreground">The register</h2>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9 w-full sm:w-72"
                     placeholder="Operator, or either box number…"
                     value={list.search} onChange={(e) => list.setSearch(e.target.value)} />
            </div>
            <Select value={list.filters.mode || "all"}
                    onValueChange={(v) => list.setFilter("mode", v === "all" ? "" : v)}>
              <SelectTrigger className="w-full sm:w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Both kinds</SelectItem>
                <SelectItem value="swap">Box swapped</SelectItem>
                <SelectItem value="cash">Cash instead</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <SortableHeader label="Date" sortKey="replaced_on"
                                activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Operator" sortKey="operator"
                                activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Adjustment" sortKey="mode"
                                activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Box returned" />
                <SortableHeader label="What they got" />
                <SortableHeader label="Notes" />
              </tr>
            </thead>
            <tbody>
              {list.initialLoading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 6 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-24" /></td>
                  ))}
                </tr>
              ))}

              {!list.initialLoading && list.rows.length === 0 && (
                <EmptyTableRow
                  colSpan={6}
                  message={list.isFiltered
                    ? "No adjustment matches that"
                    : "No box has been swapped or paid out yet"}
                />
              )}

              {!list.initialLoading && list.rows.map((r) => (
                <tr key={r.id} className="border-b hover:bg-muted/30 transition-colors">
                  <td className="py-3 px-4 text-card-foreground whitespace-nowrap">
                    {formatDate(r.replaced_on)}
                  </td>
                  <td className="py-3 px-4">
                    <div data-list-cell="">
                      <ListAvatar name={r.operator_name} id={r.operator_id} />
                      <p>
                        <strong>{dash(r.operator_name)}</strong>
                        {r.operator_code && <small>{r.operator_code}</small>}
                      </p>
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <Badge className={cn("border",
                      r.mode === "swap"
                        ? "bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-500/10 dark:text-teal-400 dark:border-teal-500/20"
                        : "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20")}>
                      {r.mode === "swap" ? "Box swapped" : "Cash instead"}
                    </Badge>
                  </td>
                  <td className="py-3 px-4 text-card-foreground">
                    {/* Our own unit code when we know it, the number written on
                        the box when we do not — most of these predate MP TV. */}
                    {r.old_code ?? (r.old_serial || "—")}
                    {r.old_code && r.old_serial && r.old_serial !== r.old_code && (
                      <span className="block text-xs text-muted-foreground">marked {r.old_serial}</span>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    {r.mode === "swap" ? (
                      <>
                        <span className="text-card-foreground">{dash(r.new_code)}</span>
                        {r.new_serial && (
                          <span className="block text-xs text-muted-foreground">SN {r.new_serial}</span>
                        )}
                        {r.cash_amount > 0 && (
                          <span className="block text-xs text-emerald-600 dark:text-emerald-400">
                            + {inr(r.cash_amount)} collected
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="tabular-nums font-medium text-card-foreground">
                        {inr(r.cash_amount)} paid
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-muted-foreground max-w-xs truncate">{dash(r.notes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>

        <PaginationBar
          page={list.page}
          totalPages={list.pagination?.total_pages ?? 1}
          total={list.pagination?.total ?? list.rows.length}
          onPage={list.setPage}
          perPage={list.perPage}
          onPerPage={list.setPerPage}
        />
      </div>
    </RecordListPage>
  );
}
