import { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, PackageOpen, Plus, Search, Truck, Undo2, Wrench } from "lucide-react";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { StatCard } from "@/components/StatCard";
import { TabStatusBar, type StatusTab } from "@/components/TabStatusBar";
import { PaginationBar } from "@/components/PaginationBar";
import { SortableHeader } from "@/components/SortableHeader";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import { RecordReturnDialog } from "@/components/ServiceDialogs";
import { useServerList } from "@/hooks/useServerList";
import { useDataRefresh } from "@/lib/dataRefresh";
import { serviceCaseApi } from "@/lib/api/mptv/serviceCases";
import { dash, formatDate } from "@/lib/mptv";
import { OUTCOME_LABEL, STAGE_CLASS, STAGE_LABEL, nextStepHint } from "@/lib/serviceCase";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { cn } from "@/lib/utils";
import type { ServiceCase } from "@/types/mptv/serviceCases";
import type { ExportColumn } from "@/lib/exportCsv";

type Tab = "open" | "received" | "at_service" | "serviced" | "closed" | "any";

const EXPORT_COLUMNS: Array<ExportColumn<ServiceCase>> = [
  { key: "case",     label: "Case",           value: (r) => r.case_code },
  { key: "unit",     label: "Unit",           value: (r) => r.unit_code ?? "" },
  { key: "item",     label: "Item",           value: (r) => r.item_name },
  { key: "party",    label: "Returned by",    value: (r) => r.party_name ?? "" },
  { key: "issued",   label: "Serial given",   value: (r) => r.issued_serial ?? "" },
  { key: "current",  label: "Serial now",     value: (r) => r.current_serial ?? "" },
  { key: "mismatch", label: "Serial mismatch", value: (r) => (r.serial_mismatch ? "Yes" : "No") },
  { key: "stage",    label: "Stage",          value: (r) => STAGE_LABEL[r.status] },
  { key: "outcome",  label: "Outcome",        value: (r) => (r.outcome ? OUTCOME_LABEL[r.outcome] : "") },
  { key: "centre",   label: "Service centre", value: (r) => r.service_centre },
  { key: "problem",  label: "Problem",        value: (r) => r.problem ?? "" },
  { key: "received", label: "Received on",    value: (r) => r.received_on ?? "" },
  { key: "sent",     label: "Sent on",        value: (r) => r.sent_on ?? "", offByDefault: true },
  { key: "back",     label: "Back on",        value: (r) => r.back_on ?? "", offByDefault: true },
  { key: "closed",   label: "Closed on",      value: (r) => r.closed_on ?? "", offByDefault: true },
  { key: "replacement", label: "Replacement given", value: (r) => r.replacement_code ?? "", offByDefault: true },
  { key: "sale",     label: "Sale",           value: (r) => r.sale_code ?? "", offByDefault: true },
];

/**
 * Returns & Service — every sold unit that came back with a problem, and where
 * it is on its way through: received into inventory, out at a service centre,
 * back, and finally handed back, restocked, set aside as Old stock or scrapped.
 */
export default function ServiceCases() {
  const navigate = useNavigate();
  const [returnOpen, setReturnOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  // Opens on the cases still in progress. "any" is the everything tab — the
  // server ignores a status it does not know, which is what makes it "all".
  const fetchRows = useCallback(
    (params: Record<string, string>) => serviceCaseApi.list({ ...params, status: params.status || "open" }),
    [],
  );
  const list = useServerList<ServiceCase>(fetchRows, {
    defaultSort: "updated",
    defaultDir: "desc",
    filterKeys: ["status", "mismatch"],
  });
  useDataRefresh(["service", "machines"], list.reload);

  const summary = list.pagination?.summary ?? {};
  const open = (summary.received ?? 0) + (summary.at_service ?? 0) + (summary.serviced ?? 0);
  const tab = (list.filters.status || "open") as Tab;
  const mismatchOnly = list.filters.mismatch === "1";

  const tabs: StatusTab<Tab>[] = [
    { value: "open",       label: "Open",              count: open },
    { value: "received",   label: "Received",          count: summary.received ?? 0 },
    { value: "at_service", label: "At service centre", count: summary.at_service ?? 0 },
    { value: "serviced",   label: "Back from service", count: summary.serviced ?? 0 },
    { value: "closed",     label: "Closed",            count: summary.closed ?? 0 },
    { value: "any",        label: "All" },
  ];

  return (
    <RecordListPage>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Returns &amp; Service</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Sold units back with a problem — out to a service centre, back in, and where they end up.
            The serial is checked at every turn.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => setReturnOpen(true)}>
            <Plus className="h-4 w-4" /> Record a return
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More returns actions" />
        </div>
      </div>

      <ExportDialog
        open={exportOpen} onOpenChange={setExportOpen}
        reportKey="service-cases"
        title="Returns & Service"
        filename={`mptv-returns-service-${new Date().toISOString().slice(0, 10)}`}
        columns={EXPORT_COLUMNS}
        rows={list.rows}
        fetchAll={list.fetchAll}
      />

      <RecordReturnDialog
        open={returnOpen}
        onOpenChange={setReturnOpen}
        onDone={(created) => { setReturnOpen(false); navigate(`/inventory/service/${created.id}`); }}
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard title="Received" value={String(summary.received ?? 0)} subtitle="in inventory, to send out"
                  icon={PackageOpen} accent="amber" subtitleColor={(summary.received ?? 0) > 0 ? "primary" : "muted"} />
        <StatCard title="At service centre" value={String(summary.at_service ?? 0)} subtitle="waiting to come back"
                  icon={Truck} accent="violet" />
        <StatCard title="Back from service" value={String(summary.serviced ?? 0)} subtitle="to hand back or decide"
                  icon={Undo2} accent="sky" subtitleColor={(summary.serviced ?? 0) > 0 ? "primary" : "muted"} />
        <StatCard title="Serial mismatches" value={String(summary.mismatch_open ?? 0)} subtitle="on open cases"
                  icon={AlertTriangle} accent="rose" subtitleColor={(summary.mismatch_open ?? 0) > 0 ? "primary" : "muted"} />
      </div>

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-col lg:flex-row lg:items-center gap-3 justify-between">
          <TabStatusBar<Tab> tabs={tabs} active={tab} onSelect={(v) => list.setFilter("status", v === "open" ? "" : v)} />
          <div className="flex flex-col sm:flex-row gap-2">
            <Button type="button" size="sm" variant={mismatchOnly ? "default" : "outline"} className="h-9"
                    onClick={() => list.setFilter("mismatch", mismatchOnly ? "" : "1")}>
              <AlertTriangle className="h-4 w-4" /> Serial mismatch only
            </Button>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9 w-full sm:w-72" placeholder="Case, unit, serial, name…"
                     value={list.search} onChange={(e) => list.setSearch(e.target.value)} />
            </div>
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <SortableHeader label="Case" sortKey="case_code" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Unit" />
                <SortableHeader label="Returned by" />
                <SortableHeader label="Serial" />
                <SortableHeader label="Stage" sortKey="status" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Received" sortKey="received_on" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Service centre" />
              </tr>
            </thead>
            <tbody>
              {list.initialLoading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 7 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-24" /></td>
                  ))}
                </tr>
              ))}

              {!list.initialLoading && list.rows.length === 0 && (
                <EmptyTableRow
                  colSpan={7}
                  message={list.isFiltered || tab !== "open"
                    ? "No case matches that"
                    : "Nothing is back for service. Record a return when a sold unit comes back with a problem."}
                />
              )}

              {!list.initialLoading && list.rows.map((r) => (
                <tr key={r.id} className={ROW_OPEN_CLASS} {...rowOpenProps(() => navigate(`/inventory/service/${r.id}`))}>
                  <td className="py-3 px-4 font-medium text-card-foreground whitespace-nowrap">{r.case_code}</td>
                  <td className="py-3 px-4">
                    <p className="text-card-foreground">{dash(r.unit_code)}</p>
                    <p className="text-xs text-muted-foreground">{r.item_name}</p>
                  </td>
                  <td className="py-3 px-4">
                    <p className="text-card-foreground">{r.party_name ?? (r.source === "old_stock" ? "Old stock" : "—")}</p>
                    {r.party_code && <p className="text-xs text-muted-foreground">{r.party_code}</p>}
                  </td>
                  <td className="py-3 px-4 tabular-nums">
                    <span className="inline-flex items-center gap-1.5 text-card-foreground">
                      {dash(r.current_serial)}
                      {r.serial_mismatch && (
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-600" aria-label="Serial mismatch" />
                      )}
                    </span>
                    {r.serial_mismatch && r.issued_serial && r.issued_serial !== r.current_serial && (
                      <p className="text-xs text-muted-foreground">given {r.issued_serial}</p>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <Badge className={cn("border whitespace-nowrap", STAGE_CLASS[r.status])}>
                      {r.status === "closed" && r.outcome ? OUTCOME_LABEL[r.outcome] : STAGE_LABEL[r.status]}
                    </Badge>
                    {r.status !== "closed" && (
                      <p className="mt-1 text-xs text-muted-foreground">{nextStepHint(r.status)}</p>
                    )}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap text-card-foreground">{formatDate(r.received_on)}</td>
                  <td className="py-3 px-4 text-muted-foreground">
                    {r.service_centre ? (
                      <span className="inline-flex items-center gap-1.5"><Wrench className="h-3.5 w-3.5" />{r.service_centre}</span>
                    ) : "—"}
                  </td>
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
