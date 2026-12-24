import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { GraduationCap, Plus, Shirt, Trash2 } from "lucide-react";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { ItemPicker, LocationSelect, SchoolSelect, StaffSelect, VariantPicker } from "@/components/erp/Pickers";
import { Field } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, FieldGroup, NumberStepper, MoneyInput, SegmentedControl, SizeQtyGrid, SwitchRow } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useFetch } from "@/hooks/useRecord";
import { useScopedFilter } from "@/hooks/useScopedFilter";
import { api } from "@/lib/api/admin";
import { addDaysIso, formatDate, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import { CutPiecesPicker, EMPTY_CUT, UnitSelect, cutLines, type CutPick } from "./JobPickers";
import { PatternPicker } from "./PatternPicker";
import type { UnitSummary } from "./jobwork";
import { ReadinessNotice } from "@/pages/production/ReadinessNotice";
import { useReadinessFetch, type ReadinessIssue, type WorkOrderReadiness } from "@/pages/production/readinessHelpers";

interface CardDraft {
  key: number;
  itemId: number | null;
  itemName?: string;
  unitId: number | null;
  atUnit: boolean;
  kind: "fabric" | "cut_pieces" | "goods";
  sizes: Record<string, string>;
  /** Who has the card: a person and / or a department (requiremt2.md 6.3 §5). */
  staffId: number | null;
  department: string;
  issueNow: boolean;
  metres: string;
  metresEdited: boolean;
  cut: CutPick;
  fabricId: number | null;
  perPc: string;
  patternId: number | null;
  pattern: string;
  jobRate: string;
  instructions: string;
}

interface Estimate { fabrics: { variant_id: number; label: string; metres: number; available: number | null; short: number | null }[]; missing: string[]; lines: { pattern_code?: string | null; version_no: number }[] }
interface ItemDetail { item: { item_type: string }; variants: { id: number; size: string | null; variant_sku: string; is_active: boolean }[] }

let seq = 0;
const blankCard = (): CardDraft => ({
  key: ++seq, itemId: null, unitId: null, atUnit: false, kind: "fabric", sizes: {}, issueNow: true, metres: "", metresEdited: false, cut: EMPTY_CUT, fabricId: null, perPc: "", patternId: null, pattern: "", jobRate: "", instructions: "", staffId: null, department: "",
});

/**
 * "New job cards" — pick the school, then add the garments: each with its size mix, its unit and what is
 * handed to the unit (fabric in metres or cut pieces in sets). One job card is made per garment and unit,
 * all in one batch for the school, so shirts, pants and chudidar tops are tracked together.
 */
export function NewJobCards({ onClose, onDone }: { onClose: () => void; onDone: (batchId: number) => void }) {
  const { stockLocations, schoolById } = useReference();
  const [school] = useScopedFilter("school_id");
  const options = useFetch<{ return_days: number }>("/work-orders/options");
  const units = useFetch<UnitSummary[]>("/work-orders/unit-summary");
  const warehouse = stockLocations.find((l) => l.type === "warehouse")?.id ?? null;
  const [h, setH] = useState({ school_id: Number(school) || null, season: "", title: "", start_date: todayIso(), days: 60, source: warehouse, notes: "" });
  const [cards, setCards] = useState<CardDraft[]>([blankCard()]);
  const [noSizesByKey, setNoSizesByKey] = useState<Record<number, boolean>>({});
  const daysSet = useRef(false);
  useEffect(() => {
    if (options.data && !daysSet.current) { daysSet.current = true; setH((x) => ({ ...x, days: options.data!.return_days })); }
  }, [options.data]);
  const patch = (key: number) => (p: Partial<CardDraft>) => setCards((cs) => cs.map((c) => (c.key === key ? { ...c, ...p } : c)));
  const setRowNoSizes = useCallback((key: number, noSizes: boolean) => {
    setNoSizesByKey((prev) => (Boolean(prev[key]) === noSizes ? prev : { ...prev, [key]: noSizes }));
  }, []);
  const back = addDaysIso(h.start_date, h.days);
  const pieces = cards.reduce((s, c) => s + Object.values(c.sizes).reduce((a, q) => a + (Number(q) || 0), 0), 0);
  const metres = cards.reduce((sum, c) => sum + (c.kind === "fabric" && c.issueNow ? Number(c.metres) || 0 : 0), 0);
  const noUnits = !units.loading && Array.isArray(units.data) && units.data.length === 0;
  const blockedReason = cards.some((c) => !c.itemId)
    ? "Choose a garment for every work card."
    : cards.some((c) => noSizesByKey[c.key])
      ? "Cannot save: a garment has no active sizes."
      : cards.some((c) => Object.values(c.sizes).reduce((a, q) => a + (Number(q) || 0), 0) <= 0)
        ? "Cannot save: enter quantities for every work card."
        : null;

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Work cards for a school" confirmSubmit={{ title: (`Make ${cards.length} work card${cards.length === 1 ? "" : "s"}`) + "?", body: "These work cards will be created for the selected units and their material requirements recorded.", confirmLabel: `Make ${cards.length} work card${cards.length === 1 ? "" : "s"}` }} size="xl" submitLabel={`Make ${cards.length} work card${cards.length === 1 ? "" : "s"}`} disabled={Boolean(blockedReason)}
      subtitle="One batch: each garment with its sizes and its unit."
      summary={<FormSummary rows={[
        { label: "Work cards", value: cards.length },
        { label: "Pieces", value: pieces || "—" },
        ...(metres > 0 ? [{ label: "Fabric to give now", value: qty(metres, "m") }] : []),
        { label: "Expected back", value: formatDate(back), strong: true },
      ]} />}
      description={<>One school, one batch: assign each garment to its unit and optionally issue material now. For student-strength quotas and staged material reservations, <Link className="text-primary underline" to={h.school_id ? `/production/plans/new?school_id=${h.school_id}` : "/production/plans/new"}>start a School Job Card</Link>.</>}
      footerNote={blockedReason ? <span className="font-medium text-warning">{blockedReason}</span> : undefined}
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          school_id: h.school_id, season: h.season || null, title: h.title || null, notes: h.notes || null, start_date: h.start_date, expected_return_days: h.days,
          fabric_source_location_id: h.source, receipt_location_id: warehouse, status: "released",
          cards: cards.map((c) => ({
            unit_location_id: c.unitId, output_item_id: c.itemId, issue_kind: c.kind, receipt_location_id: c.atUnit ? c.unitId : warehouse,
            lines: Object.entries(c.sizes).filter(([, q]) => Number(q) > 0).map(([vid, q]) => ({ variant_id: Number(vid), planned_qty: Number(q) })),
            pattern_id: c.patternId, pattern_name: c.pattern || null, job_rate: c.jobRate || null, instructions: c.instructions || null, assigned_staff_id: c.staffId, department: c.department || null,
            fabric_variant_id: c.kind === "fabric" ? c.fabricId : null, metres_per_pc: c.kind === "fabric" && c.perPc ? c.perPc : null,
            issue: c.issueNow ? (c.kind === "fabric" ? { kind: "fabric", metres: c.metres }
              : c.kind === "goods" ? { kind: "goods", lines: Object.entries(c.sizes).filter(([, q]) => Number(q) > 0).map(([vid, q]) => ({ variant_id: Number(vid), qty: Number(q) })) }
              : { kind: "cut_pieces", lines: cutLines(c.cut) }) : null,
          })),
        };
        const r = await api.post<{ id: number }>("/production-batches", body, { idempotencyKey });
        onDone(r.data.id);
        return r;
      }}>
      <FieldGroup title="School and dates" icon={GraduationCap}>
        <Field label="School" required>
          <SchoolSelect
            value={h.school_id}
            placeholder="Choose school…"
            onChange={(id) => {
              setH({ ...h, school_id: id, season: schoolById(id)?.season ?? h.season });
              setCards((cs) => cs.map((c) => ({ ...c, patternId: null, pattern: "" })));
            }}
          />
        </Field>
        <Field label="Material comes from"><LocationSelect value={h.source} onChange={(v) => setH({ ...h, source: v })} types={["warehouse", "shop", "stall"]} /></Field>
        <Field label="Start date" required><DateInput value={h.start_date} onChange={(start_date) => setH({ ...h, start_date })} /></Field>
        <Field label="Expected back" hint={`Start + ${h.days} days = ${formatDate(back)}`}>
          <div className="flex flex-wrap items-center gap-3">
            <ChoiceChips ariaLabel="Expected return days" value={String(h.days)} onChange={(v) => setH({ ...h, days: Number(v) })} options={["60", "65", "70"].map((d) => ({ value: d, label: `${d} days` }))} />
            <NumberStepper value={String(h.days)} onChange={(v) => setH({ ...h, days: Math.max(1, Number(v) || 1) })} uom="days" min={1} max={365} />
          </div>
        </Field>
        <Field label="Season"><Input value={h.season} onChange={(e) => setH({ ...h, season: e.target.value })} placeholder="e.g. 2026-27" /></Field>
        <Field label="Batch name"><Input value={h.title} onChange={(e) => setH({ ...h, title: e.target.value })} placeholder="e.g. Term 1 uniforms" /></Field>
      </FieldGroup>

      <FieldGroup title="Garments" icon={Shirt} cols={1} hint="One work card is made for each garment and unit.">
        {noUnits && (
          <ReadinessNotice
            issues={[{ key: "no_units", severity: "warn", message: "No active production or job-work units exist yet.", action_label: "Add a unit", to: "/inventory/locations?group=units" }]}
          />
        )}
        {cards.map((c, i) => (
          <CardEditor key={c.key} card={c} index={i} schoolId={h.school_id} source={h.source} units={units.data ?? []} patch={patch(c.key)} onNoSizesChange={setRowNoSizes} onRemove={cards.length > 1 ? () => setCards((cs) => cs.filter((x) => x.key !== c.key)) : undefined} />
        ))}
        <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => setCards((cs) => [...cs, blankCard()])}><Plus className="h-4 w-4" /> Add garment</Button>
      </FieldGroup>
    </FormDialog>
  );
}

function CardEditor({ card: c, index, schoolId, source, units, patch, onNoSizesChange, onRemove }: { card: CardDraft; index: number; schoolId: number | null; source: number | null; units: UnitSummary[]; patch: (p: Partial<CardDraft>) => void; onNoSizesChange: (key: number, noSizes: boolean) => void; onRemove?: () => void }) {
  const item = useFetch<ItemDetail>(c.itemId ? `/items/${c.itemId}` : null);
  const variants = useMemo(() => (item.data?.variants ?? []).filter((v) => v.is_active), [item.data]);
  const lines = useMemo(() => Object.entries(c.sizes).filter(([, q]) => Number(q) > 0).map(([vid, q]) => ({ variant_id: Number(vid), qty: Number(q) })), [c.sizes]);
  const pcs = lines.reduce((s, l) => s + l.qty, 0);
  const [est, setEst] = useState<Estimate | null>(null);
  const edited = useRef(c.metresEdited);
  edited.current = c.metresEdited;
  const selectedUnit = useMemo(() => units.find((u) => u.id === c.unitId) ?? null, [units, c.unitId]);
  const readinessFetch = useReadinessFetch<WorkOrderReadiness>(
    c.itemId ? "/work-orders/readiness" : null,
    c.itemId
      ? {
          output_item_id: c.itemId,
          school_id: Number(schoolId) > 0 ? Number(schoolId) : undefined,
          unit_location_id: c.unitId ?? undefined,
          pattern_id: c.patternId ?? undefined,
          work_type: selectedUnit ? (selectedUnit.party_id ? "job_work" : "in_house") : undefined,
          issue_kind: c.kind,
        }
      : undefined,
  );
  const rawReadiness = readinessFetch.data;
  const readiness =
    rawReadiness &&
    typeof rawReadiness.has_sizes === "boolean" &&
    (rawReadiness.output_item_id === undefined || rawReadiness.output_item_id === c.itemId)
      ? rawReadiness
      : null;
  // The cutting standard says how many metres; the card starts from that and the user may change it.
  useEffect(() => {
    if (c.kind !== "fabric" || !c.itemId || !lines.length) { setEst(null); return; }
    const t = setTimeout(() => {
      const sid = Number(schoolId) > 0 ? Number(schoolId) : null;
      const pid = Number(c.patternId) > 0 ? Number(c.patternId) : null;
      const locId = Number(source) > 0 ? Number(source) : null;
      api.post<Estimate>("/boms/estimate", { output_item_id: c.itemId, school_id: sid, pattern_id: pid, location_id: locId, lines })
        .then((r) => {
          setEst(r.data);
          if (!edited.current && !r.data.missing.length) patch({ metres: String(+r.data.fabrics.reduce((s, f) => s + f.metres, 0).toFixed(3)) });
        }).catch(() => setEst(null));
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.kind, c.itemId, c.patternId, schoolId, source, lines]);
  const planBySize = useMemo(() => Object.fromEntries(variants.map((v) => [v.size ?? "", Number(c.sizes[v.id]) || 0])), [variants, c.sizes]);
  const noStandard = c.kind === "fabric" && !!est && est.missing.length > 0;
  const manualFabricSet = Boolean(c.fabricId) && Number(c.perPc) > 0;
  const manualJobRateSet = Number(c.jobRate) > 0;
  const hasSizes = readiness ? readiness.has_sizes : (item.data ? variants.length > 0 : true);
  const noSizes = Boolean(c.itemId && !item.loading && !readinessFetch.loading && !hasSizes);
  useEffect(() => {
    onNoSizesChange(c.key, noSizes);
  }, [c.key, noSizes, onNoSizesChange]);

  const rowIssues = useMemo(() => {
    const out: ReadinessIssue[] = [];
    if (readiness) {
      for (const issue of readiness.issues) {
        if (issue.key === "no_units") continue;
        if (issue.key === "no_fabric_standard" && (c.kind !== "fabric" || manualFabricSet)) continue;
        if (issue.key === "no_job_rate" && manualJobRateSet) continue;
        out.push(issue);
      }
    } else if (noSizes && c.itemId) {
      out.push({
        key: "no_sizes",
        severity: "error",
        message: "This garment has no active sizes yet.",
        action_label: "Add sizes",
        to: `/inventory/items/${c.itemId}/edit`,
      });
    }
    if (noStandard && !manualFabricSet && !out.some((i) => i.key === "no_fabric_standard")) {
      const sch = Number(schoolId) > 0 ? `&school=${schoolId}` : "";
      const pat = c.patternId ? `&pattern=${c.patternId}` : "";
      out.push({
        key: "no_fabric_standard",
        severity: "warn",
        message: `No cutting standard for size ${est.missing.join(", ")}.`,
        action_label: "Set cutting standard",
        to: `/production/bom/standard?item=${c.itemId}${sch}${pat}`,
      });
    }
    return out;
  }, [readiness, c.kind, c.itemId, c.patternId, manualFabricSet, manualJobRateSet, noSizes, noStandard, schoolId, est]);

  const showFabricOverride = c.kind === "fabric" && (noStandard || Boolean(readiness && !readiness.has_fabric_standard) || Boolean(c.fabricId));
  const rowReady =
    readiness &&
    !readinessFetch.loading &&
    !item.loading &&
    c.itemId &&
    rowIssues.length === 0
      ? c.unitId
        ? "Ready: sizes, fabric standard, trims and rate are set."
        : "Ready: sizes, fabric standard and trims are set."
      : null;

  return (
    <div className="space-y-3 rounded-lg border bg-card p-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Work card {index + 1}</p>
        {onRemove && <Button type="button" variant="destructiveOutline" size="sm" onClick={onRemove}><Trash2 className="h-4 w-4" /> Remove</Button>}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Unit" required><UnitSelect value={c.unitId} onChange={(id) => patch({ unitId: id })} /></Field>
        <Field label="Garment" required>
          <ItemPicker value={c.itemId} selectedLabel={c.itemName} schoolId={schoolId} types={["garment"]} onChange={(it) => patch({ itemId: it?.id ?? null, itemName: it?.name, sizes: {}, cut: EMPTY_CUT, metres: "", metresEdited: false, patternId: null, pattern: "" })} />
        </Field>
      </div>
      {!readinessFetch.loading && !item.loading && (rowIssues.length > 0 || rowReady) && (
        <ReadinessNotice compact issues={rowIssues} readyText={rowReady} />
      )}
      {!!variants.length && (
        <Field label="Pieces to make" required>
          <SizeQtyGrid sizes={variants.map((v) => ({ key: String(v.id), label: v.size ?? "Qty" }))} values={c.sizes} onChange={(sizes) => patch({ sizes })} />
        </Field>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="What goes to the unit">
          <SegmentedControl value={c.kind} onChange={(kind) => patch({ kind })} options={[{ value: "fabric", label: "Fabric (metres)" }, { value: "cut_pieces", label: "Cut pieces (sets)" }, { value: "goods", label: "Bought goods", hint: "Ready garments sent for embroidery, printing or alteration — the same pieces come back worked" }]} />
        </Field>
        <div className="flex items-end"><div className="w-full"><SwitchRow label="Issue it now" hint="Off: the card waits and you issue from its page" checked={c.issueNow} onChange={(issueNow) => patch({ issueNow })} /></div></div>
      </div>
      {c.kind === "fabric" && (
        <>
          {est && (
            <p className="rounded-md bg-muted/40 px-3 py-2 text-sm">
              <strong>{pcs}</strong> pieces{est.lines[0]?.pattern_code ? ` · pattern ${est.lines[0].pattern_code}` : ""} · {est.fabrics.map((f) => <span key={f.variant_id}>{f.label}: <strong>{qty(f.metres, "m")}</strong> needed, {qty(f.available, "m")} free{f.short ? <span className="font-semibold text-destructive"> — short {qty(f.short, "m")}</span> : null}</span>)}
            </p>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {showFabricOverride && <Field label="Fabric" required={noStandard || Boolean(readiness && !readiness.has_fabric_standard)}><VariantPicker value={c.fabricId} onChange={(v) => patch({ fabricId: v?.id ?? null })} types={["fabric"]} locationId={source} /></Field>}
            {showFabricOverride && <Field label="Metres per piece" required={noStandard || Boolean(readiness && !readiness.has_fabric_standard)}><NumberStepper uom="m" allowDecimal step={0.1} value={c.perPc} onChange={(perPc) => patch({ perPc, metres: perPc && pcs ? String(+(Number(perPc) * pcs).toFixed(3)) : c.metres })} /></Field>}
            {c.issueNow && <Field label="Metres to issue" required hint="From the cutting standard; change it if the cloth is different"><NumberStepper uom="m" allowDecimal step={1} value={c.metres} onChange={(metres) => patch({ metres, metresEdited: true })} /></Field>}
          </div>
        </>
      )}
      {c.kind === "cut_pieces" && c.issueNow && <CutPiecesPicker locationId={source} value={c.cut} onChange={(cut) => patch({ cut })} planBySize={planBySize} />}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Finished pieces go to">
          <SegmentedControl value={c.atUnit ? "unit" : "warehouse"} onChange={(v) => patch({ atUnit: v === "unit" })} options={[{ value: "warehouse", label: "Warehouse" }, { value: "unit", label: "Stay at unit", hint: "Goes straight to the school from the unit after QC" }]} />
        </Field>
        <Field label="Job rate per piece"><MoneyInput value={c.jobRate} onChange={(jobRate) => patch({ jobRate })} /></Field>
        <Field label="Instructions" className="sm:col-span-2"><Textarea rows={2} value={c.instructions} onChange={(e) => patch({ instructions: e.target.value })} placeholder="e.g. Double-stitch collar, contrast piping" /></Field>
      </div>
      <FieldGroup title="More details" collapsible cols={3} summary={[c.pattern ? `Pattern ${c.pattern}` : "Usual pattern", c.department].filter(Boolean).join(" · ")}>
        <Field label="Pattern" hint="Left empty: the one in the cutting standard">
          <PatternPicker
            value={c.patternId}
            selectedLabel={c.pattern}
            itemId={c.itemId}
            schoolId={schoolId}
            disabled={!c.itemId}
            placeholder={c.itemId ? "Default from cutting standard…" : "Choose a garment first"}
            onChange={(p) => patch({ patternId: p?.id ?? null, pattern: p?.name ?? "" })}
          />
        </Field>
        <Field label="Person / supervisor"><StaffSelect value={c.staffId} onChange={(staffId) => patch({ staffId })} /></Field>
        <Field label="Department / team"><Input value={c.department} onChange={(e) => patch({ department: e.target.value })} placeholder="e.g. Cutting, stitching" /></Field>
      </FieldGroup>
    </div>
  );
}
