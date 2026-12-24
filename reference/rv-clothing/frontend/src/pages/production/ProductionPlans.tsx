import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Eye, GraduationCap, ListChecks, Loader2, Pencil, Plus, Printer, Shirt, SlidersHorizontal } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { Checks } from "@/components/erp/RecordDrawer";
import { SchoolSelect } from "@/components/erp/Pickers";
import { ListExport } from "@/components/raymond/ListExport";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, FieldGroup, NumberStepper, PercentInput } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import type { ExportSpec } from "@/lib/exportColumns";
import { formatDate, humanise } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";
import type { PlanDetail, PlanListRow, PlanPreview, PlanPreviewPattern } from "./planTypes";
import { ReadinessNotice } from "./ReadinessNotice";
import { UniformCoverageBody, UniformLink } from "./UniformCoveragePanel";
import { planIssuesOf, useReadinessFetch, type PlanReadiness } from "./readinessHelpers";

const n = (x: number) => Math.round(x * 1000) / 1000;
const m = (x: number) => qty(Math.round(x * 1000) / 1000, "m");

const planCol = (
  key: string,
  label: string,
  get: (r: PlanListRow) => string | number | null | undefined,
  offByDefault = false,
) => ({
  key,
  label,
  offByDefault,
  value: (row: unknown) => get(row as PlanListRow) ?? "",
});

const PLANS_EXPORT: ExportSpec = {
  key: "school-production-plans",
  title: "School Job Cards",
  date: { key: "created_at", label: "Created" },
  columns: [
    planCol("plan_no", "Plan", (r) => r.plan_no),
    planCol("title", "Title", (r) => r.title ?? r.formula_name),
    planCol("created_at", "Created", (r) => formatDate(r.created_at)),
    planCol("school_name", "School", (r) => r.school_name),
    planCol("season", "Season", (r) => r.season),
    planCol("status", "Status", (r) => humanise(r.status)),
    planCol("revision", "Revision", (r) => r.revision),
    planCol("quota", "Quota", (r) => n(r.quota)),
    planCol("from_stock", "From stock", (r) => n(r.from_stock)),
    planCol("to_make", "To make", (r) => n(r.to_make)),
    planCol("released", "Released", (r) => n(r.released)),
    planCol("completed", "Made", (r) => n(r.completed)),
  ],
};

/** PR-09 School Production Plans: one plan per school and season, from the quota to the last job card. */
export default function ProductionPlans() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const list = useServerList<PlanListRow, CountsSummary>(listFetcher("/production-plans"), { defaultSort: "created", defaultDir: "desc", filterKeys: ["status", "school_id"], defaultFilters: { status: "open" }, tabKeys: ["status"] });
  const c = list.summary?.counts ?? {};
  const open = (c.draft ?? 0) + (c.pending_approval ?? 0) + (c.approved ?? 0);

  const columns: Column<PlanListRow>[] = [
    { key: "plan_no", label: "Job card", sortKey: "created", render: (r) => <div data-list-cell=""><p><strong>{r.plan_no}</strong><small>{[formatDate(r.created_at), r.title ?? r.formula_name].filter(Boolean).join(" · ")}</small></p></div> },
    { key: "school", label: "School", sortKey: "school", render: (r) => <span className="font-medium">{r.school_name}</span> },
    { key: "season", label: "Season", sortKey: "season", render: (r) => r.season },
    { key: "quota", label: "Quota", align: "right", render: (r) => <>{n(r.quota)}{r.from_stock > 0 && <Under>{n(r.from_stock)} from stock</Under>}</> },
    { key: "make", label: "To make", align: "right", render: (r) => <><strong>{n(r.to_make)}</strong>{r.released > 0 && <Under>{n(r.released)} given out</Under>}</> },
    { key: "made", label: "Made", render: (r) => {
      const pct = r.to_make > 0 ? Math.min(100, Math.round((r.completed / r.to_make) * 100)) : r.revision > 0 ? 100 : 0;
      return <div className="min-w-24 space-y-1"><span className="flex justify-between gap-2 text-xs tabular-nums"><strong>{n(r.completed)}</strong><span className="text-muted-foreground">{pct}%</span></span><span className="block h-1.5 overflow-hidden rounded bg-muted"><span className="block h-full bg-success" style={{ width: `${pct}%` }} /></span></div>;
    } },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <><StatusBadge value={r.status} />{r.revision > 0 && <Under>Revision {r.revision}</Under>}</> },
  ];

  return (
    <Screen code="PR-09" title="School Job Cards" subtitle="One card for a school's season, from the quota to the finished pieces"
      description="Last season's sales, this season's strength and your formula give the quota. After approval you buy the fabric and give out work cards in stages."
      actions={
        <>
          <ListExport spec={PLANS_EXPORT} list={list} />
          {can("production.plan") && <Button onClick={() => navigate("/production/plans/new")}><Plus className="h-4 w-4" /> New school job card</Button>}
        </>
      }>
      <div>
        <ListTabs ariaLabel="Job card status" value={list.filters.status || "open"} onValueChange={(v) => list.setFilters({ status: v })} tabs={[
          { value: "open", label: "Open", count: open }, { value: "draft", label: "Being prepared", count: c.draft }, { value: "pending_approval", label: "Waiting for approval", count: c.pending_approval },
          { value: "approved", label: "Approved", count: c.approved }, { value: "closed", label: "Closed", count: c.closed }, { value: "cancelled", label: "Cancelled", count: c.cancelled }, { value: "all", label: "All" },
        ]} />
        <ListShell list={list} columns={columns} moreSorts={[{ label: "Job card number", sortKey: "plan_no" }]} searchPlaceholder="Job card, school or season…" itemLabel="school job cards" empty="No school job cards here" rowHref={(r) => `/production/plans/${r.id}`} rowLabel={(r) => r.plan_no}
          mainFilter={<SchoolSelect aria-label="School" create={false} value={list.filters.school_id ? Number(list.filters.school_id) : null} onChange={(v) => list.setFilters({ school_id: v ? String(v) : "" })} placeholder="All schools" />}
          rowActions={(r) => <>
            <DropdownMenuItem onSelect={() => navigate(`/production/plans/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
            {can("production.plan") && r.status === "draft" && <DropdownMenuItem onSelect={() => navigate(`/production/plans/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => openPrintPreview(`/print/production-plans/${r.id}`, r.plan_no)}><Printer className="h-4 w-4" /> Print</DropdownMenuItem>
          </>} />
      </div>
      <Checks items={[
        "One open card per school and season; a change after approval is a revision, approved again, with the first one kept.",
        "Stock counted for one card is never counted for another; fabric in hand is held for the card and reserved when work cards are given out.",
        "Work cards are given out in whole garments, only from the fabric and trims in hand.",
      ]} />
    </Screen>
  );
}

/** The second fact of a cell, in small grey text under the first. */
const Under = ({ children }: { children?: ReactNode }) => <small className="block text-xs font-normal text-muted-foreground">{children}</small>;

export interface ProductionPlanFormState {
  id?: number;
  plan_no?: string;
  school_name?: string;
  version?: number;
  school: number | null;
  season: string;
  agreement_id?: string;
  formula: string;
  buffer: string;
  growth: string;
  extra: string;
  extraStudents?: string;
  neededBy?: string;
  title: string;
  locs: string[];
  patternSets?: Record<number, string>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const newProductionPlanForm = (locs: string[]): ProductionPlanFormState => {
  const y = new Date().getFullYear() + 1;
  return {
    school: null,
    season: `${y}-${String((y + 1) % 100).padStart(2, "0")}`,
    agreement_id: "",
    formula: "",
    buffer: "10",
    growth: "0",
    extra: "0",
    extraStudents: "0",
    neededBy: "",
    title: "",
    locs,
  };
};

interface SelectableAgreement {
  id: number;
  agreement_no: string;
  start_date: string;
  end_date: string;
  buffer_pct: number;
  sets_per_student: number;
  state: string;
}

export function NewPlanForm({ form, setForm, onDone }: { form: ProductionPlanFormState; setForm: (f: ProductionPlanFormState | null) => void; onDone: (id: number) => void }) {
  const { stockLocations } = useReference();
  const formulas = useFetch<{ formulas: { id: number; name: string; is_default: boolean; is_active: boolean }[] }>("/planning-formulas");
  const agreements = useFetch<SelectableAgreement[]>(
    form.school ? "/production-plans/agreements" : null,
    form.school ? { school_id: form.school } : undefined,
  );
  const warehouses = stockLocations.filter((l) => ["warehouse", "shop", "stall", "school"].includes(l.type));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = <K extends keyof ProductionPlanFormState>(k: K, v: ProductionPlanFormState[K]) => setForm({ ...form, [k]: v });
  const active = (formulas.data?.formulas ?? []).filter((f) => f.is_active);
  const chosen = form.formula || String(active.find((f) => f.is_default)?.id ?? "");
  const seasonTrimmed = form.season.trim();
  const readinessFetch = useReadinessFetch<PlanReadiness>(
    form.school && seasonTrimmed ? "/production-plans/readiness" : null,
    form.school && seasonTrimmed ? { school_id: form.school, season: seasonTrimmed } : undefined,
  );
  const rawR = readinessFetch.data;
  const readiness =
    rawR &&
    typeof rawR.can_plan === "boolean" &&
    (rawR.school_id === undefined || rawR.school_id === form.school) &&
    (rawR.season === undefined || rawR.season === seasonTrimmed)
      ? rawR
      : null;
  const readinessIssues = readiness
    ? [...planIssuesOf(readiness), ...(readiness.wearer_missing ?? [])]
    : [];
  const readyText =
    readiness && readinessIssues.length === 0 && readiness.can_plan
      ? `Ready: ${readiness.ready_patterns} ${readiness.ready_patterns === 1 ? "pattern" : "patterns"}, strength for ${readiness.season} entered.`
      : null;
  const blockedReason =
    readiness && !readiness.can_plan
      ? readiness.active_patterns === 0
        ? "Cannot create: add patterns for this school first."
        : "Cannot create: add class groups and sizes to a pattern first."
      : null;

  const [preview, setPreview] = useState<PlanPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const basePatternsRef = useRef<PlanPreviewPattern[]>([]);
  const reqIdRef = useRef(0);
  const patternSets = form.patternSets ?? {};
  const canPreview = !form.id && Boolean(form.school) && Boolean(seasonTrimmed) && Boolean(readiness?.can_plan);
  const locsKey = form.locs.join(",");
  const setsKey = JSON.stringify(patternSets);

  useEffect(() => {
    if (!canPreview || !form.school) {
      basePatternsRef.current = [];
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    const setsEntries = Object.entries(patternSets);
    for (const [, raw] of setsEntries) {
      if (raw === "" || raw === ".") return;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 20) return;
    }
    const currentReq = ++reqIdRef.current;
    const timer = window.setTimeout(() => {
      const base = basePatternsRef.current;
      const patternsPayload =
        base.length > 0 && setsEntries.length > 0
          ? base.map((p) => {
              const raw = patternSets[p.pattern_id];
              const parsed = raw !== undefined && raw !== "" ? Number(raw) : p.sets;
              return {
                pattern_id: p.pattern_id,
                sets: Number.isFinite(parsed) && parsed >= 0 ? parsed : p.sets,
                priority: p.priority,
              };
            })
          : undefined;
      const body: Record<string, unknown> = {
        school_id: form.school,
        season: seasonTrimmed,
        agreement_id: form.agreement_id ? Number(form.agreement_id) : null,
        formula_id: chosen ? Number(chosen) : undefined,
        buffer_pct: form.buffer === "" ? 0 : Number(form.buffer),
        growth_pct: form.growth === "" ? 0 : Number(form.growth),
        extra_qty: form.extra === "" ? 0 : Number(form.extra),
        ...(Number(form.extraStudents) ? { extra_students: Number(form.extraStudents) } : {}),
        stock_location_ids: form.locs.map(Number),
      };
      if (patternsPayload) body.patterns = patternsPayload;
      setPreviewLoading(true);
      setPreviewError(null);
      api
        .post<PlanPreview>("/production-plans/preview", body)
        .then((res) => {
          if (reqIdRef.current !== currentReq) return;
          if (res.data && Array.isArray(res.data.patterns)) {
            basePatternsRef.current = res.data.patterns;
            setPreview(res.data);
          }
        })
        .catch((err) => {
          if (reqIdRef.current !== currentReq) return;
          setPreviewError(errorMessage(err));
        })
        .finally(() => {
          if (reqIdRef.current === currentReq) setPreviewLoading(false);
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canPreview, form.school, seasonTrimmed, form.agreement_id, chosen, form.buffer, form.growth, form.extra, locsKey, setsKey]);

  const setPatternSets = (patternId: number, value: string) => {
    setForm({ ...form, patternSets: { ...patternSets, [patternId]: value } });
  };

  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? `Edit ${form.plan_no}` : "New school job card"} size="lg" submitLabel={form.id ? "Save changes" : "Make the job card"} disabled={!form.school || !seasonTrimmed || readinessFetch.loading || Boolean(readiness && !readiness.can_plan)} footerNote={blockedReason ? <span className="font-medium text-warning">{blockedReason}</span> : undefined} onFieldErrors={setErrors}
      subtitle={form.id ? undefined : "The quota is worked out for you. Nothing is made until you approve it."}
      summary={<FormSummary rows={preview ? [
        { label: "Garments (quota)", value: n(preview.totals.garments) },
        { label: "In stock", value: n(preview.totals.in_stock) },
        ...preview.fabrics.map((f) => ({ label: f.label, value: m(f.required_m) })),
        { label: "To cut", value: n(preview.totals.to_cut), strong: true },
      ] : []}>
        {!preview && <p className="text-sm text-muted-foreground">{form.id ? "The quota is worked out again after saving." : "Choose the school and season to see the garments and fabric."}</p>}
      </FormSummary>}
      description="The quota is worked out at once from the school's patterns, its strength for the season and last season's sales. You can change everything before sending it for approval."
      onSubmit={async ({ idempotencyKey }) => {
        const previewPatterns = preview?.patterns ?? basePatternsRef.current;
        const patternsBody =
          !form.id && previewPatterns.length > 0
            ? previewPatterns.map((p) => {
                const raw = patternSets[p.pattern_id];
                const parsed = raw !== undefined && raw !== "" ? Number(raw) : p.sets;
                return {
                  pattern_id: p.pattern_id,
                  sets: Number.isFinite(parsed) && parsed >= 0 ? parsed : p.sets,
                  priority: p.priority,
                };
              })
            : undefined;
        const body: Record<string, unknown> = {
          school_id: form.school, season: form.season, agreement_id: form.agreement_id ? Number(form.agreement_id) : null,
          formula_id: chosen ? Number(chosen) : undefined, buffer_pct: form.buffer || 0, growth_pct: form.growth || 0, extra_qty: form.extra || 0, extra_students: Number(form.extraStudents) || 0, needed_by: form.neededBy || null, title: form.title || null,
          stock_location_ids: form.locs.map(Number), version: form.version,
        };
        if (patternsBody) body.patterns = patternsBody;
        const r = form.id ? await api.put<PlanDetail>(`/production-plans/${form.id}`, body, { idempotencyKey }) : await api.post<PlanDetail>("/production-plans", body, { idempotencyKey });
        onDone(r.data.id);
        return r;
      }}>
      <FieldGroup title="School and season" icon={GraduationCap}>
        <Field label="School" required error={errors.school_id} hint={form.id ? "School and season stay as they are" : undefined}>
          {form.id ? <Input readOnly value={form.school_name ?? String(form.school)} /> : (
            <SchoolSelect value={form.school} onChange={(v) => setForm({ ...form, school: v, agreement_id: "", patternSets: {} })} placeholder="Choose a school" />
          )}
        </Field>
        <Field label="Season" required error={errors.season}><Input readOnly={!!form.id} value={form.season} onChange={(e) => set("season", e.target.value)} placeholder="2027-28" /></Field>
        {readiness && (readinessIssues.length > 0 || readyText) && <div className="sm:col-span-2"><ReadinessNotice issues={readinessIssues} readyText={readyText} /></div>}
        <Field label="Buffer %" error={errors.buffer_pct}><PercentInput value={form.buffer} onChange={(v) => set("buffer", v)} /></Field>
        <Field label="Extra students" error={errors.extra_students} hint="Shared over all classes"><NumberStepper min={0} value={form.extraStudents ?? "0"} onChange={(v) => set("extraStudents", v)} /></Field>
        <Field label="Needed by" error={errors.needed_by}><DateInput value={form.neededBy ?? ""} onChange={(v) => set("neededBy", v)} /></Field>
        <Field label="Count finished stock at" hint="Stock at other places is not counted">
          <ChoiceChips multiple value={form.locs} onChange={(v) => set("locs", v as string[])} options={warehouses.map((l) => ({ value: String(l.id), label: l.name }))} />
        </Field>
      </FieldGroup>
      {canPreview && (
        <FieldGroup title="Patterns and what to expect" icon={Shirt} cols={1} hint="Change the sets per student and see the garments and fabric at once.">
          <PlanPreviewTable
            preview={preview}
            loading={previewLoading}
            error={previewError}
            patternSets={patternSets}
            onChangeSets={setPatternSets}
          />
        </FieldGroup>
      )}
      {readiness?.uniform_coverage && form.school && (
        <FieldGroup title="Uniform coverage" icon={ListChecks} cols={1} action={<UniformLink schoolId={form.school} />}>
          <UniformCoverageBody coverage={readiness.uniform_coverage} />
        </FieldGroup>
      )}
      <FieldGroup title="More details" icon={SlidersHorizontal} cols={2} collapsible forceOpen={["agreement_id", "formula_id", "growth_pct", "extra_qty"].some((k) => errors[k])}
        summary={[form.agreement_id && "agreement linked", Number(form.growth) && `growth ${form.growth}%`, Number(form.extra) && `${form.extra} extra per size`, form.title].filter(Boolean).join(" · ") || "Agreement, formula, growth and title"}>
        <Field label="Agreement" error={errors.agreement_id} hint="Optional — sets agreement rates and default buffer">
          <NativeSelect
            value={form.agreement_id ?? ""}
            disabled={!form.school}
            onChange={(v) => {
              const agr = (agreements.data ?? []).find((a) => String(a.id) === v);
              setForm({
                ...form,
                agreement_id: v,
                buffer: !form.id && agr && agr.buffer_pct != null ? String(agr.buffer_pct) : form.buffer,
              });
            }}
            options={
              form.school
                ? [
                    { value: "", label: "No agreement linked" },
                    ...(agreements.data ?? []).map((a) => ({
                      value: String(a.id),
                      label: `${a.agreement_no} (${formatDate(a.start_date)} – ${formatDate(a.end_date)} · ${a.buffer_pct}% buf)`,
                    })),
                  ]
                : [{ value: "", label: "Choose a school first" }]
            }
          />
        </Field>
        <Field label="Formula" error={errors.formula_id}><NativeSelect value={chosen} onChange={(v) => set("formula", v)} options={active.map((f) => ({ value: f.id, label: `${f.name}${f.is_default ? " (default)" : ""}` }))} /></Field>
        <Field label="Title" className="sm:col-span-2" hint="Optional"><Input value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="Green Park 2027-28 uniforms" /></Field>
        <Field label="Growth %" error={errors.growth_pct}><PercentInput allowNegative value={form.growth} onChange={(v) => set("growth", v)} /></Field>
        <Field label="Extra pieces per size" error={errors.extra_qty}><NumberStepper min={0} uom="pc" value={form.extra} onChange={(v) => set("extra", v)} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

function PlanPreviewTable({
  preview,
  loading,
  error,
  patternSets,
  onChangeSets,
}: {
  preview: PlanPreview | null;
  loading: boolean;
  error: string | null;
  patternSets: Record<number, string>;
  onChangeSets: (patternId: number, value: string) => void;
}) {
  const multiFabric = (preview?.fabrics.length ?? 0) > 1;
  return (
    <section aria-label="Patterns and what to expect" className="min-w-0 max-w-full space-y-2">
      {loading && (
        <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Updating…
        </p>
      )}
      {error && (
        <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>
      )}
      {!!preview?.notes?.length && (
        <ul aria-label="Check these first" className="list-disc space-y-1 rounded-lg border border-warning/50 bg-warning/10 py-2 pl-7 pr-3 text-xs text-foreground">
          {preview.notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
      {preview && preview.patterns.length > 0 && (
        <div className="w-full max-w-full overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[48rem] text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="whitespace-nowrap px-3 py-2 text-left font-medium">Pattern</th>
                <th className="whitespace-nowrap px-3 py-2 text-left font-medium">Who wears it</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Students</th>
                <th className="w-32 min-w-[8rem] whitespace-nowrap px-3 py-2 text-right font-medium">Sets / student</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Garments (quota)</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">In stock</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">To cut</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Fabric (m)</th>
              </tr>
            </thead>
            <tbody>
              {preview.patterns.map((p) => {
                const setsVal = patternSets[p.pattern_id] ?? String(p.sets);
                return (
                  <tr key={p.pattern_id} className="border-t align-top">
                    <td className="px-3 py-2">
                      <span className="font-medium text-foreground">{p.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {p.item_name} · <span className="font-mono text-[11px]">{p.code}</span>
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">{p.groups_summary || "—"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{p.students}</td>
                    <td className="w-32 min-w-[8rem] px-3 py-2 text-right">
                      <NumberStepper
                        allowDecimal
                        step={0.5}
                        min={0}
                        max={20}
                        aria-label={`Sets per student for ${p.name}`}
                        value={setsVal}
                        onChange={(v) => onChangeSets(p.pattern_id, v)}
                      />
                      {p.sets_source && (
                        <span className="mt-0.5 block text-[11px] text-muted-foreground tabular-nums">
                          {n(p.default_sets ?? p.sets)} ({p.sets_source})
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-medium tabular-nums">{n(p.garments)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                      {n(p.in_stock)}
                      {(p.in_stock_preparation ?? 0) > 0 && (
                        <span className="block text-[11px]">({n(p.in_stock_preparation ?? 0)} being labelled)</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">{n(p.to_cut)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {!p.has_cutting_standard && p.fabric_m === null ? (
                        <span className="inline-flex flex-col items-end gap-0.5 text-xs">
                          <span className="font-medium text-warning">No cutting standard</span>
                          <Link className="text-primary hover:underline" to={p.cutting_standard_url}>Set standard</Link>
                        </span>
                      ) : (
                        <span className="inline-flex flex-col items-end gap-0.5">
                          <span className="font-medium">{m(p.fabric_m ?? 0)}</span>
                          {multiFabric && p.fabrics.length > 0 && (
                            <span className="text-[11px] text-muted-foreground">
                              {p.fabrics.map((f) => f.label).join(", ")}
                            </span>
                          )}
                          {!p.has_cutting_standard && (
                            <Link className="text-[11px] text-warning underline" to={p.cutting_standard_url}>
                              Missing standard ({p.missing_standard_sizes.join(", ")})
                            </Link>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="border-t bg-muted/30 font-semibold">
              <tr>
                <td colSpan={4} className="px-3 py-2 text-left text-xs uppercase tracking-wide text-muted-foreground">Total</td>
                <td className="px-3 py-2 text-right tabular-nums">{n(preview.totals.garments)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{n(preview.totals.in_stock)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{n(preview.totals.to_cut)}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {preview.fabrics.length > 1 ? (
                    <div className="space-y-0.5 text-right">
                      {preview.fabrics.map((f) => (
                        <div key={f.fabric_variant_id} className="text-xs font-semibold">
                          <span className="font-normal text-muted-foreground">{f.label}: </span>
                          {m(f.required_m)}
                        </div>
                      ))}
                      {preview.totals.missing_standards_count > 0 && (
                        <div className="text-[11px] font-normal text-warning">
                          + {preview.totals.missing_standards_count} without standard
                        </div>
                      )}
                    </div>
                  ) : preview.fabrics.length === 1 ? (
                    <div className="space-y-0.5 text-right">
                      <div>{m(preview.fabrics[0].required_m)}</div>
                      {preview.totals.missing_standards_count > 0 && (
                        <div className="text-[11px] font-normal text-warning">
                          + {preview.totals.missing_standards_count} without standard
                        </div>
                      )}
                    </div>
                  ) : preview.totals.missing_standards_count > 0 ? (
                    <span className="text-xs font-medium text-warning">No cutting standard</span>
                  ) : (
                    m(0)
                  )}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}
