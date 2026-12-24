import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Copy, Eye, GraduationCap, Plus, Ruler, Shirt, SlidersHorizontal, Trash2 } from "lucide-react";
import { ProductionPanel } from "./ProductionPanel";
import { CardTable } from "@/components/erp/CardTable";
import { FormDialog } from "@/components/erp/FormDialog";
import { PageSurfaceContext } from "@/components/erp/formSurface";
import { Checks } from "@/components/erp/RecordDrawer";
import { ItemPicker, SchoolSelect, VariantPicker } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field } from "@/components/raymond/Field";
import { ChoiceChips, CodeInput, DateInput, FieldGroup, NumberStepper, PercentInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";

interface PatternSlab { min_qty: number; metres_per_pc: number }
interface PatternRow { id: number; code: string; name: string; item_id: number; item_name: string; item_sku: string; school_name: string | null; fabric_label: string | null; size_count: number; groups_text: string | null; consumption_rows: number; priority: number; sets_per_student: number; is_active: boolean }
type Gender = "boys" | "girls" | "both";
interface PatternSize { variant_id: number; size: string | null; in_pattern: boolean; size_group: string | null; metres_per_pc: number | null; per_pc: number | null; from: string | null; wastage_included: boolean | null; slabs?: PatternSlab[] }
interface PatternGroup { id: number; label: string; classes: string[]; classes_text: string; gender: Gender; variant_ids: number[] }
export interface PatternDetail {
  id: number; code: string; name: string; school_id: number | null; school_name: string | null; item_id: number; item_name: string; item_wearer?: string | null; fabric_variant_id: number | null; fabric_label: string | null;
  sets_per_student: number; priority: number; notes: string | null; copied_from_pattern_id?: number | null; copied_from_code?: string | null; copied_from_name?: string | null;
  is_active: boolean; version: number; sizes: PatternSize[]; groups: PatternGroup[];
  consumption: { id: number; size: string | null; size_group: string | null; metres_per_pc: number; slabs?: PatternSlab[] }[]; wastage_pct: number; wastage_included: boolean;
  fabric_mismatch?: { pattern_fabric_id: number; pattern_fabric_label: string; standard_fabric_id: number; standard_fabric_label: string; message: string } | null;
  used_by_plans: { id: number; plan_no: string; status: string }[];
}

function genderChoicesForWearer(wearer: string | null | undefined): { options: { value: Gender; label: string }[]; defaultGender: Gender; forced: Gender | null } {
  if (wearer === "boys" || wearer === "men") {
    return { options: [{ value: "boys", label: "Boys" }], defaultGender: "boys", forced: "boys" };
  }
  if (wearer === "girls" || wearer === "women") {
    return { options: [{ value: "girls", label: "Girls" }], defaultGender: "girls", forced: "girls" };
  }
  return {
    options: [{ value: "boys", label: "Boys" }, { value: "girls", label: "Girls" }, { value: "both", label: "Both" }],
    defaultGender: "both",
    forced: null,
  };
}

/**
 * Patterns (docs/SCHOOL-PRODUCTION-PLAN.md §3, §6): a school's pattern of a garment — which classes wear it, boys /
 * girls / both, the sizes those classes take, the size groups its consumption is set for, and the fabric.
 */
export default function Patterns({ embedded = false }: { embedded?: boolean }) {
  const { can } = useAuth();
  const manage = can(["production.manage", "cutting.manage"]);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const list = useServerList<PatternRow, CountsSummary>(listFetcher("/patterns"), { defaultSort: "name", filterKeys: ["status", "school_id"], defaultFilters: { status: "active" }, tabKeys: ["status"] });
  const counts = list.summary?.counts ?? {};

  useEffect(() => {
    const id = Number(params.get("open"));
    if (id > 0) navigate(`/production/patterns/${id}/edit`, { replace: true });
  }, [params, navigate]);

  const columns: Column<PatternRow>[] = [
    { key: "name", label: "Pattern", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.name}</strong><small>{r.code}</small></p></div> },
    { key: "garment", label: "Garment", sortKey: "garment", render: (r) => <>{r.item_name}<Under>{r.item_sku}</Under></> },
    { key: "school", label: "School", sortKey: "school", render: (r) => <>{r.school_name ?? "Any school"}{r.groups_text ? <Under>{r.groups_text}</Under> : <small className="block text-xs text-warning">No classes set</small>}</> },
    { key: "fabric", label: "Fabric", render: (r) => <>{r.fabric_label ?? "—"}{r.consumption_rows ? <Under>metres set for {r.consumption_rows} size{r.consumption_rows === 1 ? "" : "s"}</Under> : <small className="block text-xs text-warning">Metres not set</small>}</> },
    { key: "sizes", label: "Sizes", align: "right", render: (r) => r.size_count },
    { key: "priority", minor: true, label: "Release order", sortKey: "priority", align: "right", render: (r) => r.priority },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.is_active ? "active" : "inactive"} /> },
  ];

  return (
    <ProductionPanel embedded={embedded} code="PR-08" title="Patterns" description="Each school's patterns: which classes wear them (boys, girls or both), the sizes those classes take and the fabric they need. School job cards are worked out from these."
      actions={manage && <Button onClick={() => navigate("/production/patterns/new")}><Plus className="h-4 w-4" /> New pattern</Button>}>
      <div>
        <ListTabs ariaLabel="Pattern status" value={list.filters.status || "active"} onValueChange={(v) => list.setFilters({ status: v })}
          tabs={[{ value: "active", label: "Active", count: counts.active }, { value: "inactive", label: "Inactive", count: counts.inactive }, { value: "all", label: "All" }]} />
        <ListShell list={list} columns={columns} searchPlaceholder="Pattern, garment or school…" itemLabel="patterns" empty="No patterns here" rowHref={(r) => `/production/patterns/${r.id}/edit`} rowLabel={(r) => r.name}
          mainFilter={<SchoolSelect aria-label="School" create={false} value={list.filters.school_id ? Number(list.filters.school_id) : null} onChange={(v) => list.setFilters({ school_id: v ? String(v) : "" })} placeholder="All schools" />}
          rowActions={(r) => <>
            <DropdownMenuItem onSelect={() => navigate(`/production/patterns/${r.id}/edit`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
            {manage && <DropdownMenuItem onSelect={() => navigate(`/production/bom/standard?item=${r.item_id}&pattern=${r.id}`, { state: { name: r.item_name } })}><Ruler className="h-4 w-4" /> Set metres by size</DropdownMenuItem>}
          </>} />
      </div>
      <Checks items={[
        "The same class and gender cannot be in two groups of a pattern: its students would count twice.",
        "Metres are set per size group or per size; a size's own figure wins over its group's.",
      ]} />
    </ProductionPanel>
  );
}

/** The second fact of a cell, in small grey text under the first. */
const Under = ({ children }: { children?: ReactNode }) => (children ? <small className="block text-xs font-normal text-muted-foreground">{children}</small> : null);

const NO_PARAMS = new URLSearchParams();
interface SizeState { variant_id: number; size: string; on: boolean; group: string; metres: string }
interface GroupState { id?: number; label: string; classes: string; gender: Gender; variant_ids: string[] }

/** `start`: made from a pattern dropdown, with the garment and school the form around it already chose. */
export function PatternForm({ id, readOnly = false, start, onClose, onDone, onDirtyChange, onLoaded }: { id: number | null; readOnly?: boolean; start?: { name?: string; itemId?: number | null; schoolId?: number | null }; onClose: () => void; onDone: (id?: number) => void; onDirtyChange?: (dirty: boolean) => void; onLoaded?: (p: PatternDetail) => void }) {
  const navigate = useNavigate();
  const [address] = useSearchParams();
  // The address belongs to the page behind a pop-up, not to this form.
  const searchParams = start ? NO_PARAMS : address;
  const prefillSchool = !id && Number(searchParams.get("school_id")) > 0 ? Number(searchParams.get("school_id")) : null;
  const prefillItemId = !id && Number(searchParams.get("item_id")) > 0 ? Number(searchParams.get("item_id")) : null;
  const prefillClasses = !id ? (searchParams.get("classes") ?? "").trim() : "";
  const prefillGenderParam = !id ? (searchParams.get("gender") ?? "").trim() : "";
  const prefillSets = !id && searchParams.get("sets") ? (searchParams.get("sets") ?? "").trim() : "";
  const [loaded, setLoaded] = useState<PatternDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [item, setItem] = useState<{ id: number; name: string } | null>(start?.itemId ? { id: start.itemId, name: "" } : null);
  const [itemWearer, setItemWearer] = useState<string | null>(null);
  const [school, setSchool] = useState<number | null>(start?.schoolId ?? prefillSchool);
  const [code, setCode] = useState("");
  const [name, setName] = useState(start?.name ?? "");
  const [fabric, setFabric] = useState<{ id: number; label: string } | null>(null);
  const [sets, setSets] = useState(prefillSets || "1");
  const [priority, setPriority] = useState("100");
  const [notes, setNotes] = useState("");
  const [active, setActive] = useState(true);
  const [sizes, setSizes] = useState<SizeState[]>([]);
  const [groupMetres, setGroupMetres] = useState<Record<string, string>>({});
  const [wastage, setWastage] = useState("0");
  const [included, setIncluded] = useState(false);
  const [from, setFrom] = useState(todayIso());
  const [groups, setGroups] = useState<GroupState[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);
  const [prefillApplied, setPrefillApplied] = useState(false);

  const wearerPolicy = useMemo(() => genderChoicesForWearer(itemWearer), [itemWearer]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // An existing pattern: everything from the server.
  useEffect(() => {
    if (!id) return;
    api.get<PatternDetail>(`/patterns/${id}`).then((r) => {
      const p = r.data;
      setLoaded(p);
      onLoaded?.(p);
      setItem({ id: p.item_id, name: p.item_name });
      setItemWearer(p.item_wearer ?? null);
      setSchool(p.school_id);
      setCode(p.code);
      setName(p.name);
      setFabric(p.fabric_variant_id ? { id: p.fabric_variant_id, label: p.fabric_label ?? "" } : null);
      setSets(String(p.sets_per_student));
      setPriority(String(p.priority));
      setNotes(p.notes ?? "");
      setActive(p.is_active);
      setSizes(p.sizes.map((s) => ({ variant_id: s.variant_id, size: s.size ?? "Free size", on: s.in_pattern, group: s.size_group ?? "", metres: s.from === "size" && s.metres_per_pc !== null ? String(s.metres_per_pc) : "" })));
      const gm: Record<string, string> = {};
      for (const c of p.consumption) if (c.size_group) gm[c.size_group] = String(c.metres_per_pc);
      setGroupMetres(gm);
      setWastage(String(p.wastage_pct));
      setIncluded(p.wastage_included);
      setGroups(p.groups.map((g) => ({ id: g.id, label: g.label, classes: g.classes_text, gender: g.gender, variant_ids: g.variant_ids.map(String) })));
      setDirty(false);
    }).catch((e) => setLoadError(errorMessage(e)));
  }, [id, onLoaded]);

  // Prefill from uniform coverage "Add pattern" link (?school_id=&item_id=&classes=&gender=&sets=).
  useEffect(() => {
    if (id || !prefillItemId || prefillApplied) return;
    setPrefillApplied(true);
    api.get<{ item?: { id: number; name: string; wearer?: string | null }; variants: { id: number; size: string | null; is_active?: boolean }[] }>(`/items/${prefillItemId}`).then((r) => {
      const it = r.data.item;
      if (it) setItem({ id: it.id, name: it.name });
      const wearer = it?.wearer ?? null;
      setItemWearer(wearer);
      const policy = genderChoicesForWearer(wearer);
      const vs = (r.data.variants ?? []).filter((v) => v.is_active !== false);
      const allIds = vs.map((v) => String(v.id));
      setSizes(vs.map((v) => ({ variant_id: v.id, size: v.size ?? "Free size", on: true, group: "", metres: "" })));
      if (prefillGenderParam === "both" && policy.forced === null) {
        setGroups([
          { label: "", classes: prefillClasses, gender: "boys", variant_ids: allIds },
          { label: "", classes: prefillClasses, gender: "girls", variant_ids: allIds },
        ]);
      } else {
        const gVal: Gender =
          policy.forced ??
          (prefillGenderParam === "boys" || prefillGenderParam === "girls" || prefillGenderParam === "both" ? prefillGenderParam : policy.defaultGender);
        setGroups([{ label: "", classes: prefillClasses, gender: gVal, variant_ids: allIds }]);
      }
    }).catch((e) => setLoadError(errorMessage(e)));
  }, [id, prefillItemId, prefillApplied, prefillClasses, prefillGenderParam]);

  // A new pattern: the garment's sizes and wearer once it is chosen.
  useEffect(() => {
    if (id || !item) return;
    if (prefillItemId && item.id === prefillItemId && prefillApplied && sizes.length > 0) return;
    api.get<{ item?: { wearer?: string | null }; variants: { id: number; size: string | null; is_active?: boolean }[] }>(`/items/${item.id}`).then((r) => {
      const wearer = r.data.item?.wearer ?? null;
      setItemWearer(wearer);
      const policy = genderChoicesForWearer(wearer);
      const vs = (r.data.variants ?? []).filter((v) => v.is_active !== false);
      setSizes(vs.map((v) => ({ variant_id: v.id, size: v.size ?? "Free size", on: true, group: "", metres: "" })));
      setGroups((prev) => {
        if (!prev.length) {
          return [{ label: "", classes: "", gender: policy.defaultGender, variant_ids: vs.map((v) => String(v.id)) }];
        }
        return prev.map((g) => ({
          ...g,
          gender: policy.forced ?? g.gender,
          variant_ids: vs.map((v) => String(v.id)),
        }));
      });
    }).catch((e) => setLoadError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, item?.id]);

  const used = sizes.filter((s) => s.on);
  const groupNames = useMemo(() => [...new Set(used.map((s) => s.group.trim()).filter(Boolean))], [used]);
  const pct = Number(wastage || 0);
  const perPc = (m: string) => (m ? qty(Math.round(Number(m) * (included ? 1 : 1 + pct / 100) * 10000) / 10000, "m") : "—");
  const setSize = (i: number, patch: Partial<SizeState>) => { setDirty(true); setSizes(sizes.map((s, j) => (j === i ? { ...s, ...patch } : s))); };
  const setGroup = (i: number, patch: Partial<GroupState>) => { setDirty(true); setGroups(groups.map((g, j) => (j === i ? { ...g, ...patch } : g))); };
  const preservedSlabs = useMemo(() => {
    const out: { label: string; slabs: PatternSlab[] }[] = [];
    for (const c of loaded?.consumption ?? []) {
      if (c.slabs?.length) out.push({ label: c.size_group ? `Group ${c.size_group}` : c.size ? `Size ${c.size}` : "All sizes", slabs: c.slabs });
    }
    return out;
  }, [loaded]);

  return (
    <>
    <FormDialog open onOpenChange={(o) => !o && onClose()} size="2xl" disabled={readOnly || !item}
      title={id ? `${loaded?.name ?? "Pattern"}${loaded ? ` · ${loaded.code}` : ""}` : "New pattern"} submitLabel="Save pattern" onFieldErrors={setErrors}
      description={loaded?.used_by_plans.length ? "Changes count when a school job card is worked out again or revised." : "Sizes left out are not made in this pattern."}
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
          code, name, school_id: school, item_id: item?.id, fabric_variant_id: fabric?.id ?? null, sets_per_student: sets || 1, priority: priority || 100, notes: notes.trim() || null, is_active: active,
          version: loaded?.version,
          sizes: used.map((s) => ({ variant_id: s.variant_id, size_group: s.group.trim() || null })),
          groups: groups.map((g) => ({ id: g.id, label: g.label.trim() || null, classes: g.classes, gender: g.gender, variant_ids: g.variant_ids.map(Number).filter((v) => used.some((s) => s.variant_id === v)) })),
          consumption: fabric ? {
            effective_from: from, wastage_pct: wastage || 0, wastage_included: included,
            rows: [
              ...groupNames.map((g) => ({ size_group: g, metres_per_pc: groupMetres[g] || null })),
              ...used.filter((s) => !s.group.trim()).map((s) => ({ variant_id: s.variant_id, metres_per_pc: s.metres || null })),
            ].filter((r) => r.metres_per_pc),
          } : undefined,
        };
        const r = id ? await api.put<{ id?: number }>(`/patterns/${id}`, body) : await api.post<{ id?: number }>("/patterns", body, { idempotencyKey });
        setDirty(false);
        onDone((r.data as { id?: number } | null)?.id ?? id ?? undefined);
        return r;
      }}>
      <FieldGroup title="Garment and fabric" icon={Shirt} action={loaded && !readOnly ? <Button type="button" size="sm" variant="outline" onClick={() => setDupOpen(true)}><Copy className="h-4 w-4" /> Duplicate pattern</Button> : undefined}>
      {loadError && <p className="text-sm text-destructive sm:col-span-2">{loadError}</p>}
      {loaded?.fabric_mismatch && (
        <div role="alert" className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm sm:col-span-2">
          {loaded.fabric_mismatch.message} Save the metres below to update the cutting standard, or change the fabric above to match.
        </div>
      )}
      {loaded && (Boolean(loaded.copied_from_pattern_id) || loaded.used_by_plans.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs sm:col-span-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {loaded.copied_from_pattern_id && (
              <span>
                Copied from{" "}
                <Link className="font-medium text-primary hover:underline" to={`/production/patterns/${loaded.copied_from_pattern_id}/edit`}>
                  {loaded.copied_from_code} · {loaded.copied_from_name}
                </Link>
              </span>
            )}
            {loaded.used_by_plans.length > 0 && (
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground">Used by:</span>
                {loaded.used_by_plans.map((p) => (
                  <Link key={p.id} className="rounded border bg-background px-1.5 py-0.5 font-medium text-primary hover:underline" to={`/production/plans/${p.id}`}>
                    {p.plan_no}
                  </Link>
                ))}
              </span>
            )}
          </div>
        </div>
      )}
        <Field label="Garment" required error={errors.item_id}><ItemPicker value={item?.id ?? null} selectedLabel={item?.name} disabled={!!id} onChange={(i) => { setDirty(true); setItem(i ? { id: i.id, name: i.name } : null); }} types={["garment", "cut_kit"]} /></Field>
        <Field label="School" error={errors.school_id}><SchoolSelect value={school} onChange={(v) => { setDirty(true); setSchool(v); }} placeholder="Any school" /></Field>
        <Field label="Pattern name" required error={errors.name}><Input value={name} onChange={(e) => { setDirty(true); setName(e.target.value); }} placeholder="GP junior shirt" /></Field>
        <Field label="Pattern code" required error={errors.code}><CodeInput value={code} onChange={(v) => { setDirty(true); setCode(v); }} extra="-_" placeholder="GP-SH-JR" /></Field>
        <Field label="Fabric" error={errors.fabric_variant_id}><VariantPicker value={fabric?.id ?? null} selectedLabel={fabric?.label} onChange={(v) => { setDirty(true); setFabric(v ? { id: v.id, label: v.label } : null); }} types={["fabric"]} /></Field>
        <Field label="Sets per student"><NumberStepper allowDecimal step={0.5} uom="sets" min={0} value={sets} onChange={(v) => { setDirty(true); setSets(v); }} /></Field>
      </FieldGroup>

      {sizes.length > 0 && (
        <FieldGroup title="Who wears it" icon={GraduationCap} cols={1}
          action={<Button type="button" size="sm" variant="outline" onClick={() => { setDirty(true); setGroups([...groups, { label: "", classes: "", gender: wearerPolicy.defaultGender, variant_ids: [] }]); }}><Plus className="h-4 w-4" /> Add class group</Button>}>
          {!groups.length && <p className="text-sm text-muted-foreground">No classes yet. Add a class group, or the school job card cannot count its students.</p>}
          {errors.groups && <p className="text-xs text-destructive">{errors.groups}</p>}
          {groups.map((g, i) => {
            const mismatched = wearerPolicy.forced !== null && g.gender !== wearerPolicy.forced;
            return (
            <div key={g.id ?? `n${i}`} className="space-y-2 rounded-lg border p-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_14rem_auto]">
                <Field label="Classes" required hint="LKG-UKG, 1-3, Class V…" error={errors[`groups.${i}.classes`]}><Input value={g.classes} onChange={(e) => setGroup(i, { classes: e.target.value })} placeholder="1-3" /></Field>
                <Field label="Group name" hint="Empty: from the classes"><Input value={g.label} onChange={(e) => setGroup(i, { label: e.target.value })} placeholder="Classes 1–3" /></Field>
                <Field
                  label="Worn by"
                  error={errors[`groups.${i}.gender`]}
                  hint={mismatched ? `Was "${g.gender}" — this is a ${wearerPolicy.forced}' garment; choose ${wearerPolicy.forced === "boys" ? "Boys" : "Girls"}.` : undefined}
                >
                  <SegmentedControl size="sm" ariaLabel="Worn by" value={g.gender} onChange={(v) => setGroup(i, { gender: v })} options={wearerPolicy.options} />
                </Field>
                <div className="flex items-end"><Button type="button" size="icon" variant="outline" aria-label="Remove the group" onClick={() => { setDirty(true); setGroups(groups.filter((_, j) => j !== i)); }}><Trash2 className="h-4 w-4" /></Button></div>
              </div>
              <Field label="Sizes these classes take" error={errors[`groups.${i}.variant_ids`]}>
                <ChoiceChips multiple value={g.variant_ids} onChange={(v) => setGroup(i, { variant_ids: v as string[] })} options={used.map((s) => ({ value: String(s.variant_id), label: s.size }))} />
              </Field>
            </div>
            );
          })}
        </FieldGroup>
      )}
      {sizes.length > 0 && (
        <FieldGroup title="Sizes and metres per piece" icon={Ruler} cols={1} hint="Untick a size this pattern is not made in.">
          <CardTable>
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground"><tr><th className="px-3 py-2 text-left">Made</th><th className="px-3 py-2 text-left">Size</th><th className="w-36 px-3 py-2 text-left">Size group</th><th className="w-40 min-w-[10rem] px-3 py-2 text-right">Metres per piece</th><th className="px-3 py-2 text-right">With waste</th></tr></thead>
              <tbody>
                {sizes.map((s, i) => (
                  <tr key={s.variant_id} className="border-t">
                    <td className="px-3 py-1.5"><Checkbox aria-label={`Made in size ${s.size}`} checked={s.on} onCheckedChange={(v) => setSize(i, { on: Boolean(v) })} /></td>
                    <td className="px-3 py-1.5 font-medium">{s.size}</td>
                    <td className="w-36 px-3 py-1.5"><Input className="h-8 max-w-[8rem]" disabled={!s.on} value={s.group} onChange={(e) => setSize(i, { group: e.target.value })} placeholder="e.g. 11–13" aria-label={`Size group of ${s.size}`} /></td>
                    <td className="w-40 min-w-[10rem] px-3 py-1.5 text-right">{s.group.trim()
                      ? <span className="text-xs text-muted-foreground">{groupMetres[s.group.trim()] ? `${groupMetres[s.group.trim()]} m (group)` : "set for the group below"}</span>
                      : <NumberStepper className="ml-auto" uom="m" step={0.05} min={0} disabled={!s.on} value={s.metres} onChange={(v) => setSize(i, { metres: v })} aria-label={`Metres per piece, size ${s.size}`} />}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{s.on ? perPc(s.group.trim() ? groupMetres[s.group.trim()] ?? "" : s.metres) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardTable>
          {groupNames.length > 0 && (
            <div className="flex flex-wrap items-end gap-3">
              {groupNames.map((g) => (
                <Field key={g} label={`Group ${g}: metres per piece`}><NumberStepper uom="m" step={0.05} min={0} value={groupMetres[g] ?? ""} onChange={(v) => { setDirty(true); setGroupMetres({ ...groupMetres, [g]: v }); }} /></Field>
              ))}
            </div>
          )}
          {preservedSlabs.length > 0 && loaded && (
            <div className="rounded-lg border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="text-foreground">Less cloth in big batches is kept:</strong>{" "}
                  {preservedSlabs.map((ps) => `${ps.label} (${ps.slabs.map((sl) => `from ${sl.min_qty}: ${sl.metres_per_pc} m`).join(", ")})`).join(" · ")}
                </span>
                <Link className="font-medium text-primary hover:underline" to={`/production/bom/standard?item=${loaded.item_id}${loaded.school_id ? `&school=${loaded.school_id}` : ""}&pattern=${loaded.id}`}>
                  Change it in Cutting Standards →
                </Link>
              </div>
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Waste %"><PercentInput value={wastage} onChange={(v) => { setDirty(true); setWastage(v); }} /></Field>
            <div className="flex items-end"><SwitchRow label="The metres already include the waste" checked={included} onChange={(v) => { setDirty(true); setIncluded(v); }} /></div>
            <Field label="Use from"><DateInput value={from} onChange={(v) => { setDirty(true); setFrom(v); }} presets={["today", "monthStart"]} /></Field>
          </div>
          {!fabric && <p className="text-xs text-warning">Choose the fabric to save the metres.</p>}
        </FieldGroup>
      )}
      <FieldGroup title="More details" icon={SlidersHorizontal} collapsible forceOpen={Boolean(errors.notes || errors.priority)} summary={[`Release order ${priority || 100}`, id && !active ? "inactive" : null, notes].filter(Boolean).join(" · ")}>
        <Field label="Release order" hint="Lower goes first" error={errors.priority}><NumberStepper min={1} value={priority} onChange={(v) => { setDirty(true); setPriority(v); }} /></Field>
        {id && <div className="flex items-end"><div className="w-full"><SwitchRow label="Active" hint="An inactive pattern is not added to new job cards" checked={active} onChange={(v) => { setDirty(true); setActive(v); }} /></div></div>}
        <Field label="Notes" error={errors.notes} className="sm:col-span-2"><Textarea rows={2} value={notes} onChange={(e) => { setDirty(true); setNotes(e.target.value); }} placeholder="Stitching or styling notes" /></Field>
      </FieldGroup>
    </FormDialog>
    {dupOpen && loaded && (
      <PageSurfaceContext.Provider value={null}>
        <DuplicatePatternDialog
          source={loaded}
          onClose={() => setDupOpen(false)}
          onDuplicated={(newId) => {
            setDupOpen(false);
            navigate(`/production/patterns/${newId}/edit`);
          }}
        />
      </PageSurfaceContext.Provider>
    )}
    </>
  );
}

function DuplicatePatternDialog({ source, onClose, onDuplicated }: { source: PatternDetail; onClose: () => void; onDuplicated: (newId: number) => void }) {
  const [code, setCode] = useState(`${source.code}-COPY`.slice(0, 30));
  const [name, setName] = useState(`${source.name} (Copy)`.slice(0, 80));
  const [school, setSchool] = useState<number | null>(source.school_id);
  const [notes, setNotes] = useState(source.notes ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Duplicate ${source.code}`}
      description="Creates an independent copy with its sizes, class groups and cutting standards, keeping the original unchanged."
      submitLabel="Create duplicate"
      size="md"
      onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const res = await api.post<PatternDetail>(`/patterns/${source.id}/duplicate`, {
          code: code.trim() || null,
          name: name.trim() || null,
          school_id: school,
          notes: notes.trim() || null,
        }, { idempotencyKey });
        onDuplicated(res.data.id);
        return res;
      }}
    >
      <FieldGroup cols={2}>
        <Field label="New pattern code" error={errors.code}><CodeInput value={code} onChange={setCode} extra="-_" placeholder="Leave empty to auto-number" /></Field>
        <Field label="New pattern name" error={errors.name}><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="School" className="sm:col-span-2"><SchoolSelect value={school} onChange={setSchool} placeholder="Any school" /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
