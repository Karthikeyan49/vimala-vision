import { useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CalendarDays, Calculator, Copy, GraduationCap, History, Pencil, Percent, Plus } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordRoute } from "@/components/erp/recordSurface";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { ItemPicker, PartyPicker, RefSelect, SchoolSelect, VariantPicker, type VariantHit } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListSortControl } from "@/components/raymond/ListSortControl";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { DateRangeInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { useFetch } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { EXPORTS } from "@/lib/exportColumns";
import { formatDate, formatDateTime, inr, todayIso } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import type { CountsSummary } from "@/types/common";
import { OffersScreen } from "./Offers";
import { SetsScreen } from "./Sets";
import Targets from "./Targets";
import { useSalesPageTitle } from "./useSalesPageTitle";

interface RuleRow {
  id: number; name: string; item_id: number; item_name: string; sku: string; uom: string; variant_id: number | null; size: string | null; channel: string;
  school_id: number | null; school_name: string | null; school_group_id: number | null; school_group_name: string | null; party_id: number | null; party_name: string | null;
  rate: number; min_qty: number; discount_cap: number | null;
  valid_from: string; valid_to: string | null; tax_included: boolean; priority: number; is_active: boolean; is_current: boolean; approved_by_name: string | null; version: number;
}

type PricingTab = "prices" | "offers" | "sets" | "targets";

/** MD-05 Pricing — price rules (`MD-05`), offers (`SL-11`) and sets & packages (`MD-06`). */
export default function PriceRules() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const location = useLocation();

  const canPrices = can(["prices.view", "prices.manage"]);
  const canOffers = can(["prices.view", "offers.manage"]);
  const canSets = can(["masters.view", "prices.view"]);
  const canTargets = can(["sales.view", "targets.manage"]);

  const raw = params.get("tab") ?? params.get("view");
  const requested: PricingTab = raw === "offers" || raw === "sets" || raw === "targets" ? raw : "prices";
  const isAllowed: Record<PricingTab, boolean> = { prices: canPrices, offers: canOffers, sets: canSets, targets: canTargets };
  const defaultTab: PricingTab = canPrices ? "prices" : canOffers ? "offers" : "sets";
  const tab: PricingTab = isAllowed[requested] ? requested : defaultTab;

  // A form that saved comes back as ?open=<id>: show the record itself (a new offer is a draft, so the Active list would not have it).
  useOpenRedirect((id) => (tab === "offers" ? `/sales/offers/${id}` : tab === "sets" ? `/sales/sets/${id}` : tab === "targets" ? "/sales/targets" : `/sales/prices?rule=${id}`));
  useSalesPageTitle(location.pathname, tab === "offers" ? "Offers" : tab === "sets" ? "Sets & Packages" : tab === "targets" ? "Sales Targets" : "Pricing");

  const pickTab = (v: string) => setParams(v === defaultTab ? new URLSearchParams() : new URLSearchParams({ tab: v }), { replace: true });
  const tabs = [
    ...(canPrices ? [{ value: "prices", label: "Price rules", group: "Pricing" }] : []),
    ...(canOffers ? [{ value: "offers", label: "Offers", group: "Pricing" }] : []),
    ...(canTargets ? [{ value: "targets", label: "Targets", group: "Pricing" }] : []),
    ...(canSets ? [{ value: "sets", label: "Sets & packages", group: "Bundles" }] : []),
  ];
  const topTabs = tabs.length > 1 ? <ListTabs ariaLabel="Pricing sections" value={tab} onValueChange={pickTab} tabs={tabs} /> : null;

  const ruleId = Number(params.get("rule"));
  if (tab === "prices" && ruleId > 0 && Number.isInteger(ruleId)) {
    const back = new URLSearchParams(params);
    back.delete("rule");
    return <PriceRuleRecord id={ruleId} backTo={back.size ? `/sales/prices?${back}` : "/sales/prices"} />;
  }
  if (tab === "offers") return <OffersScreen topTabs={topTabs} />;
  if (tab === "sets") return <SetsScreen topTabs={topTabs} />;
  if (tab === "targets") return <Targets topTabs={topTabs} />;
  return <PriceRulesScreen topTabs={topTabs} />;
}

function PriceRulesScreen({ topTabs }: { topTabs: ReactNode }) {
  const { can } = useAuth();
  const manage = can("prices.manage");
  const list = useServerList<RuleRow, CountsSummary>(listFetcher("/price-rules"), { defaultSort: "start", defaultDir: "desc", filterKeys: ["group", "status", "school_id", "school_group_id", "party_id", "item_id"], tabKeys: ["status"] });
  const groups = useFetch<{ id: number; name: string }[]>("/school-groups");
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [selected, setSelected] = useState<number[]>([]);
  const [bulk, setBulk] = useState(false);
  const [cloneListOpen, setCloneListOpen] = useState(false);
  const [cloneRule, setCloneRule] = useState<RuleRow | null>(null);
  const [historyRule, setHistoryRule] = useState<RuleRow | null>(null);
  const [preview, setPreview] = useState(false);
  const counts = list.summary?.counts ?? {};

  const columns: Column<RuleRow>[] = [
    ...(manage ? [{ key: "sel", label: "", render: (r: RuleRow) => <span onClick={(e) => e.stopPropagation()}><Checkbox checked={selected.includes(r.id)} onCheckedChange={(v) => setSelected(v ? [...selected, r.id] : selected.filter((x) => x !== r.id))} aria-label={`Select ${r.name}`} /></span> }] : []),
    { key: "name", label: "Price rule", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.name}</strong><small>priority {r.priority}{r.min_qty > 0 ? ` · min ${r.min_qty}` : ""}</small></p></div> },
    { key: "item", label: "Item / school", sortKey: "item", render: (r) => <span>{r.item_name}{r.size ? ` · ${r.size}` : ""}<span className="block text-xs text-muted-foreground">{[r.school_name ?? (r.school_group_name ? `${r.school_group_name} (group)` : null), r.party_name].filter(Boolean).join(" · ") || "Everyone"}</span></span> },
    { key: "channel", label: "Channel", sortKey: "channel", render: (r) => <StatusBadge value={r.channel} label={CHANNEL_NAME[r.channel]} /> },
    { key: "rate", label: "Rate", sortKey: "rate", align: "right", render: (r) => <span className="font-semibold">{inr(r.rate)}<span className="block text-xs font-normal text-muted-foreground">{r.tax_included ? "incl. GST" : "+ GST"}</span></span> },
    { key: "start", label: "Dates", sortKey: "start", render: (r) => <>{formatDate(r.valid_from)}<small className="block text-muted-foreground">{r.valid_to ? `Until ${formatDate(r.valid_to)}` : "No end date"}</small></> },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.is_current ? "active" : r.is_active ? "pending" : "inactive"} label={r.is_current ? "Current" : r.is_active ? (r.valid_from > todayIso() ? "Upcoming" : "Expired") : "Inactive"} /> },
  ];

  return (
    <Screen code="MD-05" title="Pricing" description="Prices for shops, school stalls, wholesale and online, with offers and sets."
      actions={<>
        <ListExport spec={EXPORTS.prices} list={list}>
          <DropdownMenuItem onSelect={() => setPreview(true)}><Calculator className="h-4 w-4" /> Test pricing</DropdownMenuItem>
        </ListExport>
        {manage && selected.length > 0 && <Button variant="outline" onClick={() => setCloneListOpen(true)}><Copy className="h-4 w-4" /> Copy selected ({selected.length})</Button>}
        {manage && selected.length > 0 && <Button variant="outline" onClick={() => setBulk(true)}><Percent className="h-4 w-4" /> Bulk update ({selected.length})</Button>}
        {manage && <Button onClick={() => navigate("/sales/prices/new")}><Plus className="h-4 w-4" /> New price</Button>}
      </>}>
      {topTabs}
      <div>
        <ListTabs ariaLabel="Price rule status" value={list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)}
          tabs={[{ value: "", label: "All rules", count: counts.all }, { value: "current", label: "Current" }, { value: "expired", label: "Expired / inactive" }]} />
        <ListShell list={list} columns={columns} searchPlaceholder="Search rule, item, school or customer…" itemLabel="rules"
          mainFilter={<SchoolSelect aria-label="School" create={false} value={list.filters.school_id ? Number(list.filters.school_id) : null} onChange={(v) => list.setFilter("school_id", v ? String(v) : "")} placeholder="All schools" />}
          moreFilters={
            <>
              <NativeSelect aria-label="Channel" value={list.filters.group} onChange={(v) => list.setFilter("group", v)} placeholder="All channels"
                options={[["retail", "Retail / stall"], ["b2b", "Wholesale"], ["online", "Online"]].map(([value, label]) => ({ value, label: counts[value] === undefined ? label : `${label} (${counts[value]})` }))} />
              <div className="w-fit min-w-[11rem] max-w-full"><NativeSelect aria-label="School group" value={list.filters.school_group_id ?? ""} onChange={(v) => list.setFilter("school_group_id", v)} placeholder="All school groups" options={(groups.data ?? []).map((g) => ({ value: String(g.id), label: g.name }))} /></div>
              <div className="w-52 max-w-full"><PartyPicker create={false} role="customers" value={list.filters.party_id ? Number(list.filters.party_id) : null} onChange={(p) => list.setFilter("party_id", p ? String(p.id) : "")} placeholder="Filter customer…" /></div>
              <div className="w-52 max-w-full"><ItemPicker value={Number(list.filters.item_id) || null} onChange={(item) => list.setFilter("item_id", item ? String(item.id) : "")} placeholder="Filter item…" /></div>
              <ListSortControl columns={[...columns, { label: "End date", sortKey: "end" }]} sort={list.sort} dir={list.dir} onSort={list.setSort} />
            </>
          }
          rowHref={(r) => { const next = new URLSearchParams(params); next.set("rule", String(r.id)); return `/sales/prices?${next}`; }}
          rowLabel={(r) => r.name}
          rowActions={(r) => (
            <>
              {manage && <DropdownMenuItem onSelect={() => navigate(`/sales/prices/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
              {manage && <DropdownMenuItem onSelect={() => setCloneRule(r)}><Copy className="h-4 w-4" /> Copy this price</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => setHistoryRule(r)}><History className="h-4 w-4" /> Price history</DropdownMenuItem>
            </>
          )} />
      </div>
      <Checks items={["When two rules fit, the lowest priority number wins, then the closer rule (customer, school, school group, size, exact channel), then the latest start.", "An expired price never sells at zero: with no rule and no base rate the item has no price.", "Changing a price on a bill needs permission and a reason."]} />
      {bulk && <BulkDialog ids={selected} onClose={() => setBulk(false)} onDone={() => { setSelected([]); list.reload(); }} />}
      {cloneListOpen && <CloneListDialog ids={selected} onClose={() => setCloneListOpen(false)} onDone={() => { setSelected([]); list.reload(); }} />}
      {cloneRule && <CloneRuleDialog rule={cloneRule} onClose={() => setCloneRule(null)} onDone={(id) => { setCloneRule(null); list.reload(); if (id) navigate(`/sales/prices/${id}/edit`); }} />}
      {historyRule && <PriceHistoryDialog rule={historyRule} onClose={() => setHistoryRule(null)} />}
      {preview && <PreviewDialog onClose={() => setPreview(false)} />}
    </Screen>
  );
}

/** Channels whose code does not read as a word. */
const CHANNEL_NAME: Record<string, string | undefined> = { all: "All channels", b2b: "Wholesale" };

function PriceRuleRecord({ id, backTo }: { id: number; backTo: string }) {
  const { can } = useAuth();
  const rule = useFetch<RuleRow>(`/price-rules/${id}`);
  const r = rule.data;
  return (
    <RecordRoute backTo={backTo} backLabel="Price rules" code="MD-05">
      <RecordDrawer open onOpenChange={() => undefined} title={r?.name ?? "Price rule"} loading={rule.loading} error={rule.error}
        subtitle={r && [r.item_name, r.size].filter(Boolean).join(" · ")}
        eyebrow={r?.approved_by_name ? `Approved by ${r.approved_by_name}` : undefined}
        facts={r ? [
          { label: "For", icon: GraduationCap, value: [r.school_name ?? (r.school_group_name ? `${r.school_group_name} (group)` : null), r.party_name].filter(Boolean).join(" · ") || "Everyone" },
          { label: "Dates", icon: CalendarDays, value: `${formatDate(r.valid_from)} – ${r.valid_to ? formatDate(r.valid_to) : "no end date"}` },
        ] : undefined}
        badge={r && <StatusBadge value={r.is_current ? "active" : r.is_active ? "pending" : "inactive"} label={r.is_current ? "Current" : r.is_active ? (r.valid_from > todayIso() ? "Upcoming" : "Expired") : "Inactive"} />}
        actions={r && can("prices.manage") && <Button asChild variant="outline"><Link to={`/sales/prices/${r.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button>}
        figures={r ? [
          { label: "Price", value: inr(r.rate), sub: r.tax_included ? "GST included" : "Plus GST" },
          { label: "Minimum quantity", value: r.min_qty, sub: r.uom },
          { label: "Discount limit", value: r.discount_cap == null ? "—" : `${r.discount_cap}%` },
          { label: "Priority", value: r.priority },
        ] : undefined}>
        {r && <>
          <Facts cols={2} items={[["Item code", r.sku], ["Channel", <StatusBadge value={r.channel} label={CHANNEL_NAME[r.channel]} />], ["Size", r.size ?? "Every size"]]} />
          <DrawerSection title="Price history"><PriceHistory id={r.id} /></DrawerSection>
        </>}
      </RecordDrawer>
    </RecordRoute>
  );
}

/** A new price as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const blankRule = (): Record<string, any> => ({ name: "", item_id: null, variant_id: null, channel: "retail", school_id: null, school_group_id: null, party_id: null, rate: "", min_qty: "", discount_cap: "", valid_from: todayIso(), valid_to: "", tax_included: true, priority: 100, is_active: true });

/** A saved price (GET /price-rules/{id}) as the form edits it. */
// eslint-disable-next-line react-refresh/only-export-components
export const ruleToForm = (r: Record<string, any>): Record<string, any> => ({ ...r, school_group_id: r.school_group_id ?? null, valid_to: r.valid_to ?? "", discount_cap: r.discount_cap ?? "", note: "" });

/** MD-05 price form — on its own page (PriceRuleFormPage). */
export function RuleForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id?: number) => void }) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const [uom, setUom] = useState<string | undefined>(form.uom);
  const sizes = useFetch<{ variants: { id: number; size: string | null; variant_sku: string }[] }>(form.item_id ? `/items/${form.item_id}` : null);
  const groups = useFetch<{ id: number; name: string }[]>("/school-groups");
  const unitCost: number | null = form.unit_cost ?? null;
  const rateNum = Number(form.rate || 0);
  const marginPct = unitCost !== null && rateNum > 0 ? Math.round(((rateNum - unitCost) / rateNum) * 1000) / 10 : null;
  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? `Edit ${form.name}` : "New price"} size="lg" submitLabel="Save price"
      summary={<FormSummary rows={[
        { label: "GST", value: form.tax_included ? "Included" : "Added to price" },
        ...(marginPct === null ? [] : [{ label: "Margin", value: `${marginPct}%` }]),
        { label: "Price", value: inr(rateNum), strong: true },
      ]} />}
      onSubmit={async () => {
        const body = { ...form, variant_id: form.variant_id || null, school_id: form.school_id || null, school_group_id: form.school_group_id || null, party_id: form.party_id || null, valid_to: form.valid_to || null, min_qty: form.min_qty || 0, discount_cap: form.discount_cap === "" ? null : form.discount_cap };
        const r = form.id ? await api.put(`/price-rules/${form.id}`, body) : await api.post<{ id?: number }>("/price-rules", body);
        onDone((r.data as { id?: number } | null)?.id ?? form.id);
        return r;
      }}>
      <FieldGroup title="Price rule">
        <Field label="Price list name" required><Input autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Stall season 2026 — St Mary's" /></Field>
        <Field label="Channel" required><RefSelect list="price_channels" value={form.channel} onChange={(v) => set("channel", v)} /></Field>
        <Field label="Applies to item" required className="sm:col-span-2"><ItemPicker value={form.item_id} onChange={(i) => { setUom(i?.uom); setForm({ ...form, item_id: i?.id ?? null, variant_id: null }); }} selectedLabel={form.item_name} /></Field>
        <Field label="Price per unit" required hint={unitCost !== null ? <span className={rateNum > 0 && rateNum < unitCost ? "font-medium text-warning" : undefined}>Book cost {inr(unitCost)}{marginPct !== null ? ` · margin ${marginPct}%` : ""}{rateNum > 0 && rateNum < unitCost ? " (below cost)" : ""}</span> : undefined}>
          <MoneyInput value={form.rate ?? ""} onChange={(v) => set("rate", v)} />
        </Field>
        <Field label="Valid dates" required hint="Leave the last date empty if it has no end" className="sm:col-span-2"><DateRangeInput from={form.valid_from} to={form.valid_to} onChange={(valid_from, valid_to) => setForm({ ...form, valid_from, valid_to })} presets={[]} /></Field>
        <Field label="Priority" required hint="Lower wins"><NumberStepper min={0} value={form.priority ?? ""} onChange={(v) => set("priority", v)} /></Field>
        {form.id && <Field label="Reason for price change" className="sm:col-span-2" hint="Required when the rate changes"><Textarea rows={2} value={form.note ?? ""} onChange={(e) => set("note", e.target.value)} /></Field>}
      </FieldGroup>
      <FieldGroup title="More details" collapsible>
        <Field label="Size (optional)">
          <NativeSelect value={form.variant_id ?? ""} disabled={!form.item_id} onChange={(v) => set("variant_id", v ? Number(v) : null)} placeholder={form.item_id ? "Every size" : "Choose an item first"} options={(sizes.data?.variants ?? []).map((v) => ({ value: v.id, label: v.size || v.variant_sku }))} />
        </Field>
        <Field label="School"><SchoolSelect value={form.school_id} onChange={(v) => setForm({ ...form, school_id: v, school_group_id: v ? null : form.school_group_id })} /></Field>
        <Field label="…or school group" hint="Applies to all branches unless a branch rule overrides">
          <NativeSelect value={form.school_group_id ?? ""} onChange={(v) => setForm({ ...form, school_group_id: v ? Number(v) : null, school_id: v ? null : form.school_id })} placeholder="No school group" options={(groups.data ?? []).map((g) => ({ value: g.id, label: g.name }))} />
        </Field>
        <Field label="Customer"><PartyPicker value={form.party_id} onChange={(p) => set("party_id", p?.id ?? null)} role="customers" placeholder="Any customer" selectedLabel={form.party_name} /></Field>
        <Field label="Minimum quantity"><NumberStepper uom={uom} min={0} value={form.min_qty ?? ""} onChange={(v) => set("min_qty", v)} /></Field>
        <Field label="Discount cap (%)" hint="Most a cashier may give"><PercentInput value={form.discount_cap} onChange={(v) => set("discount_cap", v)} /></Field>
        <SwitchRow label="Tax included" checked={!!form.tax_included} onChange={(v) => set("tax_included", v)} />
        <SwitchRow label="Active" checked={!!form.is_active} onChange={(v) => set("is_active", v)} />
      </FieldGroup>
    </FormDialog>
  );
}

function BulkDialog({ ids, onClose, onDone }: { ids: number[]; onClose: () => void; onDone: () => void }) {
  const [percent, setPercent] = useState("5");
  const [minRate, setMinRate] = useState("");
  const [note, setNote] = useState("");
  const [previewRows, setPreviewRows] = useState<{ id: number; version: number; name: string; item: string; channel: string; old_rate: number; new_rate: number; delta: number; unit_cost: number | null; below_cost: boolean }[] | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const loadPreview = async () => {
    setPreviewing(true);
    setPreviewError(null);
    setPreviewRows(null);
    try {
      const r = await api.post<{ rows: NonNullable<typeof previewRows> }>("/price-rules/bulk-preview", { ids, percent: Number(percent), min_rate: minRate === "" ? null : Number(minRate) });
      setPreviewRows(r.data.rows);
    } catch (err) {
      setPreviewError(errorMessage(err));
    } finally {
      setPreviewing(false);
    }
  };
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Bulk update ${ids.length} rules`} size={previewRows ? "lg" : "sm"} submitLabel="Update rates" disabled={!previewRows || !note.trim()}
      onSubmit={async ({ idempotencyKey }) => { const r = await api.post("/price-rules/bulk", { ids, percent: Number(percent), min_rate: minRate === "" ? null : Number(minRate), note, versions: Object.fromEntries((previewRows ?? []).map((row) => [row.id, row.version])) }, { idempotencyKey }); onDone(); return r; }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Change (%)" hint="A minus lowers the price"><PercentInput allowNegative max={500} value={percent} disabled={previewing} onChange={(v) => { setPercent(v); setPreviewRows(null); }} /></Field>
        <Field label="Lowest price allowed" hint="Optional"><MoneyInput value={minRate} disabled={previewing} onChange={(v) => { setMinRate(v); setPreviewRows(null); }} /></Field>
      </div>
      <div className="flex justify-end">
        <Button type="button" size="sm" variant="outline" disabled={previewing || percent === ""} onClick={() => void loadPreview()}>{previewing ? "Loading preview…" : "Preview changes"}</Button>
      </div>
      {previewError && <p role="alert" className="text-sm text-destructive">{previewError}</p>}
      {previewRows && (
        <MiniTable rows={previewRows} columns={[
          { label: "Rule", render: (r) => <span><strong>{r.name}</strong><span className="block text-xs text-muted-foreground">{r.item}</span></span> },
          { label: "Old", align: "right", render: (r) => inr(r.old_rate) },
          { label: "New", align: "right", render: (r) => <span><strong>{inr(r.new_rate)}</strong>{r.below_cost && <span className="block text-xs text-warning">Below cost ({inr(r.unit_cost)})</span>}</span> },
          { label: "Change", align: "right", render: (r) => <span className={r.delta < 0 ? "text-destructive" : "text-success"}>{r.delta >= 0 ? "+" : ""}{inr(r.delta)}</span> },
        ]} />
      )}
      <Field label="Reason" required><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="New season price list" /></Field>
    </FormDialog>
  );
}

function CloneRuleDialog({ rule, onClose, onDone }: { rule: RuleRow; onClose: () => void; onDone: (id?: number) => void }) {
  const [name, setName] = useState(`${rule.name} (Copy)`);
  const [channel, setChannel] = useState(rule.channel);
  const [schoolId, setSchoolId] = useState<number | null>(rule.school_id);
  const [schoolGroupId, setSchoolGroupId] = useState<number | null>(rule.school_group_id);
  const [validFrom, setValidFrom] = useState(todayIso());
  const [validTo, setValidTo] = useState(rule.valid_to && rule.valid_to >= todayIso() ? rule.valid_to : "");
  const [percent, setPercent] = useState("");
  const groups = useFetch<{ id: number; name: string }[]>("/school-groups");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Copy ${rule.name}`} size="md" submitLabel="Copy price"
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<{ id?: number }>(`/price-rules/${rule.id}/clone`, {
          name: name || null, channel, school_id: schoolId, school_group_id: schoolGroupId,
          valid_from: validFrom, valid_to: validTo || null, percent: percent === "" ? null : Number(percent),
        }, { idempotencyKey });
        onDone(r.data?.id);
        return r;
      }}>
      <Field label="New rule name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Channel"><RefSelect list="price_channels" value={channel} onChange={setChannel} /></Field>
        <Field label="Rate adjustment (%)" hint="Optional"><PercentInput allowNegative value={percent} onChange={setPercent} /></Field>
        <Field label="School"><SchoolSelect create={false} value={schoolId} onChange={(v) => { setSchoolId(v); if (v) setSchoolGroupId(null); }} /></Field>
        <Field label="…or school group"><NativeSelect value={schoolGroupId ?? ""} onChange={(v) => { setSchoolGroupId(v ? Number(v) : null); if (v) setSchoolId(null); }} placeholder="None" options={(groups.data ?? []).map((g) => ({ value: g.id, label: g.name }))} /></Field>
      </div>
      <Field label="Valid dates"><DateRangeInput from={validFrom} to={validTo} onChange={(a, b) => { setValidFrom(a); setValidTo(b); }} presets={[]} /></Field>
    </FormDialog>
  );
}

function CloneListDialog({ ids, onClose, onDone }: { ids: number[]; onClose: () => void; onDone: () => void }) {
  const [suffix, setSuffix] = useState(" (2026-27)");
  const [channel, setChannel] = useState("");
  const [schoolId, setSchoolId] = useState<number | null>(null);
  const [schoolGroupId, setSchoolGroupId] = useState<number | null>(null);
  const [validFrom, setValidFrom] = useState(todayIso());
  const [validTo, setValidTo] = useState("");
  const [percent, setPercent] = useState("");
  const groups = useFetch<{ id: number; name: string }[]>("/school-groups");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Copy ${ids.length} prices to a new season or school`} size="md" submitLabel="Copy prices"
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/price-rules/clone-list`, {
          ids, name_suffix: suffix, ...(channel ? { channel } : {}),
          ...(schoolId ? { school_id: schoolId } : {}), ...(schoolGroupId ? { school_group_id: schoolGroupId } : {}),
          valid_from: validFrom, valid_to: validTo || null, percent: percent === "" ? null : Number(percent),
        }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Add to each name"><Input value={suffix} onChange={(e) => setSuffix(e.target.value)} /></Field>
        <Field label="Rate adjustment (%)" hint="Optional"><PercentInput allowNegative value={percent} onChange={setPercent} /></Field>
        <Field label="New channel" hint="Empty keeps each rule's channel"><RefSelect list="price_channels" value={channel} onChange={setChannel} placeholder="Keep existing" /></Field>
        <Field label="New school"><SchoolSelect create={false} value={schoolId} onChange={(v) => { setSchoolId(v); if (v) setSchoolGroupId(null); }} placeholder="Keep existing" /></Field>
        <Field label="…or school group"><NativeSelect value={schoolGroupId ?? ""} onChange={(v) => { setSchoolGroupId(v ? Number(v) : null); if (v) setSchoolId(null); }} placeholder="Keep existing" options={(groups.data ?? []).map((g) => ({ value: g.id, label: g.name }))} /></Field>
      </div>
      <Field label="Valid dates"><DateRangeInput from={validFrom} to={validTo} onChange={(a, b) => { setValidFrom(a); setValidTo(b); }} presets={[]} /></Field>
    </FormDialog>
  );
}

function PriceHistoryDialog({ rule, onClose }: { rule: RuleRow; onClose: () => void }) {
  return (
    <FormDialog open onOpenChange={(open) => !open && onClose()} title={`History — ${rule.name}`} size="lg" submitLabel="Done" onSubmit={async () => { onClose(); return null; }}>
      <PriceHistory id={rule.id} />
    </FormDialog>
  );
}

function PriceHistory({ id }: { id: number }) {
  const hist = useFetch<{ id: number; action: string; old_values: Record<string, unknown> | null; new_values: Record<string, unknown> | null; created_at: string; user_name: string | null }[]>(`/price-rules/${id}/history`);
  return <>
      {hist.loading && <p className="text-xs text-muted-foreground">Loading history…</p>}
      <MiniTable rows={hist.data ?? []} empty="No price changes recorded yet." columns={[
        { label: "When", render: (h) => formatDateTime(h.created_at) },
        { label: "By", render: (h) => h.user_name ?? "—" },
        { label: "Action", render: (h) => statusLabel(h.action) },
        { label: "Change", render: (h) => {
          const oldRate = h.old_values && "rate" in h.old_values ? inr(Number(h.old_values.rate)) : null;
          const newRate = h.new_values && "rate" in h.new_values ? inr(Number(h.new_values.rate)) : null;
          const note = h.new_values && "note" in h.new_values ? String(h.new_values.note ?? "") : "";
          return <span className="text-xs">{oldRate && newRate ? `${oldRate} → ${newRate}` : newRate ?? ""}{note ? <span className="block text-muted-foreground">{note}</span> : null}</span>;
        } },
      ]} />
  </>;
}

function PreviewDialog({ onClose }: { onClose: () => void }) {
  const [v, setV] = useState<VariantHit | null>(null);
  const [channel, setChannel] = useState("stall");
  const [school, setSchool] = useState<number | null>(null);
  const [party, setParty] = useState<number | null>(null);
  const [q, setQ] = useState("1");
  const [result, setResult] = useState<{ variant: string; unit_cost?: number | null; price: { rate: number; rule_name: string | null; source: string; tax_included: boolean; discount_cap: number | null } | null } | null>(null);
  const unitCost = result?.unit_cost ?? null;
  const rate = result?.price?.rate ?? null;
  const marginPct = unitCost !== null && rate && rate > 0 ? Math.round(((rate - unitCost) / rate) * 1000) / 10 : null;
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Test pricing" submitLabel="Preview price"
      description="Shows which price rule a sale gets, the same at the counter, on sales orders and on the website."
      onSubmit={async () => { const r = await api.get<typeof result>("/price-rules/preview", { variant_id: v?.id, channel, school_id: school ?? undefined, party_id: party ?? undefined, qty: q }); setResult(r.data); return { keepOpen: true }; }}>
      <Field label="Item / size" required><VariantPicker value={v?.id} onChange={setV} /></Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Channel"><RefSelect list="price_channels" value={channel} onChange={setChannel} /></Field>
        <Field label="Quantity"><NumberStepper uom={v?.uom} min={1} value={q} onChange={setQ} /></Field>
        <Field label="School"><SchoolSelect value={school} onChange={setSchool} /></Field>
        <Field label="Customer"><PartyPicker value={party} onChange={(p) => setParty(p?.id ?? null)} role="customers" placeholder="Any" /></Field>
      </div>
      {result && (
        <div className="rounded-lg border bg-muted/30 p-3 text-sm">
          {result.price ? <>
            <p className="text-lg font-semibold">{inr(result.price.rate)} <span className="text-xs font-normal text-muted-foreground">{result.price.tax_included ? "incl. GST" : "+ GST"}</span></p>
            <p className="text-muted-foreground">{result.price.source === "rule" ? `Rule: ${result.price.rule_name}` : "Item base rate (no rule applies)"}{result.price.discount_cap !== null ? ` · discount cap ${result.price.discount_cap}%` : ""}</p>
            {unitCost !== null && <p className="mt-1 text-xs text-muted-foreground">Book cost {inr(unitCost)}{marginPct !== null ? ` · margin ${marginPct}%` : ""}</p>}
          </> : <p className="text-destructive">No current price — this item cannot be sold on this channel until a rule or base rate exists.</p>}
        </div>
      )}
    </FormDialog>
  );
}
