import { useMemo, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Bookmark, Building2, ExternalLink, FileDown, FileSpreadsheet, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ItemPicker, PartyPicker, SchoolSelect, StaffSelect } from "@/components/erp/Pickers";
import { DateInput, DateRangeInput, MonthInput, NumberStepper } from "@/components/forms";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { SortableHeader } from "@/components/SortableHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import type { ItemType, SortDir } from "@/types/common";
import { compareClientValues } from "@/hooks/useClientSort";
import { MoreFilters } from "@/components/raymond/ListFilters";
import { ListSortControl } from "@/components/raymond/ListSortControl";
import { useFetch } from "@/hooks/useRecord";
import type { ServerList } from "@/hooks/useServerList";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { downloadCsv, downloadXlsx } from "@/lib/exportCsv";
import { formatDate, monthStartIso, todayIso } from "@/lib/format";
import {
  buildPdfPayload,
  buildReportFooterRows,
  buildXlsxColumns,
  formatReportCell,
  formatTotalValue,
  isNumericReportCol,
  type ReportColumn,
  type ReportRow,
} from "@/lib/reportExport";
import { reportPdf } from "@/lib/reportPdf";
import { UOM_LONG, qty } from "@/lib/units";
import { monthWord } from "@/pages/accounts/words";

type PeriodMode = "range" | "month" | "as_of" | "snapshot";
interface GroupOption { value: string; label: string }
interface Result {
  key: string;
  title: string;
  description?: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  basis?: "period" | "balance";
  basis_label?: string;
  period_mode?: PeriodMode;
  period_month?: string;
  company_wide?: boolean;
  supported_filters?: string[];
  group_by_options?: GroupOption[];
  party_role?: "customer" | "vendor" | "any" | null;
  formula?: string;
  totals: Record<string, unknown> & { by_unit?: Record<string, number> };
}

interface PosDevice { id: number; name: string; location_id?: number | null; location_name?: string }

const monthEndIso = (ym: string): string => {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return todayIso();
  const last = new Date(Date.UTC(y, m, 0));
  return last.toISOString().slice(0, 10);
};

const totalLabel = (key: string): string => {
  const words = key.replace(/_/g, " ").replace(/vendor/g, "supplier");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** On is the normal state, so the Filters button counts it only when it is off. */
function ReturnsSwitch({ on, onSet }: { on: boolean; onSet: (on: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <Switch checked={on} onCheckedChange={onSet} /> Include returns
    </label>
  );
}

const FILTER_KEYS = [
  "from", "to", "location_ids", "school_id", "party_id", "item_id", "category", "channel",
  "include_returns", "group_by", "days", "device_id", "staff_id", "user_id", "season",
] as const;

/** One report of the hub: metadata-driven filters, URL/saved-view preservation, table, per-unit totals, Excel / CSV / PDF export. */
export default function ReportView() {
  const { key } = useParams();
  const [params, setParams] = useSearchParams();
  const { stockLocations, options, business } = useReference();
  const { user } = useAuth();

  // Preserve every recognized report query parameter (GA4A-22) — never discard party_id, item_id, group_by, days, device_id, staff_id, user_id or season.
  const f = useMemo(() => {
    const out: Record<string, string> = {
      from: params.get("from") ?? monthStartIso(),
      to: params.get("to") ?? todayIso(),
      location_ids: params.get("location_ids") ?? params.get("location_id") ?? "",
      school_id: params.get("school_id") ?? "",
      party_id: params.get("party_id") ?? "",
      item_id: params.get("item_id") ?? "",
      category: params.get("category") ?? "",
      channel: params.get("channel") ?? "",
      include_returns: params.get("include_returns") ?? "1",
      group_by: params.get("group_by") ?? "",
      days: params.get("days") ?? "",
      device_id: params.get("device_id") ?? "",
      staff_id: params.get("staff_id") ?? "",
      user_id: params.get("user_id") ?? "",
      season: params.get("season") ?? "",
    };
    return out;
  }, [params]);

  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    if (k === "location_ids") p.delete("location_id");
    setParams(p, { replace: true });
  };

  const setMany = (updates: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(updates)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p, { replace: true });
  };

  const { data, loading } = useFetch<Result>(`/reports/${key}`, f);
  const supported = useMemo(() => new Set(data?.supported_filters ?? ["from", "to", "location_ids"]), [data?.supported_filters]);
  const wantsDevices = supported.has("device_id");
  const { data: devices } = useFetch<PosDevice[]>(wantsDevices ? "/pos/devices" : null);
  const visibleDevices = useMemo(() => {
    const loc = Number(f.location_ids);
    const all = devices ?? [];
    return loc > 0 ? all.filter((d) => d.location_id === loc) : all;
  }, [devices, f.location_ids]);

  const [saveOpen, setSaveOpen] = useState(false);
  const [viewName, setViewName] = useState("");
  const mine = useMemo(() => stockLocations.filter((l) => user?.all_locations || (user?.locations ?? []).some((x) => x.id === l.id)), [stockLocations, user]);
  const hasOpen = (data?.rows ?? []).some((r) => !!r._open);

  const periodMode: PeriodMode = data?.period_mode ?? (data?.basis === "balance" ? "snapshot" : "range");
  const periodMonth = data?.period_month ?? f.to.slice(0, 7);
  const periodLabel = periodMode === "month"
    ? monthWord(periodMonth)
    : periodMode === "as_of"
      ? `As on ${formatDate(f.to)}`
      : periodMode === "snapshot"
        ? `As on ${formatDate(todayIso())}`
        : `${formatDate(f.from)} – ${formatDate(f.to)}`;

  const fileSuffix = periodMode === "month" ? periodMonth : periodMode === "as_of" ? f.to : `${f.from}-${f.to}`;

  const exportXlsx = () => {
    if (!data) return;
    const cols = buildXlsxColumns(data.columns);
    const { xlsxFooter } = buildReportFooterRows(data);
    downloadXlsx(`${data.key}-${fileSuffix}`, data.title.slice(0, 31), cols, data.rows, { footerRows: xlsxFooter });
  };

  const exportCsv = () => {
    if (!data) return;
    const cols = buildXlsxColumns(data.columns);
    const { xlsxFooter } = buildReportFooterRows(data);
    downloadCsv(`${data.key}-${fileSuffix}`, cols, data.rows, { footerRows: xlsxFooter });
  };

  const exportPdf = async () => {
    if (!data) return;
    try {
      const payload = buildPdfPayload(data);
      await reportPdf({
        shopName: business?.name ?? "RV Clothing",
        shopLine: business?.address,
        title: data.title,
        period: periodLabel,
        columns: payload.columns,
        rows: payload.rows,
        totals: payload.totals,
        summaryRows: payload.summaryRows,
        filename: `${data.key}-${fileSuffix}`,
      });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const savedFilters = useMemo(() => {
    const out: Record<string, string> = {};
    for (const k of FILTER_KEYS) {
      if (f[k] && (supported.has(k) || params.has(k))) out[k] = f[k];
    }
    return out;
  }, [f, supported, params]);

  const moneyKeys = new Set((data?.columns ?? []).filter((c) => c.type === "money").map((c) => c.key));
  const partyPickerRole = data?.party_role === "vendor" ? "supplier" : data?.party_role === "customer" ? "customers" : undefined;
  const channelOptions = useMemo(() => [
    { value: "counter", label: "Counter & stalls (all POS)" },
    { value: "retail_pos", label: "Retail shops (POS)" },
    { value: "stall", label: "School stalls (POS)" },
    ...options("order_channels"),
  ], [options]);

  // One filter stays beside the dates (the location when the report has one); the rest go behind the Filters button.
  const filterNodes = ([
    supported.has("location_ids") && !data?.company_wide && (
      <div key="location_ids" className="w-fit min-w-[13rem] max-w-full">
        <NativeSelect
          aria-label="Location"
          value={f.location_ids}
          onChange={(v) => {
            const updates: Record<string, string> = { location_ids: v, location_id: "" };
            if (f.device_id && v && !(devices ?? []).some((d) => String(d.id) === f.device_id && String(d.location_id) === v)) {
              updates.device_id = "";
            }
            if (f.staff_id && v !== f.location_ids) updates.staff_id = "";
            setMany(updates);
          }}
          placeholder="All my locations"
          options={mine.map((l) => ({ value: String(l.id), label: l.name }))}
        />
      </div>
    ),
    supported.has("device_id") && (
      <div key="device_id" className="w-fit min-w-[12rem] max-w-full">
        <NativeSelect
          aria-label="Counter"
          value={f.device_id}
          onChange={(v) => set("device_id", v)}
          placeholder="All counters"
          options={visibleDevices.map((d) => ({ value: String(d.id), label: d.location_name ? `${d.name} (${d.location_name})` : d.name }))}
        />
      </div>
    ),
    supported.has("school_id") && (
      <div key="school_id" className="w-fit min-w-[12rem] max-w-full">
        <SchoolSelect
          aria-label="School"
          create={false}
          value={f.school_id ? Number(f.school_id) : null}
          onChange={(v) => setMany({ school_id: v ? String(v) : "", item_id: "" })}
          placeholder="All schools"
        />
      </div>
    ),
    supported.has("party_id") && (
      <div key="party_id" className="w-fit min-w-[14rem] max-w-full">
        <PartyPicker
          aria-label={data?.party_role === "vendor" ? "Supplier" : data?.party_role === "customer" ? "Customer" : "Party"}
          create={false}
          role={partyPickerRole}
          value={f.party_id ? Number(f.party_id) : null}
          onChange={(p) => set("party_id", p ? String(p.id) : "")}
          placeholder={data?.party_role === "vendor" ? "All suppliers" : data?.party_role === "customer" ? "All customers" : "All parties"}
        />
      </div>
    ),
    supported.has("item_id") && (
      <div key="item_id" className="w-fit min-w-[14rem] max-w-full">
        <ItemPicker
          aria-label="Item"
          create={false}
          types={f.category ? [f.category as ItemType] : undefined}
          schoolId={f.school_id ? Number(f.school_id) : null}
          value={f.item_id ? Number(f.item_id) : null}
          onChange={(it) => set("item_id", it ? String(it.id) : "")}
          placeholder="All items (specific)"
        />
      </div>
    ),
    supported.has("category") && (
      <div key="category" className="w-fit min-w-[11rem] max-w-full">
        <NativeSelect
          aria-label="Item type"
          value={f.category}
          onChange={(v) => setMany({ category: v, item_id: "" })}
          placeholder="All item types"
          options={options("item_types")}
        />
      </div>
    ),
    supported.has("channel") && (
      <div key="channel" className="w-fit min-w-[12rem] max-w-full">
        <NativeSelect aria-label="Channel" value={f.channel} onChange={(v) => set("channel", v)} placeholder="All channels" options={channelOptions} />
      </div>
    ),
    supported.has("group_by") && (data?.group_by_options?.length ?? 0) > 0 && (
      <div key="group_by" className="w-fit min-w-[12rem] max-w-full">
        <NativeSelect aria-label="Group by" value={f.group_by} onChange={(v) => set("group_by", v)} options={data!.group_by_options!} />
      </div>
    ),
    supported.has("days") && (
      <div key="days" className="w-36">
        <NumberStepper aria-label="Days threshold" uom="days" min={1} max={3650} value={f.days} onChange={(v) => set("days", v)} placeholder="90" />
      </div>
    ),
    supported.has("staff_id") && (
      <div key="staff_id" className="w-fit min-w-[12rem] max-w-full">
        <StaffSelect
          aria-label="Staff"
          create={false}
          locationId={f.location_ids ? Number(f.location_ids) : null}
          value={f.staff_id ? Number(f.staff_id) : null}
          onChange={(v) => set("staff_id", v ? String(v) : "")}
          placeholder="All staff"
        />
      </div>
    ),
    supported.has("season") && (
      <div key="season" className="w-36">
        <Input aria-label="Season" value={f.season} onChange={(e) => set("season", e.target.value)} placeholder="Season (2026-27)" />
      </div>
    ),
    supported.has("include_returns") && (
      <ReturnsSwitch key="include_returns" on={f.include_returns !== "0"} onSet={(v) => set("include_returns", v ? "1" : "0")} />
    ),
  ] as ReactNode[]).filter(Boolean);
  const mainFilters = filterNodes.slice(0, 1);
  const moreFilters = filterNodes.slice(1);
  const filterState = {
    filters: f,
    activeFilters: FILTER_KEYS.filter((k) => k !== "from" && k !== "to" && supported.has(k) && !!f[k] && !(k === "location_ids" && data?.company_wide) && !(k === "include_returns" && f[k] !== "0")),
    resetFilters: (keys: string[]) => setMany(Object.fromEntries(keys.map((k) => [k, ""]))),
  } as unknown as ServerList<unknown>;

  return (
    <Screen code="AC-03" title={data?.title ?? "Report"} description={data?.description ?? "Run a report with the shared filters; the export uses exactly these figures."}
      actions={<>
        <Button variant="outline" disabled={!data?.rows.length} onClick={exportXlsx}><FileSpreadsheet className="h-4 w-4" /> Excel</Button>
        <Button variant="outline" disabled={!data?.rows.length} onClick={exportPdf}><FileDown className="h-4 w-4" /> PDF</Button>
        <Button variant="outline" onClick={() => setSaveOpen(true)}><Bookmark className="h-4 w-4" /> Save view</Button>
        <Button variant="outline" disabled={!data?.rows.length} onClick={exportCsv}><FileText className="h-4 w-4" /> CSV</Button>
        <Button variant="outline" asChild><Link to="/reports"><ArrowLeft className="h-4 w-4" /> Reports Hub</Link></Button>
      </>}>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 shadow-sm" data-testid="report-filters">
        {periodMode === "month" && (
          <div className="w-fit min-w-[11rem]">
            <MonthInput
              aria-label="Report month"
              value={periodMonth}
              onChange={(ym) => {
                if (!ym) return;
                setMany({ from: `${ym}-01`, to: monthEndIso(ym) });
              }}
            />
          </div>
        )}
        {periodMode === "as_of" && (
          <div className="w-fit min-w-[11rem]">
            <DateInput aria-label="As on date" value={f.to} onChange={(v) => set("to", v)} />
          </div>
        )}
        {periodMode === "range" && (supported.has("from") || supported.has("to")) && (
          <DateRangeInput
            from={f.from}
            to={f.to}
            onChange={(from, to) => setMany({ from, to })}
          />
        )}
        {mainFilters}
        <MoreFilters list={filterState} main={mainFilters} more={moreFilters} />
        {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading" />}
      </div>
      {data && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" data-testid="report-basis">
          <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 font-medium ${data.basis === "balance" ? "border-warning/50 bg-warning/10 text-warning" : "border-primary/35 bg-primary/10 text-accent-foreground"}`}>
            {data.basis_label ?? (data.basis === "balance" ? "Current balances" : "Period figures")}
          </span>
          {data.company_wide && (
            <span className="inline-flex items-center gap-1 rounded-full border bg-muted px-2.5 py-0.5 font-medium text-foreground">
              <Building2 className="h-3 w-3" /> All locations (company-wide)
            </span>
          )}
          <span>
            {periodMode === "month"
              ? `Shows the full month of ${monthWord(periodMonth)} (selected from the To date).`
              : periodMode === "as_of"
                ? `Shows balances as on ${formatDate(f.to)}.`
                : periodMode === "snapshot"
                  ? "Shows what stands today — the From / To dates do not change these figures."
                  : `Shows what happened between ${formatDate(f.from)} and ${formatDate(f.to)}.`}
          </span>
          {data.formula && <span className="basis-full text-foreground/80">How it is worked out: {data.formula}</span>}
        </div>
      )}
      {data && Object.keys(data.totals).length > 0 && (
        <div data-testid="report-totals">
          <FigureRow items={[
            ...Object.entries(data.totals.by_unit ?? {}).map(([u, n]) => ({ label: UOM_LONG[u] ?? (u || "Qty"), value: qty(n, u) })),
            ...Object.entries(data.totals).filter(([k]) => k !== "by_unit").map(([k, v]) => ({ label: totalLabel(k), value: formatTotalValue(k, v, moneyKeys) })),
          ]} />
        </div>
      )}
      <ReportResultsTable key={key} data={data} hasOpen={hasOpen} />
      {saveOpen && (
        <FormDialog open onOpenChange={setSaveOpen} title="Save this view" size="sm" submitLabel="Save view"
          onSubmit={async () => api.post("/report-views", { name: viewName, report_key: key, filters: savedFilters })}>
          <Field label="Name" required><Input value={viewName} onChange={(e) => setViewName(e.target.value)} placeholder="Karur shop — this month" /></Field>
        </FormDialog>
      )}
    </Screen>
  );
}

function ReportResultsTable({ data, hasOpen }: { data: Result | null | undefined; hasOpen: boolean }) {
  const [params, setParams] = useSearchParams();
  const sortable = (data?.columns ?? []).filter((c) => c.type === "date" || c.type === "datetime").map((c) => ({ label: c.label, sortKey: c.key }));
  const requestedSort = params.get("sort");
  const sort = sortable.find((c) => c.sortKey === requestedSort)?.sortKey;
  const dir: SortDir = params.get("dir") === "asc" ? "asc" : "desc";
  const rows = data?.rows;
  const sortedRows = useMemo(() => {
    if (!rows || !sort) return rows ?? [];
    return [...rows].sort((a, b) => compareClientValues(String(a[sort] ?? ""), String(b[sort] ?? ""), dir));
  }, [rows, sort, dir]);
  const setOrder = (key: string, nextDir: SortDir) => {
    const next = new URLSearchParams(params);
    next.set("sort", key);
    next.set("dir", nextDir);
    setParams(next, { replace: true });
  };
  const toggleSort = (key: string) => setOrder(key, sort === key && dir === "desc" ? "asc" : "desc");
  return (
    <div className="space-y-2">
      {sortable.length > 0 && (data?.rows.length ?? 0) > 1 && (
        <div className="flex justify-end"><ListSortControl columns={sortable} sort={sort ?? ""} dir={dir} onSort={setOrder} /></div>
      )}
      <div className="overflow-x-auto rounded-xl border bg-card shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              {(data?.columns ?? []).map((c) => (
                <SortableHeader
                  key={c.key}
                  label={c.label}
                  sortKey={c.type === "date" || c.type === "datetime" ? c.key : undefined}
                  activeSort={sort}
                  dir={dir}
                  onSort={c.type === "date" || c.type === "datetime" ? toggleSort : undefined}
                  align={isNumericReportCol(c.type) ? "right" : "left"}
                  className="whitespace-nowrap px-2 py-2"
                />
              ))}
              {hasOpen && <th className="w-8 px-2 py-2" aria-label="Open the list" />}
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((r, i) => (
              <tr key={i} className={`border-t hover:bg-muted/20 ${r.is_group ? "bg-muted/30 font-semibold" : ""}`}>
                {data!.columns.map((c) => {
                  const link = r._links?.[c.key];
                  return (
                    <td key={c.key} className={`px-2 py-2 ${isNumericReportCol(c.type) ? "text-right tabular-nums" : ""}`}>
                      {link ? <Link to={link} className="text-primary hover:underline">{formatReportCell(c, r[c.key])}</Link> : formatReportCell(c, r[c.key])}
                    </td>
                  );
                })}
                {hasOpen && (
                  <td className="px-2 py-2 text-right">
                    {r._open ? (
                      <Link to={r._open} className="inline-flex items-center text-primary hover:underline" title="Open the list behind this row">
                        <ExternalLink className="h-3.5 w-3.5" />
                      </Link>
                    ) : null}
                  </td>
                )}
              </tr>
            ))}
            {data && !data.rows.length && (
              <tr>
                <td colSpan={data.columns.length + (hasOpen ? 1 : 0)} className="px-3 py-10 text-center text-muted-foreground">
                  Nothing for these filters
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
