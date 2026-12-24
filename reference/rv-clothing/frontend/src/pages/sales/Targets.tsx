import { useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ChevronLeft, ChevronRight, Copy, ExternalLink, FileSpreadsheet, Pencil, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Screen, FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordRoute } from "@/components/erp/recordSurface";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { FieldGroup, MoneyInput, MonthInput, NumberStepper, SegmentedControl } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { downloadXlsx } from "@/lib/exportCsv";
import { formatDate, inr } from "@/lib/format";
import { versionOf } from "@/lib/editVersion";
import { StatusBadge } from "@/components/StatusBadge";

export type Dimension = "salesperson" | "school" | "channel" | "location";
export interface TargetRow {
  id: number;
  period: string;
  dimension: Dimension;
  ref_id: number | null;
  ref_value: string | null;
  ref_name: string;
  target_amount: number;
  target_qty: number | null;
  notes: string | null;
  achieved_amount: number;
  achieved_qty: number;
  remaining: number;
  pct: number | null;
  qty_pct: number | null;
}
export interface TargetData {
  period: string;
  to_period?: string;
  rows: TargetRow[];
  summary: Record<string, { target: number; achieved: number; pct: number | null }>;
  unattributed?: Record<string, { amount: number; qty: number; docs: number }>;
  basis?: string;
  month: { days: number; elapsed: number; pace_pct: number };
}

interface BreakdownDoc {
  doc_date: string;
  kind: string;
  doc_no: string;
  party: string;
  location: string;
  qty: number;
  amount: number;
  url: string;
}
interface BreakdownData {
  target: TargetRow;
  period: string;
  to_period: string;
  basis?: string;
  documents: BreakdownDoc[];
  totals: { amount: number; qty: number; count: number };
}

// eslint-disable-next-line react-refresh/only-export-components
export const DIMS: { value: Dimension; label: string }[] = [
  { value: "salesperson", label: "Salespeople" },
  { value: "school", label: "Schools" },
  { value: "channel", label: "Channels" },
  { value: "location", label: "Locations" },
];
const one = (dim: Dimension) => ({ salesperson: "Salesperson", school: "School", channel: "Channel", location: "Location" })[dim];
// eslint-disable-next-line react-refresh/only-export-components
export const thisMonth = () => new Date().toISOString().slice(0, 7);
const shift = (period: string, by: number) => {
  const [y, m] = period.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};
// eslint-disable-next-line react-refresh/only-export-components
export const monthLabel = (period: string) => new Date(`${period}-01T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });

/** Achievement against the target, with a mark for where the period's pace says it should be by now. */
function Progress({ pct, pace }: { pct: number | null; pace: number }) {
  if (pct === null) return <span className="text-muted-foreground">-</span>;
  const tone = pct >= 100 ? "bg-success" : pct >= pace ? "bg-primary" : "bg-warning";
  return (
    <span className="flex items-center justify-end gap-2">
      <span className="relative hidden h-2 w-32 overflow-hidden rounded bg-muted sm:block" title={`By today ${pace}% of the period has gone`}>
        <span className={`block h-full ${tone}`} style={{ width: `${Math.min(100, pct)}%` }} />
        {pace > 0 && pace < 100 && <span className="absolute inset-y-0 w-px bg-foreground/50" style={{ left: `${pace}%` }} />}
      </span>
      <span className={`w-14 text-right tabular-nums ${pct >= 100 ? "font-semibold text-success" : ""}`}>{pct}%</span>
    </span>
  );
}

/** SL-06 Sales Targets — monthly or multi-month targets aligned with commission attribution (D-15), with drill-down and export. */
export default function Targets({ topTabs }: { topTabs?: ReactNode }) {
  const { can } = useAuth();
  const manage = can("targets.manage");
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const initialPeriod = /^\d{4}-\d{2}$/.test(params.get("period") ?? "") ? params.get("period")! : thisMonth();
  const initialTo = /^\d{4}-\d{2}$/.test(params.get("to_period") ?? "") ? params.get("to_period")! : "";
  const [period, setPeriod] = useState(initialPeriod);
  const [toPeriod, setToPeriod] = useState(initialTo);
  const [dim, setDim] = useState<Dimension>(DIMS.some((d) => d.value === params.get("dim")) ? (params.get("dim") as Dimension) : "salesperson");
  const [channelFilter, setChannelFilter] = useState("");
  const [search, setSearch] = useState("");

  const rangeInvalid = toPeriod !== "" && toPeriod < period;
  const fetchParams = useMemo(() => ({
    period,
    ...(toPeriod && !rangeInvalid ? { to_period: toPeriod } : {}),
    dimension: dim,
    ...(dim === "channel" && channelFilter ? { channel: channelFilter } : {}),
  }), [period, toPeriod, rangeInvalid, dim, channelFilter]);

  const { data, loading, reload } = useFetch<TargetData>(rangeInvalid ? null : "/targets", fetchParams);
  const matching = data?.period === period ? data.rows.filter((r) => r.dimension === dim) : [];
  const rows = matching.filter((r) => [r.ref_name, r.notes].some((value) => value?.toLowerCase().includes(search.trim().toLowerCase())));
  const drill = matching.find((r) => r.id === Number(params.get("target")));
  const openTarget = (row: TargetRow) => {
    const next = new URLSearchParams(params);
    next.set("target", String(row.id));
    next.set("period", period);
    next.set("dim", dim);
    if (toPeriod) next.set("to_period", toPeriod); else next.delete("to_period");
    setParams(next);
  };
  const sum = data?.summary?.[dim];
  const unattr = data?.unattributed?.[dim];
  const pace = data?.month.pace_pct ?? 0;
  const isRange = Boolean(toPeriod && toPeriod > period);
  const periodTitle = isRange ? `${monthLabel(period)} – ${monthLabel(toPeriod)}` : monthLabel(period);

  const copyLast = async () => {
    try {
      const r = await api.post<{ added: number }>("/targets/copy", { from_period: shift(period, -1), to_period: period, dimension: dim });
      toast.success(r.message ?? "Copied");
      void reload();
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const remove = async (t: TargetRow) => {
    if (!(await confirmAction({ title: `Remove the target for ${t.ref_name}?`, body: "This sales target will be removed from the selected period.", confirmLabel: "Remove", destructive: true }))) return;
    try { await api.delete(`/targets/${t.id}`); toast.success("Target removed"); void reload(); } catch (e) { toast.error(errorMessage(e)); }
  };

  const exportTargets = () => {
    const fileRange = isRange ? `${period}-to-${toPeriod}` : period;
    const cols = [
      { key: "ref_name", label: "Name", value: (r: TargetRow) => r.ref_name },
      { key: "period", label: "Period", value: (r: TargetRow) => r.period },
      { key: "target_amount", label: "Target (₹)", value: (r: TargetRow) => r.target_amount },
      { key: "achieved_amount", label: "Achieved (₹)", value: (r: TargetRow) => r.achieved_amount },
      { key: "pct", label: "Achieved %", value: (r: TargetRow) => r.pct ?? "" },
      { key: "remaining", label: "To go (₹)", value: (r: TargetRow) => r.remaining },
      { key: "target_qty", label: "Target pcs", value: (r: TargetRow) => r.target_qty ?? "" },
      { key: "achieved_qty", label: "Achieved pcs", value: (r: TargetRow) => r.achieved_qty },
      { key: "notes", label: "Notes", value: (r: TargetRow) => r.notes ?? "" },
    ];
    const footerRows: Array<Array<string | number>> = sum
      ? [["Total", fileRange, sum.target, sum.achieved, sum.pct ?? "", Math.max(0, sum.target - sum.achieved), "", "", ""]]
      : [];
    downloadXlsx(`sales-targets-${dim}-${fileRange}`, `Targets ${dim}`, cols, rows, { footerRows });
  };

  if (drill) {
    const back = new URLSearchParams(params);
    back.delete("target");
    const backTo = `${pathname}?${back}`;
    return <RecordRoute backTo={backTo} backLabel="Sales Targets" code="SL-06">
      <TargetBreakdownDrawer target={drill} toPeriod={isRange ? toPeriod : ""} onClose={() => navigate(backTo)} />
    </RecordRoute>;
  }

  return (
    <Screen code="SL-06" title="Sales Targets" description="What each salesperson, school, channel and location should sell, and how far they are. Returns are taken off."
      actions={<>
        <Button variant="outline" disabled={!rows.length} onClick={exportTargets}><FileSpreadsheet className="h-4 w-4" /> Excel</Button>
        {manage && !isRange && <Button variant="outline" onClick={copyLast}><Copy className="h-4 w-4" /> Copy last month</Button>}
        {manage && <Button onClick={() => navigate(`/sales/targets/new?period=${period}&dim=${dim}`)}><Plus className="h-4 w-4" /> Set target</Button>}
      </>}>
      {topTabs}
      {rangeInvalid && (
        <div className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm text-destructive" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" /> End month must be on or after the start month.
        </div>
      )}
      <FigureRow className="sm:grid-cols-4" items={[
        { label: `Target · ${periodTitle}`, value: inr(sum?.target ?? 0, 0) },
        { label: "Achieved", value: inr(sum?.achieved ?? 0, 0), tone: sum?.pct !== null && sum?.pct !== undefined && sum.pct >= 100 ? "good" : undefined },
        { label: "Achieved %", value: sum?.pct !== null && sum?.pct !== undefined ? `${sum.pct}%` : "-", tone: sum?.pct !== null && sum?.pct !== undefined && sum.pct < pace ? "warn" : undefined },
        { label: isRange ? "Period gone" : "Month gone", value: `${data?.month.elapsed ?? 0} of ${data?.month.days ?? 0} days (${pace}%)` },
      ]} />
      {unattr && unattr.amount > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-warning/35 bg-warning/10 px-4 py-2 text-xs text-warning" data-testid="unattributed-notice">
          <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
          <span>
            Sales with {dim === "salesperson" ? "no salesperson" : "no school"} in this period: <strong>{inr(unattr.amount, 0)}</strong> across {unattr.docs} document{unattr.docs === 1 ? "" : "s"}.
          </span>
        </div>
      )}
      <div>
        <div data-list-filters="" className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3">
          <NativeSelect aria-label="Target for" value={dim} onChange={(v) => { if (v) setDim(v as Dimension); setChannelFilter(""); }}
            options={DIMS.map((d) => ({ value: d.value, label: d.label }))} />
          <div className="flex flex-wrap items-center gap-1 rounded-md border bg-background px-1 py-0.5">
            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Previous month" onClick={() => setPeriod(shift(period, -1))}><ChevronLeft className="h-4 w-4" /></Button>
            <MonthInput aria-label="Start month" quick={false} className="[&_input]:h-8 [&_input]:w-40 [&_input]:border-0 [&_input]:shadow-none" value={period} onChange={(v) => v && setPeriod(v)} />
            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Next month" onClick={() => setPeriod(shift(period, 1))}><ChevronRight className="h-4 w-4" /></Button>
            <span className="px-1 text-xs text-muted-foreground">to</span>
            <MonthInput aria-label="End month" quick={false} className="[&_input]:h-8 [&_input]:w-40 [&_input]:border-0 [&_input]:shadow-none" value={toPeriod} onChange={(v) => setToPeriod(v)} />
            {toPeriod && <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setToPeriod("")}>Clear</Button>}
          </div>
          <Input aria-label="Search targets" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search targets…" className="w-full sm:min-w-44 sm:flex-1" />
          {dim === "channel" && <Popover>
            <PopoverTrigger asChild><Button type="button" variant="field" aria-label={channelFilter ? "Filters, 1 on" : "Filters"}><SlidersHorizontal className="h-4 w-4" /> Filters{channelFilter && " (1)"}</Button></PopoverTrigger>
            <PopoverContent aria-label="Filters" align="end" className="w-80 max-w-[calc(100vw-1.5rem)] space-y-3">
              <NativeSelect
                aria-label="Filter channel"
                value={channelFilter}
                onChange={setChannelFilter}
                placeholder="All channels"
                options={[
                  { value: "retail_pos", label: "Shops" },
                  { value: "stall", label: "School stalls" },
                  { value: "counter", label: "All counters" },
                  { value: "school", label: "School orders" },
                  { value: "wholesale", label: "Wholesale" },
                  { value: "institution", label: "Institutions" },
                  { value: "website", label: "Website" },
                  { value: "retail", label: "Retail orders" },
                ]}
              />
            </PopoverContent>
          </Popover>}
        </div>
        <MiniTable rows={rows} onRowClick={openTarget} empty={loading ? "Loading…" : manage ? `No targets for ${DIMS.find((d) => d.value === dim)?.label.toLowerCase()} in ${periodTitle}. Set one, or copy last month's.` : "No targets set for this period."}
          columns={[
            {
              label: "Name",
              render: (t) => (
                <span className="font-medium text-primary">
                  {t.ref_name}
                  {t.notes && <span className="block text-xs font-normal text-muted-foreground">{t.notes}</span>}
                </span>
              ),
            },
            { label: "Target", align: "right", render: (t) => inr(t.target_amount, 0) },
            { label: "Achieved", align: "right", render: (t) => <span className="font-semibold">{inr(t.achieved_amount, 0)}</span> },
            { label: "Progress", align: "right", render: (t) => <Progress pct={t.pct} pace={pace} /> },
            { label: "To go", align: "right", render: (t) => (t.remaining > 0 ? inr(t.remaining, 0) : <StatusBadge value="done" label="Reached" />) },
            { label: "Pieces", align: "right", render: (t) => (t.target_qty ? `${t.achieved_qty} / ${t.target_qty}` : t.achieved_qty || "-") },
            ...(manage && !isRange ? [{ label: "", align: "right" as const, render: (t: TargetRow) => (
              <RowActionsMenu ariaLabel={`Actions for ${t.ref_name}`}>
                <DropdownMenuItem onSelect={() => navigate(`/sales/targets/${t.id}/edit?period=${period}&dim=${dim}`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void remove(t)}><Trash2 className="h-4 w-4" /> Remove</DropdownMenuItem>
              </RowActionsMenu>) }] : []),
          ]} />
      </div>
      <Checks items={["The small line in each bar shows where sales should be by today. Returns are taken off.", ...(data?.basis ? [data.basis] : [])]} />
    </Screen>
  );
}

function TargetBreakdownDrawer({ target, toPeriod, onClose }: { target: TargetRow; toPeriod: string; onClose: () => void }) {
  const { data, loading, error } = useFetch<BreakdownData>(`/targets/${target.id}/breakdown`, toPeriod ? { to_period: toPeriod } : {});
  return (
    <RecordDrawer
      open
      onOpenChange={(o) => !o && onClose()}
      title={target.ref_name}
      subtitle={`${one(target.dimension)} · ${toPeriod ? `${monthLabel(target.period)} – ${monthLabel(toPeriod)}` : monthLabel(target.period)}`}
      wide
      error={error}
      figures={[
        { label: "Target", value: inr(target.target_amount, 0) },
        { label: "Achieved (net)", value: inr(data?.totals.amount ?? target.achieved_amount, 0) },
        { label: "Remaining", value: inr(target.remaining, 0) },
        { label: "Documents", value: data?.totals.count ?? "—" },
      ]}
    >
      <DrawerSection title="Bills, invoices and returns">
        <MiniTable
          rows={data?.documents ?? []}
          empty={loading ? "Loading documents…" : "No invoices, counter bills or returns in this period."}
          columns={[
            { label: "Date", render: (d) => formatDate(d.doc_date) },
            { label: "Type", render: (d) => d.kind },
            { label: "Document", render: (d) => <Link to={d.url} className="inline-flex items-center gap-1 text-primary hover:underline">{d.doc_no}<ExternalLink className="h-3 w-3" /></Link> },
            { label: "Customer", render: (d) => d.party },
            { label: "Location", render: (d) => d.location },
            { label: "Qty", align: "right", render: (d) => d.qty },
            { label: "Amount", align: "right", render: (d) => <span className={d.amount < 0 ? "text-destructive" : ""}>{inr(d.amount)}</span> },
          ]}
        />
      </DrawerSection>
      {data?.basis && <Checks items={[data.basis]} />}
    </RecordDrawer>
  );
}

/** A target as the form edits it. */
// eslint-disable-next-line react-refresh/only-export-components
export const targetToForm = (t: TargetRow): Record<string, any> => ({ id: t.id, version: versionOf(t), dimension: t.dimension, ref_name: t.ref_name, target_amount: String(t.target_amount), target_qty: t.target_qty ?? "", notes: t.notes ?? "" });

/** Set or change one target — on its own page (/sales/targets/new, /sales/targets/:id/edit; TargetFormPage). */
export function TargetForm({ period, form, onClose, onDone }: { period: string; form: Record<string, any>; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState(form);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const dim = f.dimension as Dimension;
  const { data: subjects } = useFetch<{ id?: number; value?: string; label: string }[]>(f.id ? null : "/targets/subjects", { dimension: dim });
  const options = (subjects ?? []).map((s) => ({ value: String(s.id ?? s.value), label: s.label }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={f.id ? `Target for ${f.ref_name}` : `Set a target · ${monthLabel(period)}`} size="sm" onFieldErrors={setErrors}
      summary={<FormSummary rows={[
        { label: "Period", value: monthLabel(period) },
        { label: "Target", value: inr(Number(f.target_amount || 0)), strong: true },
      ]} />}
      onSubmit={async () => {
        const amounts = { target_amount: f.target_amount || 0, target_qty: f.target_qty === "" ? null : f.target_qty, notes: f.notes || null };
        const r = f.id ? await api.put(`/targets/${f.id}`, { ...amounts, version: versionOf(f) })
          : await api.post("/targets", { period, dimension: dim, ...(dim === "channel" ? { ref_value: f.ref } : { ref_id: f.ref ? Number(f.ref) : null }), ...amounts });
        onDone();
        return r;
      }}>
      <FieldGroup title="Target details">
      {!f.id && <>
        <Field label="Target for" required>
          <SegmentedControl value={dim} onChange={(v) => setF({ ...f, dimension: v, ref: "" })} options={DIMS.map((d) => ({ value: d.value, label: one(d.value) }))} />
        </Field>
        <Field label={one(dim)} required error={errors.ref_id ?? errors.ref_value}
          hint={dim === "salesperson" && !options.length ? "Mark staff as salespeople in Staff first" : undefined}>
          <NativeSelect value={f.ref} onChange={(v) => setF({ ...f, ref: v })} options={options} placeholder="Choose…" />
        </Field>
      </>}
        <Field label="Target amount" required error={errors.target_amount}><MoneyInput value={f.target_amount} onChange={(v) => setF({ ...f, target_amount: v })} /></Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible forceOpen={Boolean(errors.target_qty || errors.notes)}>
        <Field label="Target pieces" hint="Optional" error={errors.target_qty}><NumberStepper uom="pc" min={0} value={f.target_qty} onChange={(v) => setF({ ...f, target_qty: v })} /></Field>
        <Field label="Note" className="sm:col-span-2"><Textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
