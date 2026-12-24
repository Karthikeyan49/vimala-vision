import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { confirmAction } from "@/lib/confirm";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, Calculator, CheckCircle2, Cylinder, ListOrdered, Loader2, Plus, ScanBarcode, Scissors, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { CardTable } from "@/components/erp/CardTable";
import { PageHead } from "@/components/erp/PageHead";
import { Panel } from "@/components/erp/Panel";
import { Checks, MiniTable } from "@/components/erp/RecordDrawer";
import { ItemPicker, LocationSelect, SchoolSelect, StaffSelect } from "@/components/erp/Pickers";
import { PatternPicker } from "@/pages/jobwork/PatternPicker";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { DateInput, FieldGroup, KeyHints, NumberStepper, SegmentedControl, SizeQtyGrid } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CameraScanButton } from "@/components/scan/CameraScanner";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useHotkeys } from "@/hooks/useHotkeys";
import { api } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";
import "@/styles/record-form.css";
import { metres, type MixResult, type PlanResponse, type RequirementPlan, type Roll, type RollPlan, type SetPlanRequirement, type SetPlanSingle, type Standard, type StandardComponent, type StandardSize } from "./types";

type Mode = "roll" | "requirement" | "set";
/** component_no: which fabric of a two-fabric set the roll is (brief v2 I1); 1 for a one-fabric piece. */
interface CutRoll { roll_id: number | null; lot_no: string; label: string; before: number; left: string; action: "keep" | "scrap"; component_no?: number; fabric?: string }
/** pieces[pack][variant_id] — how many 1-set / 2-set / 3-set pieces of each size were cut. */
type Pieces = Record<1 | 2 | 3, Record<string, string>>;
const EMPTY_PIECES: Pieces = { 1: {}, 2: {}, 3: {} };

/**
 * PR-03 — plan a cut, then record it. The client's words: "show beforehand how many sets this roll
 * gives — one set, two sets, three sets — single size or mixed, and the wastage; then we cut
 * accordingly." Left: what is cut, from which roll (scan its label) or for which size mix. Right:
 * the calculator's answer; any line of it is one click (or Enter) into the cut. Below: what was
 * actually cut and the metres left on each roll — wastage and remnant are worked out as you type.
 */
export default function CutPlanner() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { stockLocations } = useReference();
  const [item, setItem] = useState<number | null>(params.get("item") ? Number(params.get("item")) : null);
  const [itemName, setItemName] = useState<string | null>(null);
  const [school, setSchool] = useState<number | null>(params.get("school") ? Number(params.get("school")) : null);
  const [patternId, setPatternId] = useState<number | null>(params.get("pattern") ? Number(params.get("pattern")) : null);
  const [patternName, setPatternName] = useState<string | null>(null);
  const [loc, setLoc] = useState<number | null>(params.get("location") ? Number(params.get("location")) : stockLocations.find((l) => l.type === "warehouse")?.id ?? null);
  const [mode, setMode] = useState<Mode>("roll");
  const [std, setStd] = useState<Standard | null>(null);
  const [roll, setRoll] = useState<Roll | null>(null);
  const [typedMetres, setTypedMetres] = useState("");
  const [want, setWant] = useState<Record<string, string>>({});
  const [caps, setCaps] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<PlanResponse<RollPlan | RequirementPlan> | null>(null);
  // A set cut from two or more fabrics: a size and the rolls of each fabric, or a size mix.
  const [setPlan2, setSetPlan2] = useState<SetPlanSingle | SetPlanRequirement | null>(null);
  const [setSize, setSetSize] = useState("");
  const [setRolls, setSetRolls] = useState<Record<number, Roll[]>>({});
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  // The cut being recorded.
  const [cutRolls, setCutRolls] = useState<CutRoll[]>([]);
  const [pieces, setPieces] = useState<Pieces>(EMPTY_PIECES);
  const [planMode, setPlanMode] = useState("manual");
  const [purpose, setPurpose] = useState<"sale" | "production">(params.get("wo") ? "production" : "sale");
  const [wo, setWo] = useState<string>(params.get("wo") ?? "");
  const [cutter, setCutter] = useState<number | null>(null);
  const [date, setDate] = useState(todayIso());
  const [notes, setNotes] = useState("");
  const [variance, setVariance] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { markClean } = useUnsavedChanges(cutRolls.length > 0 || !!typedMetres || !!cutter || !!notes || !!variance || Object.values(want).some(Boolean) || Object.values(caps).some(Boolean) || Object.values(pieces).some((row) => Object.values(row).some(Boolean)), "cut-planner",
    undefined, { title: "Leave this cut plan?", body: "The unposted rolls and cut quantities will be cleared." });
  const idem = useRef(newIdempotencyKey());
  const recordRef = useRef<HTMLDivElement>(null);

  // The cutting standard of the chosen piece (+ school + pattern): sizes and metres per set.
  useEffect(() => {
    if (!item) { setStd(null); return; }
    api.get<Standard>("/boms/standard", { output_item_id: item, school_id: school ?? undefined, pattern_id: patternId ?? undefined }).then((r) => {
      setStd(r.data);
      if (!school && r.data.item.school_id) setSchool(r.data.item.school_id);
    }).catch((e) => toast.error(errorMessage(e)));
  }, [item, school, patternId]);

  // A roll handed over from Fabric Rolls (?roll=).
  useEffect(() => {
    const id = params.get("roll");
    if (id) api.get<Roll>(`/rolls/${id}`).then((r) => { setRoll(r.data); setMode("roll"); }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sizes = useMemo(() => (std?.sizes ?? []).filter((s) => s.metres_per_pc), [std]);
  const sizeCells = sizes.map((s) => ({ key: String(s.variant_id), label: s.size ?? "Free size" }));
  const comps = useMemo(() => (std?.components ?? []).filter((c) => c.fabric_variant_id), [std]);
  const multi = comps.length > 1;
  useEffect(() => { if (multi && mode === "roll") setMode("set"); if (!multi && mode === "set") setMode("roll"); }, [multi, mode]);

  const runPlan = useCallback(async () => {
    if (!item) return;
    if (multi) {
      setPlan(null);
      const body = mode === "set"
        ? { output_item_id: item, school_id: school, pattern_id: patternId, wo_id: purpose === "production" && wo ? Number(wo) : null, location_id: loc, mode: "single", variant_id: Number(setSize),
            rolls: Object.entries(setRolls).flatMap(([no, rs]) => rs.map((r) => ({ roll_id: r.id, component_no: Number(no) }))) }
        : { output_item_id: item, school_id: school, pattern_id: patternId, wo_id: purpose === "production" && wo ? Number(wo) : null, location_id: loc, mode: "requirement", lines: Object.entries(want).filter(([, q]) => Number(q) > 0).map(([v, q]) => ({ variant_id: Number(v), qty: Number(q) })) };
      if (mode === "set" && (!setSize || comps.some((c) => !(setRolls[c.component_no] ?? []).length))) { setSetPlan2(null); return; }
      if (mode === "requirement" && !Object.values(want).some((v) => Number(v) > 0)) { setSetPlan2(null); return; }
      setPlanning(true);
      setPlanError(null);
      try { setSetPlan2((await api.post<SetPlanSingle | SetPlanRequirement>("/cutting/plan-set", body)).data); }
      catch (e) { setSetPlan2(null); setPlanError(errorMessage(e)); }
      finally { setPlanning(false); }
      return;
    }
    setSetPlan2(null);
    if (mode === "roll" && !roll && !Number(typedMetres)) { setPlan(null); return; }
    if (mode === "requirement" && !Object.values(want).some((v) => Number(v) > 0)) { setPlan(null); return; }
    setPlanning(true);
    setPlanError(null);
    try {
      const body = mode === "roll"
        ? { output_item_id: item, school_id: school, pattern_id: patternId, wo_id: purpose === "production" && wo ? Number(wo) : null, location_id: roll ? (roll.location_id ?? loc) : loc, mode, roll: roll ? { roll_id: roll.id } : { metres: Number(typedMetres) }, caps }
        : { output_item_id: item, school_id: school, pattern_id: patternId, wo_id: purpose === "production" && wo ? Number(wo) : null, location_id: loc, mode, lines: Object.entries(want).filter(([, q]) => Number(q) > 0).map(([v, q]) => ({ variant_id: Number(v), qty: Number(q) })) };
      const r = await api.post<PlanResponse<RollPlan | RequirementPlan>>("/cutting/plan", body);
      setPlan(r.data);
    } catch (e) {
      setPlan(null);
      setPlanError(errorMessage(e));
    } finally {
      setPlanning(false);
    }
  }, [item, school, patternId, purpose, wo, loc, mode, roll, typedMetres, want, caps, multi, setSize, setRolls, comps]);
  useEffect(() => { const t = window.setTimeout(() => { void runPlan(); }, 250); return () => window.clearTimeout(t); }, [runPlan]);

  // ── Choosing a plan line fills the cut ──
  const startCut = (rolls: CutRoll[], p: Pieces, how: string) => {
    setCutRolls(rolls);
    setPieces(p);
    setPlanMode(how);
    setVariance("");
    setError(null);
    idem.current = newIdempotencyKey();
    window.setTimeout(() => recordRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  const rollFor = (left: number): CutRoll[] => roll
    ? [{ roll_id: roll.id, lot_no: roll.lot_no, label: roll.roll_no, before: roll.metres_left, left: String(left), action: left < (plan?.settings.min_usable ?? 0.5) ? "scrap" : "keep" }]
    : [];
  const useSingle = (variantId: number, pack: 1 | 2 | 3, n: number, left: number) => startCut(rollFor(left), { ...EMPTY_PIECES, [pack]: { [String(variantId)]: String(n) } } as Pieces, pack === 1 ? "single" : "packs");
  const useMix = (m: MixResult, how: string) => startCut(rollFor(m.left), { 1: Object.fromEntries(m.lines.map((l) => [String(l.key), String(l.sets)])), 2: {}, 3: {} }, how);
  const compOf = (no: number) => comps.find((c) => c.component_no === no);
  const useSetSingle = (p: SetPlanSingle) => startCut(p.components.flatMap((c) => c.rolls.filter((r) => r.sets > 0).map((r) => {
    const roll = (setRolls[c.component_no] ?? []).find((x) => x.id === r.roll_id);
    return { roll_id: r.roll_id, lot_no: roll?.lot_no ?? "", label: r.label, before: r.metres, left: String(r.left), action: r.left_usable ? "keep" : "scrap", component_no: c.component_no, fabric: c.component } as CutRoll;
  })), { 1: { [String(p.variant_id)]: String(p.sets) }, 2: {}, 3: {} }, "single");
  const useSetRequirement = (p: SetPlanRequirement) => {
    // Every fabric cuts the same pieces: what was asked, less the most any fabric is short of.
    const one: Record<string, string> = {};
    for (const [v, q] of Object.entries(want)) {
      const short = Math.max(0, ...p.components.map((c) => c.short.find((x) => String(x.key) === v)?.pieces ?? 0));
      if (Number(q) - short > 0) one[v] = String(Number(q) - short);
    }
    startCut(p.components.flatMap((c) => c.plan.map((r) => ({ roll_id: r.roll_id, lot_no: r.lot_no, label: r.label, before: r.metres, left: String(r.left), action: r.left_usable ? "keep" : "scrap",
      component_no: c.component_no, fabric: c.component } as CutRoll))), { 1: one, 2: {}, 3: {} }, "requirement");
  };
  const useRequirement = (r: RequirementPlan) => {
    const one: Record<string, string> = {};
    for (const p of r.plan) for (const c of p.cut) one[String(c.key)] = String((Number(one[String(c.key)] || 0)) + c.pieces);
    startCut(r.plan.map((p) => ({ roll_id: p.roll_id, lot_no: p.lot_no, label: p.label, before: p.metres, left: String(p.left), action: p.left_usable ? "keep" : "scrap" })), { 1: one, 2: {}, 3: {} }, "requirement");
  };

  // ── Live figures of the cut being recorded ──
  const totalSets = ([1, 2, 3] as const).reduce((s, p) => s + Object.values(pieces[p]).reduce((a, v) => a + (Number(v) || 0) * p, 0), 0);
  const perSet = (s: StandardSize) => {
    const slab = [...s.slabs].filter((x) => x.min_qty <= totalSets).sort((a, b) => b.min_qty - a.min_qty)[0];
    return slab ? slab.metres_per_pc : s.metres_per_pc ?? 0;
  };
  const setsOf = (variantId: number) => ([1, 2, 3] as const).reduce((a, p) => a + (Number(pieces[p][String(variantId)]) || 0) * p, 0);
  const piecesM = Math.round(sizes.reduce((sum, s) => sum + setsOf(s.variant_id) * perSet(s), 0) * 1000) / 1000;
  const usedM = Math.round(cutRolls.reduce((s, r) => s + Math.max(0, r.before - (Number(r.left) || 0)), 0) * 1000) / 1000;
  // Each fabric of a set: what its pieces need against what its rolls gave.
  const byFabric = multi ? comps.map((c) => {
    const need = c.component_no === 1 ? Math.round(sizes.reduce((sum, s) => sum + setsOf(s.variant_id) * perSet(s), 0) * 1000) / 1000
      : Math.round(c.sizes.reduce((sum, s) => {
          const slab = [...s.slabs].filter((x) => x.min_qty <= totalSets).sort((a, b) => b.min_qty - a.min_qty)[0];
          return sum + setsOf(s.variant_id) * (slab ? slab.metres_per_pc : s.metres_per_pc ?? 0);
        }, 0) * 1000) / 1000;
    const used = Math.round(cutRolls.filter((r) => (r.component_no ?? 1) === c.component_no).reduce((a, r) => a + Math.max(0, r.before - (Number(r.left) || 0)), 0) * 1000) / 1000;
    return { c, need, used };
  }) : [];
  const fabricMissing = byFabric.find((f) => f.need > 0 && f.used <= 0);
  // A set's pieces need every fabric: the totals add each fabric's need, and wastage is worked out fabric by fabric.
  const needM = multi ? Math.round(byFabric.reduce((a, f) => a + f.need, 0) * 1000) / 1000 : piecesM;
  const wasteM = multi ? Math.round(byFabric.reduce((a, f) => a + Math.max(0, f.used - f.need), 0) * 1000) / 1000 : Math.round(Math.max(0, usedM - piecesM) * 1000) / 1000;

  const keptM = cutRolls.filter((r) => r.action === "keep").reduce((s, r) => s + (Number(r.left) || 0), 0);
  const scrapM = cutRolls.filter((r) => r.action === "scrap").reduce((s, r) => s + (Number(r.left) || 0), 0);
  const overStandard = multi ? byFabric.some((f) => f.used > 0 && f.need > f.used + 0.0005) : piecesM > usedM + 0.0005 && usedM > 0;
  const canPost = can("cutting.manage") && !!item && !!loc && cutRolls.length > 0 && totalSets > 0 && !fabricMissing && (!overStandard || !!variance.trim());

  const post = async () => {
    if (!canPost || busy) return;
    if (!(await confirmAction({ title: "Post this cut?", body: `${totalSets} sets will be recorded from ${cutRolls.length} rolls; fabric stock and remnants will change.`, confirmLabel: "Post cut" }))) return;
    setBusy(true);
    setError(null);
    try {
      const body = {
        location_id: loc, output_item_id: item, school_id: school, pattern_id: patternId, purpose, wo_id: purpose === "production" && wo ? Number(wo) : null, cutter_id: cutter, plan_mode: planMode, cut_date: date,
        notes: notes || null, variance_note: variance || null,
        rolls: cutRolls.map((r) => ({ roll_id: r.roll_id, lot_no: r.lot_no, component_no: r.component_no ?? null, metres_left: Number(r.left) || 0, remnant_action: r.action })),
        lines: ([1, 2, 3] as const).flatMap((p) => Object.entries(pieces[p]).filter(([, n]) => Number(n) > 0).map(([v, n]) => ({ variant_id: Number(v), pack_sets: p, packs: Number(n) }))),
      };
      const r = await api.post<{ id: number; cut_no: string }>("/cut-orders", body, { idempotencyKey: idem.current });
      toast.success(r.message ?? "Cut posted");
      markClean();
      navigate("/production/cutting", { state: { openCut: r.data.id } });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  useHotkeys({ "ctrl+enter": () => { void post(); } });

  return (
    <div className="space-y-5">
      <div className="record-form"><PageHead kind="form" code="PR-03" title="New cut" subtitle="See what the roll gives, choose a line, then record what was really cut." backTo="/production/cutting" backLabel="Cutting" icon={Scissors} /></div>
      <div className="grid items-start gap-5 xl:grid-cols-[400px_minmax(0,1fr)]">
        <Panel title="1. What to cut" icon={Scissors}>
          <div className="space-y-4">
            <Field label="Cut piece" required><ItemPicker value={item} selectedLabel={itemName} schoolId={school} onChange={(i) => { setItem(i?.id ?? null); setItemName(i?.name ?? null); setPatternId(null); setPatternName(null); setPlan(null); setSetPlan2(null); setWant({}); setCaps({}); }} types={["cut_kit"]} placeholder="Search cut piece…" /></Field>
            <Field label="School"><SchoolSelect value={school} onChange={(v) => { setSchool(v); setPatternId(null); setPatternName(null); setPlan(null); setSetPlan2(null); }} /></Field>
            <Field label="Pattern"><PatternPicker value={patternId} selectedLabel={patternName} itemId={item} schoolId={school} disabled={!item} onChange={(p) => { setPatternId(p?.id ?? null); setPatternName(p?.name ?? null); setPlan(null); setSetPlan2(null); }} /></Field>
            <Field label="Cut at" required><LocationSelect value={loc} onChange={(v) => { setLoc(v); if (roll && roll.location_id !== v) setRoll(null); }} types={["warehouse", "shop", "stall", "unit"]} mine /></Field>
          {std && <StandardBadge std={std} />}
          <SegmentedControl value={mode} onChange={(m) => { setMode(m); setPlan(null); setSetPlan2(null); }} ariaLabel="Plan from" options={[
            multi ? { value: "set", label: "From the rolls", icon: Cylinder, hint: "How many complete sets do these rolls give?" } : { value: "roll", label: "From a roll", icon: Cylinder, hint: "How many sets does this roll give?" },
            { value: "requirement", label: "For a size mix", icon: ListOrdered, hint: "How much fabric for these pieces, from which rolls?" },
          ]} />
          {mode === "set" ? (
            <SetRollsChooser comps={comps} sizes={sizes} size={setSize} onSize={setSetSize} rolls={setRolls} onRolls={setSetRolls} loc={loc} />
          ) : mode === "roll" ? (
            <RollChooser roll={roll} onRoll={setRoll} loc={loc} fabric={std?.fabric_variant_id ?? null} metres={typedMetres} onMetres={setTypedMetres} />
          ) : (
            <Field label="Pieces wanted per size" required hint="↑ ↓ change, ← → move">
              {sizeCells.length ? <SizeQtyGrid sizes={sizeCells} values={want} onChange={setWant} uom="set" autoFocus /> : <p className="text-sm text-muted-foreground">Choose the cut piece first.</p>}
            </Field>
          )}
          {mode === "roll" && sizeCells.length > 0 && (
            <details className="rounded-md border px-3 py-2 text-sm">
              <summary className="cursor-pointer text-muted-foreground">Limit the mix (at most this many of a size)</summary>
              <div className="pt-2"><SizeQtyGrid sizes={sizeCells} values={caps} onChange={setCaps} uom="set" /></div>
            </details>
          )}
          </div>
        </Panel>

        <Panel title="2. What it gives" icon={Calculator}>
          {!item ? <Hint icon={Scissors} text="Choose the cut piece (the school's pattern) to see its sizes and metres per set." />
            : !sizes.length ? <Hint icon={AlertTriangle} tone="warn" text={<>This piece has no cutting standard yet. <Link className="font-medium text-primary underline" to="/production/bom">Set its metres per size</Link> first.</>} />
            : planError ? <Hint icon={AlertTriangle} tone="warn" text={planError} />
            : multi ? (!setPlan2 ? <Hint icon={Calculator} text={mode === "set" ? "Choose the size and at least one roll of each fabric." : "Enter how many sets of each size are wanted."} />
              : setPlan2.mode === "single" ? <SetSingleResults plan={setPlan2} busy={planning} onUse={useSetSingle} />
              : <SetRequirementResults plan={setPlan2} busy={planning} onUse={useSetRequirement} onFits={(lines) => setWant(Object.fromEntries(lines.filter((l) => l.qty > 0).map((l) => [String(l.variant_id), String(l.qty)])))} />)
            : !plan ? <Hint icon={Calculator} text={mode === "roll" ? "Scan a roll, pick one, or type its metres." : "Enter how many pieces of each size are wanted."} />
            : plan.mode === "roll" ? <RollResults plan={plan as PlanResponse<RollPlan>} busy={planning} onSingle={useSingle} onMix={useMix} />
            : <RequirementResults plan={plan as PlanResponse<RequirementPlan>} busy={planning} onUse={useRequirement} />}
          {plan?.warning && <p className="flex items-center gap-2 text-sm text-warning"><AlertTriangle className="h-4 w-4" />{plan.warning}</p>}
          {!!plan?.missing.length && <p className="text-xs text-warning">No standard for size {plan.missing.join(", ")} — those sizes are left out.</p>}
        </Panel>
      </div>

      <div ref={recordRef} className="scroll-mt-4">
      <Panel title="3. What was cut" icon={CheckCircle2} action={<Button type="button" variant="outline" size="sm" onClick={() => startCut(rollFor(roll?.metres_left ?? 0), pieces, "manual")} disabled={!item}><Plus className="h-4 w-4" /> Enter by hand</Button>}>
        {!cutRolls.length && !totalSets ? <p className="text-sm text-muted-foreground">Choose a line above and its rolls and pieces fill in here. Correct them to what was really cut.</p> : <>
          <Field label="Rolls used — metres left after cutting" required>
            <RollsTable rows={cutRolls} onChange={setCutRolls} minUsable={plan?.settings.min_usable ?? 0.5} loc={loc} fabric={std?.fabric_variant_id ?? null} comps={multi ? comps : []} />
          </Field>
          <Field label="Pieces cut" required hint="A 2-set piece is one length for two uniforms (it adds 2 sets).">
            <PackGrid sizes={sizes} pieces={pieces} onChange={setPieces} />
          </Field>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Figure label="Sets cut" value={totalSets} />
            <Figure label="Pieces need" value={metres(needM)} />
            <Figure label="Fabric used" value={metres(usedM)} />
            <Figure label="Wasted" value={`${metres(wasteM)}${usedM ? ` · ${Math.round(((wasteM + scrapM) / usedM) * 1000) / 10}%` : ""}`} tone={wasteM > 2 ? "warn" : undefined} />
            <Figure label="Back to stock / scrap" value={`${metres(keptM)} / ${metres(scrapM)}`} />
          </div>
          {multi && (
            <MiniTable rows={byFabric} columns={[
              { label: "Fabric of the set", render: (f) => <span><strong>{f.c.component}</strong><span className="block text-[11px] text-muted-foreground">{f.c.fabric_label}</span></span> },
              { label: "Pieces need", align: "right", render: (f) => metres(f.need) },
              { label: "Rolls gave", align: "right", render: (f) => metres(f.used) },
              { label: "Waste", align: "right", render: (f) => (f.used > 0 ? metres(Math.max(0, f.used - f.need)) : <span className="text-warning">add its rolls</span>) },
            ]} />
          )}
          {fabricMissing && <p className="text-sm text-warning">Add the {fabricMissing.c.component} rolls ({fabricMissing.c.fabric_label}) that were cut — every fabric of the set leaves its own rolls.</p>}
          {overStandard && <Field label="Why do the pieces need more than was used?" required hint="The standard may be high for this pattern — say so, and update it in Cutting Standards."><Input value={variance} onChange={(e) => setVariance(e.target.value)} placeholder="Tighter marker; standard to be revised" /></Field>}
          <FieldGroup cols={2}>
            <Field label="Cut for"><SegmentedControl value={purpose} onChange={setPurpose} options={[{ value: "sale", label: "Sale" }, { value: "production", label: "Work card" }]} /></Field>
            {purpose === "production" && <Field label="Work card"><JobCardSelect value={wo} onChange={setWo} school={school} /></Field>}
            <Field label="Cutter"><StaffSelect value={cutter} onChange={setCutter} placeholder="Choose cutter" emptyText="No matching active staff" /></Field>
            <Field label="Cut date"><DateInput value={date} onChange={setDate} presets={["today", "yesterday"]} /></Field>
            <Field label="Note" className="sm:col-span-2"><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Table, batch note…" /></Field>
          </FieldGroup>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <KeyHints items={[["Ctrl+Enter", "Post the cut"], ["↑ ↓", "change a number"]]} />
            <Button onClick={() => void post()} disabled={!canPost || busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Post cut</Button>
          </div>
        </>}
      </Panel>
      </div>
      <Checks items={["The fabric used leaves the roll; the pieces come into stock in sets; the rest of what was used is waste, recorded apart.", "What is left on a roll goes back to stock as a remnant, or to scrap when it is too short to use.", "Pressing Post again after an error never cuts twice."]} />
    </div>
  );
}

function StandardBadge({ std }: { std: Standard }) {
  return (
    <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs">
      <p className="font-medium text-foreground">{std.pattern.name ?? std.item.name}{std.pattern.code ? <span className="ml-1 font-mono text-muted-foreground">{std.pattern.code}</span> : null}</p>
      {(std.components?.filter((c) => c.fabric_variant_id).length ?? 0) > 1 ? std.components.filter((c) => c.fabric_variant_id).map((c) => (
        <div key={c.component_no} className="mt-1">
          <p className="text-muted-foreground"><strong className="text-foreground">{c.component}</strong> · {c.fabric_label}</p>
          <p className="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">{c.sizes.map((s) => <span key={s.variant_id}><strong>{s.size ?? "Free"}</strong> {s.metres_per_pc ? `${s.metres_per_pc} m` : "—"}</span>)}</p>
        </div>
      )) : <>
        <p className="text-muted-foreground">Cut from {std.fabric_label ?? "—"}</p>
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">{std.sizes.map((s) => <span key={s.variant_id}><strong>{s.size ?? "Free"}</strong> {s.metres_per_pc ? `${s.metres_per_pc} m` : "—"}{s.slabs.length ? "*" : ""}</span>)}</p>
      </>}
      {std.sizes.some((s) => s.slabs.length) && <p className="mt-0.5 text-[10px] text-muted-foreground">* less per piece in big batches</p>}
    </div>
  );
}

/** Scan a roll label, pick a roll at the location, or just type the metres. */
function RollChooser({ roll, onRoll, loc, fabric, metres: typed, onMetres }: { roll: Roll | null; onRoll: (r: Roll | null) => void; loc: number | null; fabric: number | null; metres: string; onMetres: (v: string) => void }) {
  const [code, setCode] = useState("");
  const [rolls, setRolls] = useState<Roll[]>([]);
  const scan = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!loc || !fabric) { setRolls([]); return; }
    api.get<Roll[]>("/rolls", { location_id: loc, variant_id: fabric, status: "in_stock", per_page: 100, sort: "left", dir: "asc" }).then((r) => setRolls(r.data ?? [])).catch(() => setRolls([]));
  }, [loc, fabric]);
  const lookup = async (raw = code) => {
    const value = raw.trim();
    if (!value) return;
    try { const r = await api.get<Roll>("/rolls/lookup", { code: value }); onRoll(r.data); setCode(""); } catch (e) { toast.error(errorMessage(e)); scan.current?.select(); }
  };
  if (roll) {
    const rollMeta = `${roll.fabric_name} · ${roll.location_name ?? "—"}`;
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border border-primary/40 bg-primary/5 px-3 py-2">
        <div className="min-w-0"><p className="font-mono text-sm font-semibold">{roll.roll_no}</p><p className="truncate text-xs text-muted-foreground" title={rollMeta}>{rollMeta}</p></div>
        <div className="shrink-0 text-right"><p className="whitespace-nowrap text-lg font-bold tabular-nums">{metres(roll.metres_left)}</p><Button type="button" size="sm" variant="outline" className="mt-1 h-7 px-2 text-xs" onClick={() => onRoll(null)}>Change roll</Button></div>
      </div>
    );
  }
  return (
    <div className="grid gap-3">
      <Field label="Scan the roll label">
        <div className="flex min-w-0 items-center gap-2">
          <div className="relative min-w-0 flex-1"><ScanBarcode className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input data-own-enter="" ref={scan} autoFocus className="pl-9" placeholder="RL-00012 — Enter" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void lookup(); } }} /></div>
          <CameraScanButton onScan={lookup} />
        </div>
      </Field>
      {rolls.length > 0 && <Field label={`…or pick a roll here (${rolls.length})`}>
        <div className="max-h-48 space-y-1 overflow-y-auto">{rolls.map((r) => (
          <button key={r.id} type="button" onClick={() => onRoll(r)} className="flex w-full cursor-pointer items-center justify-between rounded-md border border-input bg-card px-3 py-1.5 text-left text-sm transition-colors hover:border-primary/50 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className="font-mono">{r.roll_no}</span><span className="tabular-nums font-semibold">{metres(r.metres_left)}</span>
          </button>
        ))}</div>
      </Field>}
      <Field label="…or type the metres" hint="For a length without a roll label"><NumberStepper value={typed} onChange={onMetres} uom="m" step={1} /></Field>
    </div>
  );
}

function RollResults({ plan, busy, onSingle, onMix }: { plan: PlanResponse<RollPlan>; busy: boolean; onSingle: (v: number, pack: 1 | 2 | 3, n: number, left: number) => void; onMix: (m: MixResult, how: string) => void }) {
  const r = plan.result;
  // The cell of the single-size table to point at: the least wastage, then the least left over.
  let best = { key: -1, pack: 0, waste: Infinity, left: Infinity };
  for (const s of r.single) for (const p of s.packs) {
    if (p.pieces > 0 && (p.wastage < best.waste - 1e-9 || (Math.abs(p.wastage - best.waste) < 1e-9 && p.left < best.left))) best = { key: s.key, pack: p.pack_sets, waste: p.wastage, left: p.left };
  }
  return (
    <div className={cn("space-y-4 transition-opacity", busy && "opacity-60")}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
        <span><strong className="text-lg tabular-nums">{metres(r.length)}</strong> on the roll</span>
        <span className="text-muted-foreground">−{metres(r.end_loss)} roll ends = <strong className="text-foreground">{metres(r.usable_length)}</strong> to cut</span>
        <span className="text-muted-foreground">ends under {metres(r.min_usable)} are scrap</span>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <MixCard title="All sizes together" sub="sizes in proportion, the rest filled with the least waste" mix={r.balanced} onUse={() => onMix(r.balanced, "mixed")} primary />
        <MixCard title="Least waste" sub="any mix of sizes" mix={r.mixed} onUse={() => onMix(r.mixed, "mixed")} />
      </div>
      <CardTable>
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr><th className="px-3 py-2 text-left">One size only</th><th className="px-3 py-2 text-right">Metres per set</th>{[1, 2, 3].map((p) => <th key={p} className="px-3 py-2 text-center">{p}-set pieces</th>)}</tr>
          </thead>
          <tbody>
            {r.single.map((s) => (
              <tr key={s.key} className="border-t">
                <td className="px-3 py-1.5 font-semibold">{s.label}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{s.metres_per_set}</td>
                {s.packs.map((p) => {
                  const isBest = best.key === s.key && best.pack === p.pack_sets;
                  return (
                    <td key={p.pack_sets} className="px-1.5 py-1">
                      <button type="button" disabled={!p.pieces} title={!p.pieces ? "Too short for even 1 piece" : undefined} onClick={() => onSingle(s.key, p.pack_sets as 1 | 2 | 3, p.pieces, p.left)}
                        className={cn("w-full rounded-md border border-input bg-card px-2 py-1 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40", p.pieces && "cursor-pointer hover:border-primary/60 hover:bg-primary/5", isBest && "border-success/40 bg-success/10")}>
                        <span className="block font-semibold tabular-nums">{p.pieces} pcs{p.pack_sets > 1 ? ` · ${p.sets} sets` : ""}</span>
                        <span className={cn("block text-[11px] tabular-nums", p.left_usable ? "text-success" : p.left > 0 ? "text-warning" : "text-muted-foreground")}>{p.left > 0 ? `${metres(p.left)} ${p.left_usable ? "remnant" : "waste"}` : "nothing left"}</span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </CardTable>
    </div>
  );
}

function MixCard({ title, sub, mix, onUse, primary }: { title: string; sub: string; mix: MixResult; onUse: () => void; primary?: boolean }) {
  return (
    <div className={cn("rounded-lg border p-3", primary && "border-primary/40")}>
      <div className="flex items-start justify-between gap-2">
        <div><p className="font-semibold">{title}</p><p className="text-xs text-muted-foreground">{sub}</p></div>
        <Button size="sm" variant={primary ? "default" : "outline"} onClick={onUse} disabled={!mix.sets}>Cut this</Button>
      </div>
      <p className="mt-2 flex flex-wrap gap-1.5">{mix.lines.map((l) => <span key={l.key} className="rounded border bg-muted/40 px-2 py-0.5 text-sm tabular-nums"><strong>{l.label}</strong> × {l.sets}</span>)}</p>
      <p className="mt-2 text-xs text-muted-foreground"><strong className="text-foreground">{mix.sets} sets</strong> · uses {metres(mix.metres_used)} · {mix.left > 0 ? `${metres(mix.left)} ${mix.left_usable ? "remnant" : "waste"} (${mix.wastage_pct}%)` : "nothing left"}</p>
    </div>
  );
}

function RequirementResults({ plan, busy, onUse }: { plan: PlanResponse<RequirementPlan>; busy: boolean; onUse: (r: RequirementPlan) => void }) {
  const r = plan.result;
  return (
    <div className={cn("space-y-3 transition-opacity", busy && "opacity-60")}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Figure label={`Fabric for ${plan.batch} pieces`} value={metres(r.metres_needed)} />
        <Figure label="On rolls here" value={metres(r.metres_available)} />
        <Figure label="Short" value={metres(r.metres_short)} tone={r.metres_short > 0 ? "warn" : "good"} />
        <Figure label="Rolls to open" value={r.rolls_used} />
      </div>
      {r.metres_short > 0 && <p className="flex items-center gap-2 rounded-md bg-warning/10 px-3 py-2 text-sm text-warning"><AlertTriangle className="h-4 w-4" /> Not enough fabric here: {r.short.map((s) => `${s.label} × ${s.pieces}`).join(", ")} ({metres(r.metres_short)}) cannot be cut. Transfer or purchase the fabric.</p>}
      <MiniTable rows={r.plan} empty="No rolls of this fabric at this location" columns={[
        { label: "Roll", render: (p) => <span className="font-mono font-medium">{p.label}</span> },
        { label: "Metres", align: "right", render: (p) => metres(p.metres) },
        { label: "Cut from it", render: (p) => p.cut.map((c) => `${c.label} × ${c.pieces}`).join(", ") },
        { label: "Used", align: "right", render: (p) => metres(p.metres_used) },
        { label: "Left", align: "right", render: (p) => <span className={p.left_usable ? "text-success" : "text-warning"}>{metres(p.left)} {p.left_usable ? "remnant" : "waste"}</span> },
      ]} />
      <div className="flex items-center justify-between gap-2 text-sm"><span className="text-muted-foreground">Remnants back to stock {metres(r.remnant)} · waste {metres(r.wastage)}</span><Button onClick={() => onUse(r)} disabled={!r.plan.length}>Cut this plan</Button></div>
    </div>
  );
}

/** The rolls of the cut: what was on each, what is left, and whether the end is kept or scrapped. */
function RollsTable({ rows, onChange, minUsable, loc, fabric, comps }: { rows: CutRoll[]; onChange: (r: CutRoll[]) => void; minUsable: number; loc: number | null; fabric: number | null; comps: StandardComponent[] }) {
  const [code, setCode] = useState("");
  const multi = comps.length > 1;
  const add = async (raw = code) => {
    const value = raw.trim();
    if (!value) return;
    try {
      const r = (await api.get<Roll>("/rolls/lookup", { code: value })).data;
      const comp = multi ? comps.find((c) => c.fabric_variant_id === r.variant_id) : null;
      if (multi && !comp) { toast.error(`${r.roll_no} is ${r.fabric_name} — not a fabric of this set`); return; }
      if (!multi && fabric && r.variant_id !== fabric) { toast.error(`${r.roll_no} is ${r.fabric_name} — not this pattern's fabric`); return; }
      const here = r.places?.find((p) => p.location_id === loc)?.on_hand ?? 0;
      if (!here) { toast.error(`${r.roll_no} is not at this location`); return; }
      if (rows.some((x) => x.roll_id === r.id)) { setCode(""); return; }
      onChange([...rows, { roll_id: r.id, lot_no: r.lot_no, label: r.roll_no, before: here, left: "0", action: "scrap", component_no: comp?.component_no, fabric: comp?.component }]);
      setCode("");
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const set = (i: number, patch: Partial<CutRoll>) => onChange(rows.map((r, j) => {
    if (j !== i) return r;
    const n = { ...r, ...patch };
    if (patch.left !== undefined) n.action = (Number(n.left) || 0) < minUsable ? "scrap" : "keep";
    return n;
  }));
  return (
    <div className="space-y-2">
      <CardTable>
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground"><tr><th className="px-3 py-2 text-left">Roll</th>{multi && <th className="px-3 py-2 text-left">Fabric</th>}<th className="px-3 py-2 text-right">Had</th><th className="w-44 px-3 py-2 text-right">Left after cutting</th><th className="w-56 px-3 py-2 text-left">The end</th><th /></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.roll_id}-${r.lot_no}`} className="border-t">
                <td className="px-3 py-1.5 font-mono font-medium">{r.label}</td>
                {multi && <td className="px-3 py-1.5 text-xs">{r.fabric ?? comps.find((c) => c.component_no === (r.component_no ?? 1))?.component}</td>}
                <td className="px-3 py-1.5 text-right tabular-nums">{metres(r.before)}</td>
                <td className="w-44 px-2 py-1"><NumberStepper value={r.left} onChange={(v) => set(i, { left: v })} uom="m" step={0.1} max={r.before} /></td>
                <td className="w-56 px-2 py-1"><SegmentedControl size="sm" value={r.action} onChange={(a) => set(i, { action: a })} options={[{ value: "keep", label: "Keep (remnant)" }, { value: "scrap", label: "Scrap" }]} /></td>
                <td className="px-1"><Button type="button" size="icon" variant="outline" className="h-7 w-7" aria-label="Remove roll" onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button></td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={multi ? 6 : 5} className="px-3 py-4 text-center text-muted-foreground">Scan the roll(s) that were cut</td></tr>}
          </tbody>
        </table>
      </CardTable>
      <div className="flex min-w-0 max-w-xs items-center gap-2">
        <div className="relative min-w-0 flex-1"><ScanBarcode className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input data-own-enter="" className="min-h-10 pl-9" placeholder="Add a roll — scan, Enter" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void add(); } }} /></div>
        <CameraScanButton onScan={add} />
      </div>
    </div>
  );
}

/** A set of two fabrics: the size, and the rolls of each fabric at the location (brief v2 I1, CUT-05). */
function SetRollsChooser({ comps, sizes, size, onSize, rolls, onRolls, loc }: {
  comps: StandardComponent[]; sizes: StandardSize[]; size: string; onSize: (v: string) => void; rolls: Record<number, Roll[]>; onRolls: (r: Record<number, Roll[]>) => void; loc: number | null;
}) {
  const [here, setHere] = useState<Record<number, Roll[]>>({});
  useEffect(() => {
    if (!loc) { setHere({}); return; }
    Promise.all(comps.map((c) => api.get<Roll[]>("/rolls", { location_id: loc, variant_id: c.fabric_variant_id ?? undefined, status: "in_stock", per_page: 100, sort: "left", dir: "asc" })
      .then((r) => [c.component_no, r.data ?? []] as const).catch(() => [c.component_no, []] as const)))
      .then((all) => setHere(Object.fromEntries(all)));
  }, [loc, comps]);
  const toggle = (no: number, r: Roll) => {
    const cur = rolls[no] ?? [];
    onRolls({ ...rolls, [no]: cur.some((x) => x.id === r.id) ? cur.filter((x) => x.id !== r.id) : [...cur, r] });
  };
  return (
    <div className="space-y-3">
      <Field label="Size" required><NativeSelect value={size} onChange={onSize} placeholder="Choose the size" options={sizes.map((s) => ({ value: String(s.variant_id), label: s.size ?? "Free size" }))} /></Field>
      {comps.map((c) => (
        <Field key={c.component_no} label={`${c.component} rolls — ${c.fabric_label ?? ""}`} required>
          {(here[c.component_no] ?? []).length ? (
            <div className="max-h-40 space-y-1 overflow-y-auto">{(here[c.component_no] ?? []).map((r) => {
              const on = (rolls[c.component_no] ?? []).some((x) => x.id === r.id);
              return (
                <button key={r.id} type="button" aria-pressed={on} onClick={() => toggle(c.component_no, r)}
                  className={cn("flex w-full cursor-pointer items-center justify-between rounded-md border px-3 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", on ? "border-primary bg-primary font-semibold text-primary-foreground shadow-sm" : "border-input bg-card hover:border-primary/50 hover:bg-muted/40")}>
                  <span className="font-mono">{on ? "✓ " : ""}{r.roll_no}</span><span className="tabular-nums font-semibold">{metres(r.metres_left)}</span>
                </button>
              );
            })}</div>
          ) : <p className="text-sm text-muted-foreground">No rolls of this fabric here.</p>}
        </Field>
      ))}
    </div>
  );
}

function SetSingleResults({ plan, busy, onUse }: { plan: SetPlanSingle; busy: boolean; onUse: (p: SetPlanSingle) => void }) {
  return (
    <div className={cn("space-y-3 transition-opacity", busy && "opacity-60")}>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 p-3">
        <div>
          <p className="text-2xl font-bold tabular-nums">{plan.sets} complete set{plan.sets === 1 ? "" : "s"} <span className="text-base font-medium text-muted-foreground">· size {plan.size}</span></p>
          {plan.limiting && <p className="text-sm text-warning">{plan.limiting.component} ({plan.limiting.fabric_label}) runs out first.</p>}
        </div>
        <Button onClick={() => onUse(plan)} disabled={!plan.sets}>Cut this</Button>
      </div>
      {plan.components.map((c) => (
        <div key={c.component_no} className="space-y-1">
          <p className="text-sm"><strong>{c.component}</strong> <span className="text-muted-foreground">· {c.fabric_label} · {c.metres_per_set} m a set · {metres(c.metres)} for {plan.sets} · enough for {c.possible}</span></p>
          <MiniTable rows={c.rolls} columns={[
            { label: "Roll", render: (r) => <span className="font-mono font-medium">{r.label}</span> }, { label: "Metres", align: "right", render: (r) => metres(r.metres) },
            { label: "Sets from it", align: "right", render: (r) => `${r.sets} of ${r.can_give}` }, { label: "Used", align: "right", render: (r) => metres(r.metres_used) },
            { label: "Left", align: "right", render: (r) => <span className={r.left_usable ? "text-success" : r.left > 0 ? "text-warning" : ""}>{r.left > 0 ? `${metres(r.left)} ${r.left_usable ? "remnant" : "waste"}` : "nothing"}</span> },
          ]} />
        </div>
      ))}
    </div>
  );
}

function SetRequirementResults({ plan, busy, onUse, onFits }: { plan: SetPlanRequirement; busy: boolean; onUse: (p: SetPlanRequirement) => void; onFits: (l: { variant_id: number; qty: number }[]) => void }) {
  return (
    <div className={cn("space-y-3 transition-opacity", busy && "opacity-60")}>
      <MiniTable rows={plan.components} columns={[
        { label: "Fabric of the set", render: (c) => <span><strong>{c.component}</strong><span className="block text-[11px] text-muted-foreground">{c.fabric_label}</span></span> },
        { label: `For ${plan.batch} sets`, align: "right", render: (c) => <strong>{metres(c.metres_needed)}</strong> },
        { label: "On rolls here", align: "right", render: (c) => (c.metres_available === null ? "—" : metres(c.metres_available)) },
        { label: "Short", align: "right", render: (c) => (c.metres_short > 0 ? <span className="font-semibold text-warning">{metres(c.metres_short)}</span> : "—") },
        { label: "Rolls", align: "right", render: (c) => c.rolls_used },
      ]} />
      {plan.fits && (
        <div className="space-y-2 rounded-md bg-warning/10 px-3 py-2 text-sm text-foreground">
          <p className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4" /> Not every set can be cut here. Choose what fits all the fabrics:</p>
          {[plan.fits, plan.fits.other].map((mix, i) => mix && (
            <div key={i} className="flex flex-wrap items-center gap-1.5">
              <strong>{i === 0 ? "A share of every size" : "Most sets"}: {mix.sets}</strong>
              {mix.lines.map((l) => <span key={l.variant_id} className="rounded border bg-card px-2 py-0.5 tabular-nums"><strong>{l.size}</strong> {l.qty} of {l.wanted}</span>)}
              <span className="text-xs">{(mix.components ?? []).map((c) => `${c.component}: ${metres(c.wastage ?? 0)} wasted`).join(" · ")}</span>
              <Button size="sm" variant="outline" onClick={() => onFits(mix.lines)}>Use this mix</Button>
            </div>
          ))}
        </div>
      )}
      {plan.short === null && <p className="text-xs text-muted-foreground">Choose where the cut is done to plan it from the rolls there.</p>}
      <div className="flex justify-end"><Button onClick={() => onUse(plan)} disabled={!plan.components.some((c) => c.plan.length)}>Cut this plan</Button></div>
    </div>
  );
}

/** Pieces cut: sizes across, one row per piece length (1-set, 2-set, 3-set). */
function PackGrid({ sizes, pieces, onChange }: { sizes: StandardSize[]; pieces: Pieces; onChange: (p: Pieces) => void }) {
  const cells = sizes.map((s) => ({ key: String(s.variant_id), label: s.size ?? "Free size" }));
  return (
    <div className="space-y-2">
      {([1, 2, 3] as const).map((p) => (
        <div key={p} className="grid grid-cols-[5.5rem_1fr] items-center gap-2">
          <span className="text-xs font-semibold text-muted-foreground">{p}-set pieces</span>
          <SizeQtyGrid sizes={cells} values={pieces[p]} onChange={(v) => onChange({ ...pieces, [p]: v })} uom="pc" />
        </div>
      ))}
    </div>
  );
}

function JobCardSelect({ value, onChange, school }: { value: string; onChange: (v: string) => void; school: number | null }) {
  const [rows, setRows] = useState<{ id: number; wo_no: string; style_name: string; unit_name: string; status: string; issue_kind?: string }[]>([]);
  useEffect(() => {
    api.get<typeof rows>("/work-orders", { per_page: 100, school_id: school ?? undefined }).then((r) => setRows((r.data ?? []).filter((w) => (!w.issue_kind || w.issue_kind === "cut_pieces") && !["completed", "closed", "cancelled"].includes(w.status)))).catch(() => setRows([]));
  }, [school]);
  return <NativeSelect value={value} onChange={onChange} placeholder="Choose work card" options={rows.map((w) => ({ value: w.id, label: `${w.wo_no} · ${w.style_name} · ${w.unit_name}` }))} />;
}

function Figure({ label, value, tone }: { label: string; value: ReactNode; tone?: "warn" | "good" }) {
  return (
    <div className="rounded-md border bg-card px-3 py-2">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("mt-0.5 text-lg font-semibold tabular-nums", tone === "warn" && "text-warning", tone === "good" && "text-success")}>{value}</p>
    </div>
  );
}

function Hint({ icon: Icon, text, tone }: { icon: typeof Scissors; text: ReactNode; tone?: "warn" }) {
  return (
    <div className={cn("flex items-center gap-3 rounded-lg border border-dashed px-4 py-10 text-sm", tone === "warn" ? "border-warning/50 bg-warning/10 text-foreground" : "text-muted-foreground")}>
      <Icon className="h-5 w-5 shrink-0" /><span>{text}</span>
    </div>
  );
}
