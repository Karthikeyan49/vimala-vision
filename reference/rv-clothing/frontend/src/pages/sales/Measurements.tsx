import { useEffect, useMemo, useState } from "react";
import { confirmAction } from "@/lib/confirm";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { CalendarDays, Check, ClipboardList, GraduationCap, Loader2, PackagePlus, Pencil, Phone, Ruler, Search, Shirt, Sigma, Users, X } from "lucide-react";
import { toast } from "sonner";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { CardTable } from "@/components/erp/CardTable";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline } from "@/components/erp/Pipeline";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, PartyPicker, SchoolSelect } from "@/components/erp/Pickers";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { DateInput, FieldGroup, NumberStepper, SegmentedControl, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useScope } from "@/contexts/ScopeContext";
import { useScopedFilter } from "@/hooks/useScopedFilter";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ClassMeasurements } from "./ClassMeasurements";
import { UnmeasuredTab } from "./UnmeasuredTab";

type Fit = "standard" | "alteration" | "custom";
export interface Rec {
  id: number; record_no: string; customer_id: number; person_name: string; kind: string; phone: string | null; student_code: string;
  school_id: number | null; school_name: string | null; party_id: number | null; client_name: string | null; class_name: string | null; gender: string | null; season: string | null;
  item_id: number; item_name: string; category: string; pattern_id: number | null; pattern_name: string | null; trial_size: string | null; final_size: string | null;
  trial_variant_id: number | null; final_variant_id: number | null; fit_type: Fit; qty: number; status: string; measured_on: string; measured_by: string | null;
  cloth_metres?: number | string | null; instructions: string | null; so_id: number | null; so_no: string | null; version: number; measurements?: Record<string, number>;
}
interface RecDetail extends Rec { fields: { code: string; label: string }[]; history: Rec[]; approved_by_name: string | null; approved_at: string | null; cancel_reason: string | null }
interface Garment { item_id: number; name: string; sku: string; category: string; wearer: string | null; class_range: string | null; sizes: { id: number; size: string }[]; patterns: { id: number; name: string; code: string; suggested_size_ids?: number[] }[]; pattern_id: number | null; fields: { code: string; label: string }[] }
interface PersonData {
  person: { id: number; kind: string; name: string; phone: string | null; school_id: number | null; school_name: string | null; season: string | null; party_id: number | null; client_name: string | null; class_name: string | null; gender: string | null; department: string | null; admission_no: string | null };
  garments: Garment[]; records: Rec[];
}
interface SummaryRow { class_name: string | null; gender: string | null; item_id: number; item_name: string; pattern_id: number | null; pattern_name: string | null; variant_id: number | null; size: string | null; fit_type: Fit; qty: number; people: number; ordered: number; not_ordered?: number; not_ordered_qty?: number }
interface Summary { rows: SummaryRow[]; people: number; pieces: number; by_fit: Record<Fit, number>; by_class: Record<string, number>; by_item: Record<string, number>; not_sized: number }
interface Counts { counts: Record<string, number> }

const FITS: { value: Fit; label: string }[] = [{ value: "standard", label: "Standard size" }, { value: "alteration", label: "Standard + alteration" }, { value: "custom", label: "Custom-measured" }];
const gender = (g: string | null, kind = "student") => (g === "male" ? (kind === "student" ? "Boy" : "Male") : g === "female" ? (kind === "student" ? "Girl" : "Female") : null);
const ofText = (r: { school_name: string | null; client_name: string | null }) => r.school_name ?? r.client_name ?? "Regular customer";
const measuresText = (vals: Record<string, number> | undefined, fields: { code: string; label: string }[]) =>
  Object.entries(vals ?? {}).map(([k, v]) => `${fields.find((f) => f.code === k)?.label ?? k} ${v}`).join(", ");

/**
 * SL-09 Measurements (requiremt2.md 6.3 §3–4). A person (a school's student, a corporate client's staff member, a
 * regular customer) is measured per garment: the size given to try on, the size chosen after the trial, and whether
 * it is a standard size, a standard size to alter, or custom-stitched — with the garment's own measurements and the
 * instructions. Each change is a new record; approving one supersedes the last, so the history stays. The summary
 * counts pieces by class, boy / girl, garment, pattern, size and fit, and turns the approved ones into an order.
 */
export default function Measurements() {
  const { can } = useAuth();
  const { schools } = useReference();
  const [params, setParams] = useSearchParams();
  const rawView = params.get("view");
  const view: "records" | "class" | "summary" = rawView === "summary" ? "summary" : rawView === "class" ? "class" : "records";
  const navigate = useNavigate();
  // Old links (/sales/measurements?customer=ID) open the person's measuring page.
  const customer = Number(params.get("customer")) || null;
  useEffect(() => { if (customer) navigate(`/sales/measurements/new?customer=${customer}`, { replace: true }); }, [customer, navigate]);
  useOpenRedirect((id) => `/sales/measurements/${id}`);
  const list = useServerList<Rec, Counts>(listFetcher("/measurements"), { defaultSort: "measured", defaultDir: "desc", filterKeys: ["status", "school_id", "season", "fit_type", "customer_id"], tabKeys: ["status"] });
  const counts = list.summary?.counts ?? {};
  const [unmeasuredCount, setUnmeasuredCount] = useState<number | undefined>(undefined);
  useEffect(() => {
    const sid = list.filters.school_id;
    if (!sid) { setUnmeasuredCount(undefined); return; }
    let live = true;
    listFetcher<unknown, { total?: number }>("/measurements/unmeasured")({
      school_id: sid,
      season: list.filters.season || "",
      per_page: "1",
    })
      .then((res) => { if (live) setUnmeasuredCount(res.pagination?.total ?? 0); })
      .catch(() => { if (live) setUnmeasuredCount(undefined); });
    return () => { live = false; };
  }, [list.filters.school_id, list.filters.season]);
  const showUnmeasured = list.filters.status === "unmeasured";
  const setParam = (k: string, v: string | null) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); setParams(n, { replace: true }); };

  const columns: Column<Rec>[] = [
    { key: "name", label: "Person", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.person_name}</strong><small>{[r.student_code, r.phone].filter(Boolean).join(" · ")}</small></p></div> },
    { key: "of", label: "School / client", sortKey: "class", render: (r) => <span>{ofText(r)}<span className="block text-xs text-muted-foreground">{[r.class_name && `Class ${r.class_name}`, gender(r.gender, r.kind)].filter(Boolean).join(" · ")}</span></span> },
    { key: "item", label: "Garment", sortKey: "item", render: (r) => <span>{r.item_name}{r.pattern_name && <span className="block text-xs text-muted-foreground">Pattern {r.pattern_name}</span>}</span> },
    { key: "size", label: "Trial → final", render: (r) => <span className="tabular-nums">{r.trial_size ?? "—"} → <strong>{r.final_size ?? "—"}</strong>{r.qty !== 1 && <span className="text-muted-foreground"> × {r.qty}</span>}</span> },
    { key: "fit", label: "Fit", render: (r) => <StatusBadge value={r.fit_type} /> },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <span><StatusBadge value={r.status} />{r.so_no && <span className="block text-xs text-muted-foreground">on {r.so_no}</span>}</span> },
    { key: "measured", label: "Measured", sortKey: "measured", render: (r) => <span>{formatDate(r.measured_on)}{r.measured_by && <span className="block text-xs text-muted-foreground">{r.measured_by}</span>}</span> },
  ];

  return (
    <Screen code="SL-09" title="Measurements" description="Trial and final sizes, alterations and custom measurements per person — counted by class, size and fit, and turned into an order."
      actions={<>
        <SegmentedControl<"records" | "class" | "summary">
          ariaLabel="Measurements view"
          fullWidth={false}
          value={view}
          onChange={(v) => setParam("view", v === "records" ? null : v)}
          options={[
            { value: "records", label: "Records", icon: ClipboardList },
            { value: "class", label: "Whole class", icon: Users },
            { value: "summary", label: "Summary", icon: Sigma },
          ]}
        />
        {can("measurements.manage") && <Button onClick={() => navigate("/sales/measurements/new")}><Ruler className="h-4 w-4" /> Measure someone</Button>}
      </>}>
      {view === "records" ? (
        <>
          <FigureRow items={[{ label: "Drafts", value: counts.draft ?? 0, tone: counts.draft ? "warn" : "default" }, { label: "Approved, not ordered", value: counts.approved ?? 0 }, { label: "On an order", value: counts.ordered ?? 0, tone: "good" }, { label: "All records", value: counts.all ?? 0 }]} />
          <div>
            <ListTabs ariaLabel="Measurements" value={list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)}
              tabs={[{ value: "", label: "Current", count: counts.current }, { value: "draft", label: "Drafts", count: counts.draft }, { value: "approved", label: "Approved", count: counts.approved }, { value: "ordered", label: "On an order", count: counts.ordered }, { value: "all", label: "All, with history", count: counts.all }, { value: "unmeasured", label: "Not measured yet", count: unmeasuredCount }]} />
            {showUnmeasured ? (
              <UnmeasuredTab
                key={`${list.filters.school_id ?? ""}|${list.filters.season ?? ""}`}
                schoolId={list.filters.school_id ?? ""}
                season={list.filters.season ?? ""}
                onSchoolChange={(v) => list.setFilter("school_id", v)}
                onSeasonChange={(v) => list.setFilter("season", v)}
              />
            ) : (
              <ListShell list={list} columns={columns} searchPlaceholder="Name, mobile, record number or student ID…" rowHref={(r) => `/sales/measurements/${r.id}`} rowLabel={(r) => r.record_no} itemLabel="measurements"
                mainFilter={<FilterSelect icon={GraduationCap} value={list.filters.school_id} onChange={(v) => list.setFilter("school_id", v)} allLabel="All schools" options={schools.map((s) => ({ value: String(s.id), label: s.name }))} />}
                moreFilters={<>
                  <FilterSelect icon={Shirt} value={list.filters.fit_type} onChange={(v) => list.setFilter("fit_type", v)} allLabel="Every fit" options={FITS.map((f) => ({ value: f.value, label: f.label }))} />
                  <Field label="Season"><Input value={list.filters.season ?? ""} onChange={(e) => list.setFilter("season", e.target.value)} /></Field>
                </>}
                rowActions={(r) => r.status === "draft" && can("measurements.manage") ? <DropdownMenuItem asChild><Link to={`/sales/measurements/${r.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></DropdownMenuItem> : null} />
            )}
          </div>
          <Checks items={["A changed measurement is a new record: approving it supersedes the last one, so the history stays.", "A custom piece needs its measurements; an alteration needs what to alter.", "The final size is what is ordered — for a custom piece, the size it is cut from."]} />
        </>
      ) : view === "class" ? (
        <ClassMeasurements initialSchoolId={Number(list.filters.school_id) || null} initialSeason={list.filters.season ?? ""} />
      ) : (
        <SummaryView />
      )}
    </Screen>
  );
}

/** Find the person to measure: the mobile, an ID or the name. New people are added in Students & Customers or at the counter.
 *  The first step of the measuring page (/sales/measurements/new, MeasurementFormPage). */
export function FindPerson({ onClose, onPick }: { onClose: () => void; onPick: (id: number) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ id: number; name: string; kind: string; school_name: string | null; client_name: string | null; class_name: string | null; phone: string | null }[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    const t = window.setTimeout(() => {
      setBusy(true);
      api.get<typeof hits>("/students/lookup", { q: q.trim() }).then((r) => setHits(r.data ?? [])).catch(() => setHits([])).finally(() => setBusy(false));
    }, 200);
    return () => window.clearTimeout(t);
  }, [q]);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Whom to measure" size="md" submitLabel="Measure" disabled={!hits.length} onSubmit={async () => { onPick(hits[0].id); return { keepOpen: true, resetDirty: true }; }}
      description="Type the mobile, the student or employee ID, or the name.">
      <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input autoFocus data-no-dirty className="pl-9" aria-label="Mobile, ID or name" value={q} onChange={(e) => setQ(e.target.value)} placeholder="98420 12345, GP-1042 or Kavin" />
        {busy && <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />}
      </div>
      <div className="max-h-72 space-y-1 overflow-auto">
        {hits.map((h) => (
          <button key={h.id} type="button" onClick={() => onPick(h.id)} className="flex w-full cursor-pointer items-center justify-between rounded-md border border-input bg-card px-3 py-2 text-left text-sm transition-colors hover:border-primary/50 hover:bg-muted/60">
            <span><strong>{h.name}</strong><span className="block text-xs text-muted-foreground">{[h.school_name ?? h.client_name ?? "Regular customer", h.class_name && `Class ${h.class_name}`, h.phone].filter(Boolean).join(" · ")}</span></span>
            <Ruler className="h-4 w-4 text-muted-foreground" />
          </button>
        ))}
        {q.trim().length >= 2 && !busy && !hits.length && <p className="px-1 py-3 text-sm text-muted-foreground">Nobody found. Add them in <Link className="text-primary hover:underline" to="/sales/customers?view=people">Customers → Students &amp; people</Link> first.</p>}
      </div>
    </FormDialog>
  );
}

interface GarmentEntry { on: boolean; pattern_id: number | null; trial: number | null; final: number | null; fit: Fit; qty: string; values: Record<string, string>; instructions: string; cloth?: string }

/** Measure one person for their garments: trial and final size, fit, measurements and instructions — saved as drafts or approved.
 *  On its own page (/sales/measurements/new?customer=ID, MeasurementFormPage). */
export function MeasureDialog({ customerId, onClose, onDone, initial }: { customerId: number; onClose: () => void; onDone: () => void; initial?: Rec }) {
  const [searchParams] = useSearchParams();
  const preItemId = Number(searchParams.get("item_id")) || null;
  const { data, loading, error, reload } = useFetch<PersonData>(`/measurements/person/${customerId}`);
  const [rows, setRows] = useState<Record<number, GarmentEntry>>({});
  const [approve, setApprove] = useState(false);
  const [by, setBy] = useState(initial?.measured_by ?? "");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [cancelId, setCancelId] = useState<number | null>(null);

  useEffect(() => {
    if (!data) return;
    setRows((cur) => {
      const next = { ...cur };
      for (const g of data.garments) {
        if (next[g.item_id]) continue;
        // Start from the last approved record of the garment, so measuring again changes only what differs.
        const last = initial?.item_id === g.item_id ? initial : data.records.find((r) => r.item_id === g.item_id && r.status === "approved");
        next[g.item_id] = {
          on: initial?.item_id === g.item_id || (!initial && preItemId === g.item_id), pattern_id: last?.pattern_id ?? g.pattern_id, trial: last?.trial_variant_id ?? null, final: last?.final_variant_id ?? null, fit: last?.fit_type ?? "standard", qty: String(last?.qty ?? 1),
          values: Object.fromEntries(Object.entries(last?.measurements ?? {}).map(([k, v]) => [k, String(v)])), instructions: last?.instructions ?? "", cloth: last?.cloth_metres != null ? String(Number(last.cloth_metres)) : "",
        };
      }
      return next;
    });
  }, [data, initial]);

  const chosen = data ? data.garments.filter((g) => rows[g.item_id]?.on) : [];
  const problems = chosen.flatMap((g) => {
    const e = rows[g.item_id];
    const out: string[] = [];
    if (approve && !e.final) out.push(`${g.name}: choose the final size`);
    if (e.fit === "custom" && !Object.values(e.values).some((v) => v !== "")) out.push(`${g.name}: a custom piece needs its measurements`);
    if (e.fit === "alteration" && !e.instructions.trim() && !Object.values(e.values).some((v) => v !== "")) out.push(`${g.name}: say what to alter`);
    return out;
  });
  const p = data?.person;
  const set = (item: number, patch: Partial<GarmentEntry>) => setRows({ ...rows, [item]: { ...rows[item], ...patch } });
  const act = async (id: number, what: "approve") => {
    if (!(await confirmAction({ title: `Approve measurement ${id}?`, body: "This measurement will become the approved size for ordering.", confirmLabel: "Approve" }))) return;
    setBusyId(id);
    try { const r = await api.post(`/measurements/${id}/${what}`, {}); toast.success(r.message ?? "Done"); reload(); onDone(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusyId(null); }
  };

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} size="2xl" title={initial ? `Edit ${initial.record_no}` : p ? `Measure ${p.name}` : "Measure"} confirmSubmit={() => (approve) ? { title: (p ? `Measure ${p.name}` : "Measure") + "?", body: "These measurements will be saved and approved for ordering.", confirmLabel: approve ? `Save and approve (${chosen.length})` : `Save as draft (${chosen.length})` } : null} submitLabel={initial ? "Save changes" : approve ? `Save and approve (${chosen.length})` : `Save as draft (${chosen.length})`}
      description={p ? [ofText(p), p.class_name && `Class ${p.class_name}`, gender(p.gender, p.kind), p.department, p.phone].filter(Boolean).join(" · ") : undefined}
      disabled={!chosen.length || problems.length > 0}
      summary={<FormSummary rows={[
        { label: "Garments", value: chosen.length },
        { label: "Pieces", value: chosen.reduce((total, garment) => total + (Number(rows[garment.item_id]?.qty) || 1), 0) },
        { label: "Save as", value: initial ? "Draft" : approve ? "Approved" : "Draft" },
      ]} />}
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          customer_id: customerId, measured_by: by || null, approve,
          garments: chosen.map((g) => {
            const e = rows[g.item_id];
            return { item_id: g.item_id, pattern_id: e.pattern_id, trial_variant_id: e.trial, final_variant_id: e.final, fit_type: e.fit, qty: Number(e.qty) || 1, instructions: e.instructions || null, ...(e.fit !== "standard" && e.cloth ? { cloth_metres: Number(e.cloth) } : {}),
              measurements: e.fit === "standard" ? {} : Object.fromEntries(Object.entries(e.values).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)])) };
          }),
        };
        const r = initial ? await api.put(`/measurements/${initial.id}`, { ...body.garments[0], measured_by: by || null, measured_on: initial.measured_on, version: initial.version }, { idempotencyKey }) : await api.post("/measurements", body, { idempotencyKey });
        onDone();
        return r;
      }}>
      {loading && !data && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {data && !data.garments.length && <p className="rounded-md border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">No garments are set up for {ofText(data.person)}. Add them in Items (a school's or client's garments), then measure.</p>}
      {!initial && data && data.records.some((r) => r.status === "draft") && (
        <div className="rounded-lg border border-warning/35 bg-warning/5 p-3">
          <p className="mb-2 text-sm font-medium text-warning">Drafts waiting for approval</p>
          <MiniTable rows={data.records.filter((r) => r.status === "draft")} columns={[
            { label: "Garment", render: (r) => r.item_name }, { label: "Trial → final", render: (r) => `${r.trial_size ?? "—"} → ${r.final_size ?? "—"}` }, { label: "Fit", render: (r) => <StatusBadge value={r.fit_type} /> },
            { label: "", align: "right", render: (r) => <span className="flex justify-end gap-1">
              <Button size="sm" variant="outline" disabled={busyId === r.id || !r.final_variant_id} onClick={() => act(r.id, "approve")}><Check className="h-4 w-4" /> Approve</Button>
              <Button size="icon" variant="outline" aria-label={`Cancel ${r.record_no}`} onClick={() => setCancelId(r.id)}><X className="h-4 w-4" /></Button>
            </span> },
          ]} />
        </div>
      )}
      {data?.garments.filter((g) => !initial || g.item_id === initial.item_id).map((g) => {
        const e = rows[g.item_id];
        if (!e) return null;
        const current = data.records.find((r) => r.item_id === g.item_id && r.status === "approved");
        const suggested = new Set(g.patterns.find((p) => p.id === e.pattern_id)?.suggested_size_ids);
        const sizeOptions = [...g.sizes].sort((a, b) => Number(suggested.has(b.id)) - Number(suggested.has(a.id)))
          .map((x) => ({ value: x.id, label: suggested.has(x.id) ? `${x.size} · Suggested` : x.size }));
        return (
          <FieldGroup key={g.item_id} title={g.name} cols={1} icon={Shirt}>
            <label className="flex cursor-pointer items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-semibold"><Checkbox checked={e.on} disabled={!!initial} onCheckedChange={(v) => set(g.item_id, { on: !!v })} /> {g.name}</span>
              <span className="text-xs text-muted-foreground">{current ? `Approved: ${current.final_size ?? "—"} · ${FITS.find((f) => f.value === current.fit_type)?.label} · ${formatDate(current.measured_on)}` : initial || data.records.some((r) => r.item_id === g.item_id && r.status === "draft") ? "Draft, not approved yet" : "Not measured yet"}</span>
            </label>
            {e.on && (
              <div className="mt-3 space-y-3">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Field label="Pattern"><NativeSelect value={e.pattern_id ?? ""} onChange={(v) => set(g.item_id, { pattern_id: v ? Number(v) : null })} placeholder={g.patterns.length ? "—" : "No patterns"} options={g.patterns.map((x) => ({ value: x.id, label: x.name }))} /></Field>
                  <Field label="Trial size"><NativeSelect value={e.trial ?? ""} onChange={(v) => set(g.item_id, { trial: v ? Number(v) : null, final: e.final ?? (v ? Number(v) : null) })} placeholder="Size tried" options={sizeOptions} /></Field>
                  <Field label="Final size" required={approve}><NativeSelect value={e.final ?? ""} onChange={(v) => set(g.item_id, { final: v ? Number(v) : null })} placeholder="After the trial" options={sizeOptions} /></Field>
                  <Field label="Pieces"><NumberStepper uom="pc" min={1} value={e.qty} onChange={(v) => set(g.item_id, { qty: v })} /></Field>
                </div>
                <SegmentedControl ariaLabel={`Fit of ${g.name}`} value={e.fit} onChange={(v) => set(g.item_id, { fit: v })} options={FITS} />
                {e.fit !== "standard" && (
                  <>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                      {g.fields.map((f) => <Field key={f.code} label={f.label}><Input className="h-8 max-w-[8rem] tabular-nums" inputMode="decimal" aria-label={`${f.label} of ${g.name}`} value={e.values[f.code] ?? ""}
                        onChange={(ev) => set(g.item_id, { values: { ...e.values, [f.code]: ev.target.value.replace(/[^\d.]/g, "") } })} /></Field>)}
                    </div>
                    <Field label="Cloth for one piece" hint="Only if this person needs more or less than usual"><NumberStepper uom="m" allowDecimal step={0.1} min={0} value={e.cloth ?? ""} onChange={(v) => set(g.item_id, { cloth: v })} /></Field>
                    <Field label={e.fit === "custom" ? "Stitching instructions" : "What to alter"}><Textarea rows={2} value={e.instructions} onChange={(ev) => set(g.item_id, { instructions: ev.target.value })} placeholder={e.fit === "custom" ? "Loose fit, extra pocket" : "Shorten sleeves by 1 inch"} /></Field>
                  </>
                )}
              </div>
            )}
          </FieldGroup>
        );
      })}
      {data && data.garments.length > 0 && (
        <FieldGroup title="More details" collapsible>
          <Field label="Measured by"><Input value={by} onChange={(e) => setBy(e.target.value)} placeholder="Who took the measurements" /></Field>
        </FieldGroup>
      )}
      {!initial && data && data.garments.length > 0 && <SwitchRow label="Approve now (final)" hint="Otherwise saved as drafts to approve after the trial" checked={approve} onChange={setApprove} />}
      {problems.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs text-warning">{problems.map((x) => <li key={x}>{x}</li>)}</ul>}
      {cancelId && <ReasonDialog title="Cancel the measurement" submit="Cancel it" onClose={() => setCancelId(null)}
        onSubmit={async (reason) => { const r = await api.post(`/measurements/${cancelId}/cancel`, { reason }); reload(); onDone(); return r; }} />}
    </FormDialog>
  );
}

/** One record: its measurements with their labels, who approved it, and the person's history for the garment. */
export function RecordView({ id, onClose, onChanged, onMeasure }: { id: number | null; onClose: () => void; onChanged?: () => void; onMeasure: (customerId: number) => void }) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const r = useFetch<RecDetail>(id ? `/measurements/${id}` : null);
  const [cancel, setCancel] = useState(false);
  const [orderOne, setOrderOne] = useState(false);
  const m = r.data;
  const approve = async () => {
    if (!(await confirmAction({ title: `Approve ${m?.record_no ?? "measurement"}?`, body: "This measurement will become the approved size for ordering.", confirmLabel: "Approve" }))) return;
    try { const res = await api.post(`/measurements/${id}/approve`, {}); toast.success(res.message ?? "Approved"); r.reload(); onChanged?.(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const draft = m?.status === "draft";
  const ready = m?.status === "approved" && !m.so_id;
  return (
    <RecordDrawer open={!!id} onOpenChange={(o) => !o && onClose()} loading={r.loading} error={r.error} wide title={m ? `${m.person_name} · ${m.item_name}` : "Measurement"}
      figures={m ? [
        { label: "Trial size", value: m.trial_size ?? "—" },
        { label: "Final size", value: m.final_size ?? "—" },
        { label: "Pieces", value: m.qty },
        { label: "Measured on", value: formatDate(m.measured_on) },
      ] : undefined}
      next={m && (draft || ready) && <NextStepBanner step={draft
        ? { title: "Approve the final size", detail: m.final_variant_id ? "" : "Choose a final size first.", action: "approve" }
        : { title: "Make the order", detail: "", action: "order" }}
        action={can("measurements.manage") ? (draft
          ? <Button size="sm" onClick={approve} disabled={!m.final_variant_id}><Check className="h-4 w-4" /> Approve</Button>
          : <Button size="sm" onClick={() => setOrderOne(true)}><PackagePlus className="h-4 w-4" /> Make an order for {m.person_name}</Button>) : null} />}
      badge={m && <StatusBadge value={m.status} />} subtitle={m && m.record_no}
      eyebrow={m?.measured_by ? `Measured by ${m.measured_by}` : undefined}
      facts={m ? [
        { label: "School or client", icon: GraduationCap, value: `${ofText(m)}${m.class_name ? ` · Class ${m.class_name}` : ""}` },
        ...(m.season ? [{ label: "Season", icon: CalendarDays, value: m.season }] : []),
        ...(m.phone ? [{ label: "Mobile", icon: Phone, value: m.phone, href: `tel:${m.phone}` }] : []),
      ] : undefined}
      actions={m && can("measurements.manage") && <>
        <Button size="sm" variant="outline" disabled={m.status !== "draft"} title={m.status !== "draft" ? "Approved measurements stay in the history. Use Measure again to correct them." : undefined} onClick={() => navigate(`/sales/measurements/${m.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</Button>
        <Button size="sm" variant="outline" onClick={() => onMeasure(m.customer_id)}><Ruler className="h-4 w-4" /> Measure again</Button>
        {["draft", "approved"].includes(m.status) && !m.so_id && <Button size="sm" variant="destructiveOutline" onClick={() => setCancel(true)}><X className="h-4 w-4" /> Cancel</Button>}
      </>}>
      {m && <>
        <Facts cols={2} items={[["Fit", <StatusBadge value={m.fit_type} />],
          ["Pattern", m.pattern_name], ["Boy / girl", gender(m.gender, m.kind)], ["Order", m.so_no ? <Link className="text-primary hover:underline" to={`/sales/orders/${m.so_id}`}>{m.so_no}</Link> : null],
          ["Approved", m.approved_at ? `${formatDate(m.approved_at)}${m.approved_by_name ? ` by ${m.approved_by_name}` : ""}` : null]]} />
        {m.instructions && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{m.instructions}</p></DrawerSection>}
        {m.cancel_reason && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">Cancelled: {m.cancel_reason}</p>}
        <Pipeline title="Measurement progress" label="Measurement progress" steps={[
          { key: "measured", title: "Measured", state: "done", detail: formatDate(m.measured_on) },
          { key: "approved", title: "Approved", state: m.status === "cancelled" ? "stopped" : m.approved_at || m.status === "approved" || m.so_id ? "done" : draft ? "current" : "todo", detail: m.approved_at ? formatDate(m.approved_at) : undefined },
          { key: "ordered", title: "Ordered", state: m.so_id ? "done" : ready ? "current" : "todo" },
        ]} />
        <DrawerSection title="Measurements">
          {Object.keys(m.measurements ?? {}).length
            ? <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">{m.fields.filter((f) => m.measurements?.[f.code] !== undefined).map((f) => <div key={f.code} className="rounded-md border px-2 py-1.5"><p className="text-xs text-muted-foreground">{f.label}</p><p className="font-semibold tabular-nums">{m.measurements?.[f.code]}</p></div>)}</div>
            : <p className="text-sm text-muted-foreground">A standard size: no measurements of their own.</p>}
        </DrawerSection>
        <DrawerSection title={`History of ${m.item_name}`}>
          <MiniTable rows={m.history} columns={[
            { label: "Record", render: (h) => (h.id === m.id ? <span className="font-semibold">{h.record_no}</span> : <Link className="text-primary hover:underline" to={`/sales/measurements/${h.id}`}>{h.record_no}</Link>) }, { label: "Measured", render: (h) => formatDate(h.measured_on) },
            { label: "Class", render: (h) => h.class_name ?? "—" }, { label: "Trial → final", render: (h) => `${h.trial_size ?? "—"} → ${h.final_size ?? "—"}` }, { label: "Fit", render: (h) => <StatusBadge value={h.fit_type} /> },
            { label: "Measurements", render: (h) => <span className="text-xs">{measuresText(h.measurements, m.fields) || "—"}</span> }, { label: "Status", render: (h) => <StatusBadge value={h.status} /> },
          ]} />
        </DrawerSection>
      </>}
      {orderOne && m && <OrderDialog scope={{ customer_id: m.customer_id }} ids={[m.id]} season="" onClose={() => setOrderOne(false)} onDone={() => { r.reload(); onChanged?.(); }} />}
      {cancel && m && <ReasonDialog title={`Cancel ${m.record_no}`} submit="Cancel it" onClose={() => setCancel(false)}
        onSubmit={async (reason) => { const res = await api.post(`/measurements/${m.id}/cancel`, { reason }); r.reload(); onChanged?.(); return res; }} />}
    </RecordDrawer>
  );
}

/** Pieces by class, boy / girl, garment, pattern, size and fit for a school or client — and the approved ones into an order. */
function SummaryView() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const { active, set: setScope } = useScope();
  const [schoolFilter] = useScopedFilter("school_id", params.get("school_id") ?? "");
  const school = Number(schoolFilter) || null;
  const party = Number(params.get("party_id")) || null;
  const season = params.get("season") ?? "";
  const [status, setStatus] = useState<"approved" | "current">("approved");
  const [partyName, setPartyName] = useState<string | null>(null);
  const [order, setOrder] = useState(false);
  const scope = school ? { school_id: school } : party ? { party_id: party } : null;
  const data = useFetch<Summary>(scope ? "/measurements/summary" : null, { ...scope, season: season || undefined, status });
  const s = data.data;
  const choose = (patch: Record<string, string | null>) => { const n = new URLSearchParams(params); for (const [k, v] of Object.entries(patch)) { if (active && k === "school_id") { setScope("school_id", v ?? ""); n.delete(k); } else if (v) n.set(k, v); else n.delete(k); } setParams(n, { replace: true }); };
  // What still waits for an order: the server counts the approved pieces not on any order (people can be ordered one by one).
  const notOrdered = useMemo(() => (s?.rows ?? []).reduce((t, r) => t + (r.not_ordered_qty ?? (r.ordered < r.people ? r.qty : 0)), 0), [s]);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[16rem_16rem_10rem_1fr]">
        <Field label="School"><SchoolSelect value={school} onChange={(v) => choose({ school_id: v ? String(v) : null, party_id: null })} placeholder="Choose school" /></Field>
        <Field label="or corporate client"><PartyPicker role="institution" value={party} selectedLabel={partyName} onChange={(p) => { setPartyName(p?.name ?? null); choose({ party_id: p ? String(p.id) : null, school_id: null }); }} placeholder="Search client…" /></Field>
        <Field label="Season"><Input value={season} onChange={(e) => choose({ season: e.target.value || null })} placeholder="All" /></Field>
        <Field label="Count"><SegmentedControl value={status} onChange={setStatus} options={[{ value: "approved", label: "Approved only" }, { value: "current", label: "With drafts" }]} /></Field>
      </div>
      {!scope && <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">Choose a school or a corporate client to see its pieces by class, size and fit.</p>}
      {scope && s && <>
        <FigureRow items={[{ label: "People", value: s.people }, { label: "Pieces", value: s.pieces }, { label: "Standard size", value: s.by_fit.standard }, { label: "Alteration", value: s.by_fit.alteration, tone: s.by_fit.alteration ? "warn" : "default" }, { label: "Custom", value: s.by_fit.custom, tone: s.by_fit.custom ? "warn" : "default" }]} className="sm:grid-cols-5" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">{Object.entries(s.by_item).map(([k, v]) => `${k}: ${v}`).join(" · ") || "No measurements yet."}</p>
          {can("measurements.manage") && status === "approved" && notOrdered > 0 && <Button onClick={() => setOrder(true)}><PackagePlus className="h-4 w-4" /> Make an order of the approved</Button>}
        </div>
        <CardTable columns={7}>
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground"><tr>{["Garment", "Class", "Size", "Fit", "People", "Pieces", "On an order"].map((h, i) => <th key={h} className={cn("px-3 py-2", i >= 4 ? "text-right" : "text-left")}>{h}</th>)}</tr></thead>
            <tbody>
              {s.rows.map((r, i) => (
                <tr key={i} className="border-t">
                  <td className="px-3 py-1.5">{r.item_name}{r.pattern_name && <small className="block text-muted-foreground">{r.pattern_name}</small>}</td>
                  <td className="px-3 py-1.5">{r.class_name ?? "—"}{gender(r.gender) && <small className="block text-muted-foreground">{gender(r.gender)}</small>}</td>
                  <td className="px-3 py-1.5 font-semibold">{r.size ?? <span className="text-warning">No size</span>}</td>
                  <td className="px-3 py-1.5"><StatusBadge value={r.fit_type} /></td><td className="px-3 py-1.5 text-right tabular-nums">{r.people}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums font-semibold">{r.qty}</td><td className="px-3 py-1.5 text-right tabular-nums">{r.ordered}</td>
                </tr>
              ))}
              {!s.rows.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">Nothing measured yet.</td></tr>}
            </tbody>
          </table>
        </CardTable>
      </>}
      {order && scope && <OrderDialog scope={scope} season={season} onClose={() => setOrder(false)} onDone={data.reload} />}
    </div>
  );
}

function OrderDialog({ scope, season, ids, onClose, onDone }: { scope: { school_id?: number; party_id?: number; customer_id?: number }; season: string; ids?: number[]; onClose: () => void; onDone: () => void }) {
  const navigate = useNavigate();
  const [loc, setLoc] = useState<number | null>(null);
  const [billTo, setBillTo] = useState(scope.customer_id ? "parent" : "school");
  const [date, setDate] = useState(() => new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Make an order of the approved measurements" size="sm" submitLabel="Make the draft order" disabled={!loc || !date}
      description="One draft order: a line per size, fit and pattern, each person linked to their line. Check the prices and confirm it on the order."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<{ id: number; so_no: string }>("/measurements/order", { ...scope, ...(ids ? { ids } : {}), season: season || null, bill_to: scope.party_id ? null : billTo, fulfil_location_id: loc, required_date: date }, { idempotencyKey });
        onDone();
        navigate(`/sales/orders?open=${r.data.id}`);
        return r;
      }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {!scope.party_id && <Field label="Who pays?" className="sm:col-span-2" hint="Parent: one child, collected at the shop with an advance"><SegmentedControl value={billTo} onChange={setBillTo} options={[{ value: "parent", label: "Parent" }, { value: "school", label: "School" }]} /></Field>}
        <Field label="Deliver from" required><LocationSelect value={loc} onChange={setLoc} types={["warehouse", "shop"]} mine /></Field>
        <Field label="Required by" required><DateInput value={date} onChange={setDate} presets={["today", "+7", "+30"]} /></Field>
      </div>
    </FormDialog>
  );
}
