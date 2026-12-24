import { useState, type ReactNode } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeftRight, Factory, MapPin, Pencil, Plus, ShoppingCart, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, MiniTable } from "@/components/erp/RecordDrawer";
import { LocationSelect, VariantPicker } from "@/components/erp/Pickers";
import { DateInput, FieldGroup, NumberStepper, SegmentedControl } from "@/components/forms";
import { Panel } from "@/components/erp/Panel";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { StatusBadge } from "@/components/StatusBadge";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useFetch } from "@/hooks/useRecord";
import { useScopedFilter } from "@/hooks/useScopedFilter";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { confirmAction } from "@/lib/confirm";
import { formatDate } from "@/lib/format";
import { qty } from "@/lib/units";
import { fetchedList } from "./fetchedList";

interface LowRow { id: string; variant_id: number; location_id: number; location_name: string; location_type: string; variant_sku: string; size: string | null; item_id: number; item_name: string; item_type: string; uom: string; school_name: string | null; available: number; reserved: number; in_transit: number; min_qty: number; target_qty: number | null; sold_qty: number; daily_rate: number; velocity_days: number; days_cover: number | null; fast_mover: boolean; cover_text: string; velocity_need: number; open_orders: number; supply_in_progress: { in_transit: number; preparation: number; work_orders: number; purchase_orders: number; approved_requisitions: number; submitted_requisitions: number; draft_purchase_orders: number; total: number }; suggested_qty: number; action_qty: number; uncovered_after_action: number; source_location_id: number | null; supplier_id: number | null; supplier_name: string | null; proposed_action: "transfer" | "production" | "purchase" | "none"; eta: string | null; note: string; rule_id: number | null }
interface DemandRow { id: string; so_id: number; so_no: string; channel: string; required_date: string; customer_name: string; location_name: string; variant_id: number; variant_sku: string; size: string | null; item_name: string; uom: string; qty: number; reserved_qty: number; dispatched_qty: number; short_qty: number; in_production: number }
interface SupplyRow { id: string; kind: string; doc_id: number; doc_no: string; status: string; location_id?: number; location_name: string; eta: string | null; items: string | null; qty_by_uom: Record<string, number> }
interface Rule { id: number; location_id: number; location_name: string; variant_id: number; variant_sku: string; size: string | null; item_name: string; uom: string; min_qty: number; target_qty: number | null; safety_days: number | null; supplier_lead_days: number | null; season_from: string | null; season_to: string | null; preferred_source: string; is_active: boolean }

interface RunningOut { variant_id: number; variant_sku: string; item_name: string; size: string | null; uom: string; school_name: string | null; available: number; coming: number; daily_rate: number; days_cover: number; lead_days: number; action: "purchase" | "production"; qty: number; supplier_id: number | null; supplier_name: string | null }
const r0 = (rows: RunningOut[]) => (rows.every((r) => r.action === "purchase") ? "Buy" : "Buy / make");

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const SMALL = "block text-xs text-muted-foreground";
const SOURCE_LABEL: Record<string, string> = { transfer: "Transfer from warehouse", production: "Production", purchase: "Purchase" };
const SUPPLY_LABEL: Record<string, string> = { transfer: "Transfer", work_order: "Work card", purchase_order: "Purchase order", requisition: "Requisition", preparation: "To label" };
const SUPPLY_PATH: Record<string, string> = { transfer: "/inventory/transfers", work_order: "/production/work-orders", purchase_order: "/purchase/orders", requisition: "/purchase/requisitions" };
const sized = (r: { item_name: string; size: string | null }) => `${r.item_name}${r.size ? ` · ${r.size}` : ""}`;

/** Reusable Replenishment panel — embedded inside Stock Overview -> Needs replenishing and on standalone /inventory/replenishment. */
export function ReplenishPanel({
  embedded = false,
  action,
}: {
  embedded?: boolean;
  action?: ReactNode;
}) {
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const view = params.get("view") ?? "low";
  const [loc, setLoc] = useScopedFilter("location_id");
  const [school] = useScopedFilter("school_id");
  const [search, setSearch] = useState("");
  const [itemType, setItemType] = useState("");
  const [nonce, setNonce] = useState(0);
  const data = useFetch<{ rows: (LowRow | DemandRow | SupplyRow)[]; counts: Record<string, number>; running_out?: RunningOut[]; velocity_days?: number; cover_days_target?: number }>(view === "rules" ? null : "/replenishment", { view, location_id: loc || undefined, school_id: school || undefined, item_type: itemType || undefined, search: search || undefined, n: nonce });
  const rules = useServerList<Rule>(listFetcher("/reorder-rules"), { defaultSort: "location", filterKeys: ["location_id"], scope: ["location_id"] });
  const [ruleForm, setRuleForm] = useState<Record<string, any> | null>(null);
  const velDays = data.data?.velocity_days ?? 14;
  const fastCount = data.data?.counts.fast ?? 0;
  const setView = (v: string) => { const p = new URLSearchParams(params); if (v === "low") p.delete("view"); else p.set("view", v); setParams(p, { replace: true }); };

  const act = (r: LowRow, action: "transfer" | "production" | "purchase") => {
    const variant = { id: r.variant_id, label: `${r.item_name}${r.size ? ` · ${r.size}` : ""}`, uom: r.uom };
    if (action === "transfer" && r.source_location_id) navigate("/inventory/transfers/new", { state: { from: r.source_location_id, to: r.location_id, variant, qty: r.action_qty } });
    if (action === "production") navigate("/production/work-orders/new", { state: { prefillWo: { item_id: r.item_id, item_name: r.item_name, variant_id: r.variant_id, size: r.size, qty: r.action_qty, receipt_location_id: r.location_id } } });
    if (action === "purchase") navigate("/purchase/orders/new", { state: {
      prefillPo: { variant_id: r.variant_id, label: variant.label, uom: r.uom, qty: r.action_qty, location_id: r.location_id },
      prefillSupplier: r.supplier_id && r.supplier_name ? { id: r.supplier_id, name: r.supplier_name } : undefined,
    } });
  };

  const ruleBtn = can(["replenish.manage", "stock.adjust"]) ? (
    <Button size={embedded ? "sm" : "default"} onClick={() => setRuleForm({ location_id: Number(loc) || null, variant_id: null, min_qty: "20", target_qty: "", safety_days: "", supplier_lead_days: "", season_from: "", season_to: "", preferred_source: "transfer", is_active: true })}>
      <Plus className="h-4 w-4" /> Reorder rule
    </Button>
  ) : null;

  // The three views share one address: rows of the view before stay for a moment, so each list takes only its own.
  const all = (data.data?.rows ?? []) as (LowRow | DemandRow | SupplyRow)[];
  const lowRows = all.filter((r): r is LowRow => "supply_in_progress" in r);
  const demandRows = all.filter((r): r is DemandRow => "so_id" in r);
  const supplyRows = all.filter((r): r is SupplyRow => "doc_id" in r);
  const shared = { loading: data.loading, search, setSearch, filters: { item_type: itemType }, setFilter: (_: string, value: string) => setItemType(value), reload: () => setNonce((n) => n + 1) };
  const places = stockLocations.filter((l) => l.type !== "unit").map((l) => ({ value: String(l.id), label: l.name }));
  const filterProps = {
    searchPlaceholder: "Search item, SKU, school or order…",
    mainFilter: <FilterSelect icon={MapPin} value={loc} onChange={(v) => setLoc(v === "all" ? "" : v)} allLabel="All locations" options={places} />,
    moreFilters: <NativeSelect aria-label="Item type" value={itemType} onChange={setItemType} placeholder="All item types" options={[
      { value: "fabric", label: "Fabric" }, { value: "garment", label: "Uniforms" }, { value: "cut_kit", label: "Cut kits" },
      { value: "accessory", label: "Accessories" }, { value: "essential", label: "Hostel essentials" },
    ]} />,
  };
  const canRules = can(["replenish.manage", "stock.adjust"]);
  const removeRule = async (r: Rule) => {
    if (!(await confirmAction({ title: "Delete this reorder rule?", body: `${sized(r)} at ${r.location_name}`, confirmLabel: "Delete", destructive: true }))) return;
    try { await api.delete(`/reorder-rules/${r.id}`); setNonce((n) => n + 1); rules.reload(); } catch (e) { toast.error(errorMessage(e)); }
  };

  const lowColumns: Column<LowRow>[] = [
    { key: "item", label: "Item", render: (r) => <div>
      <span className="flex flex-wrap items-center gap-1.5"><strong>{sized(r)}</strong>{r.fast_mover && <StatusBadge value="urgent" label="Fast mover" />}</span>
      <small className={SMALL}>{[r.variant_sku, r.school_name].filter(Boolean).join(" · ")}</small>
    </div> },
    { key: "location", label: "Location", render: (r) => r.location_name },
    { key: "available", label: "Available", align: "right", render: (r) => <>
      <strong className="text-destructive">{qty(r.available, r.uom)}</strong>
      <small className={SMALL}>Min {qty(r.min_qty, r.uom)}{!r.rule_id ? " · default" : ""}</small>
    </> },
    { key: "sold", label: `Sold (${velDays} days)`, align: "right", render: (r) => <>
      {r.sold_qty ? qty(r.sold_qty, r.uom) : "—"}
      {!!r.daily_rate && <small className={SMALL}>{qty(r.daily_rate, r.uom)} per day</small>}
    </> },
    { key: "cover", label: "Lasts", align: "right", render: (r) => <>
      <span className={r.fast_mover ? "font-semibold text-destructive" : "font-medium"}>{r.days_cover !== null ? days(r.days_cover) : "—"}</span>
      <small className={`${SMALL} ml-auto min-w-[7rem] max-w-[9rem] whitespace-normal`}>{r.cover_text}</small>
    </> },
    { key: "supply", label: "On the way", align: "right", render: (r) => <>
      {r.supply_in_progress.total ? qty(r.supply_in_progress.total, r.uom) : "—"}
      {!!r.open_orders && <small className={SMALL}>{qty(r.open_orders, r.uom)} on open orders</small>}
      {r.supply_in_progress.preparation > 0 && <small className="block text-xs text-primary">{qty(r.supply_in_progress.preparation, r.uom)} to label</small>}
      {r.supply_in_progress.draft_purchase_orders > 0 && <small className={SMALL}>{qty(r.supply_in_progress.draft_purchase_orders, r.uom)} on draft POs</small>}
      {r.supply_in_progress.submitted_requisitions > 0 && <small className={SMALL}>{qty(r.supply_in_progress.submitted_requisitions, r.uom)} in submitted requisitions</small>}
    </> },
    { key: "action", label: "What to do", render: (r) => <div className="space-y-1">
      {r.proposed_action !== "none" && <Button size="sm" variant="outline" disabled={!can(r.proposed_action === "transfer" ? "stock.transfer" : r.proposed_action === "production" ? "production.manage" : "purchase.manage")} onClick={() => act(r, r.proposed_action as "transfer" | "production" | "purchase")}>
        {r.proposed_action === "transfer" ? <ArrowLeftRight className="h-4 w-4" /> : r.proposed_action === "production" ? <Factory className="h-4 w-4" /> : <ShoppingCart className="h-4 w-4" />}
        {r.proposed_action === "transfer" ? "Create transfer" : r.proposed_action === "production" ? "Start production" : "Create PO"} · {qty(r.action_qty, r.uom)}
      </Button>}
      <small className={SMALL}>{r.note}</small>
      {!!r.suggested_qty && <small className={SMALL}>{qty(r.suggested_qty, r.uom)} suggested</small>}
      {r.eta && <small className={SMALL}>Expected {formatDate(r.eta)}</small>}
      {r.proposed_action !== "none" && r.uncovered_after_action > 0 && <small className={SMALL}>{qty(r.uncovered_after_action, r.uom)} still needed</small>}
    </div> },
  ];
  const demandColumns: Column<DemandRow>[] = [
    { key: "order", label: "Order", render: (r) => <><strong>{r.so_no}</strong><small className={SMALL}>{r.location_name}</small></> },
    { key: "customer", label: "Customer", render: (r) => <>{r.customer_name}<small className="block"><StatusBadge value={r.channel} /></small></> },
    { key: "item", label: "Item", render: (r) => <>{sized(r)}<small className={SMALL}>{r.variant_sku}</small></> },
    { key: "ordered", label: "Ordered", align: "right", render: (r) => <>{qty(r.qty, r.uom)}<small className={SMALL}>{qty(r.reserved_qty, r.uom)} reserved</small></> },
    { key: "short", label: "Short", align: "right", render: (r) => <><strong className="text-destructive">{qty(r.short_qty, r.uom)}</strong>{!!r.in_production && <small className={SMALL}>{qty(r.in_production, r.uom)} in production</small>}</> },
    { key: "required", label: "Required by", render: (r) => <span className="whitespace-nowrap">{formatDate(r.required_date)}</span> },
  ];
  const supplyColumns: Column<SupplyRow>[] = [
    { key: "document", label: "Document", render: (r) => <><strong>{r.doc_no}</strong><small className={SMALL}>{SUPPLY_LABEL[r.kind] ?? r.kind}</small></> },
    { key: "items", label: "Items", render: (r) => <span className="line-clamp-2" title={r.items ?? undefined}>{r.items}</span> },
    { key: "to", label: "Coming to", render: (r) => r.location_name },
    { key: "qty", label: "Quantity", align: "right", render: (r) => Object.entries(r.qty_by_uom ?? {}).map(([uom, amount]) => qty(amount, uom)).join(" · ") || "—" },
    { key: "eta", label: "Expected", render: (r) => <span className="whitespace-nowrap">{formatDate(r.eta)}</span> },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];
  const ruleColumns: Column<Rule>[] = [
    { key: "item", label: "Item", render: (r) => <><strong>{sized(r)}</strong><small className={SMALL}>{r.variant_sku}</small></> },
    { key: "location", label: "Location", render: (r) => r.location_name },
    { key: "min", label: "Minimum", align: "right", render: (r) => qty(r.min_qty, r.uom) },
    { key: "target", label: "Target", align: "right", render: (r) => (r.target_qty !== null ? qty(r.target_qty, r.uom) : "—") },
    { key: "source", label: "Comes from", render: (r) => <>{SOURCE_LABEL[r.preferred_source] ?? r.preferred_source}{r.supplier_lead_days != null && <small className={SMALL}>takes {r.supplier_lead_days} days</small>}</> },
    { key: "season", label: "Season", render: (r) => (r.season_from ? `${formatDate(r.season_from)} – ${formatDate(r.season_to)}` : "All year") },
  ];

  return (
    <div className="space-y-4">
      {view === "low" && !!data.data?.running_out?.length && (
        <Panel title="Buy or make now" subtitle="These run out before new stock can arrive" flush>
          <MiniTable rows={data.data.running_out} columns={[
            { label: "Item", render: (r) => <span><strong>{sized(r)}</strong><span className={SMALL}>{[r.variant_sku, r.school_name].filter(Boolean).join(" · ")}</span></span> },
            { label: "All places", align: "right", render: (r) => <>{qty(r.available, r.uom)}{!!r.coming && <small className={SMALL}>{qty(r.coming, r.uom)} coming</small>}</> },
            { label: "Sells a day", align: "right", render: (r) => r.daily_rate },
            { label: "Lasts", align: "right", render: (r) => <span className="font-semibold text-destructive">{days(r.days_cover)}</span> },
            { label: "Takes", align: "right", render: (r) => days(r.lead_days) },
            { label: r0(data.data.running_out), align: "right", render: (r) => (
              <Button size="sm" variant="outline" onClick={() => navigate(r.action === "purchase" ? "/purchase/orders/new" : "/production/work-orders/new", { state: r.action === "purchase"
                ? { prefillPo: { variant_id: r.variant_id, label: sized(r), uom: r.uom, qty: r.qty }, prefillSupplier: r.supplier_id && r.supplier_name ? { id: r.supplier_id, name: r.supplier_name } : undefined }
                : { prefillWo: { variant_id: r.variant_id, size: r.size, qty: r.qty, item_name: r.item_name } } })}>{r.action === "purchase" ? "Buy" : "Make"} {qty(r.qty, r.uom)}</Button>) },
          ]} />
        </Panel>
      )}
      <div>
        <ListTabs
          ariaLabel="View"
          value={view}
          onValueChange={setView}
          action={action ?? ruleBtn}
          tabs={[
            { value: "low", label: "Low stock", count: view === "low" ? data.data?.counts.low : undefined },
            { value: "demand", label: "Open demand", count: view === "demand" ? data.data?.counts.demand : undefined },
            { value: "supply", label: "Supply in progress", count: view === "supply" ? data.data?.counts.supply : undefined },
            { value: "rules", label: "Reorder rules" },
          ]}
        />
        {view === "low" && <ListShell list={fetchedList({ ...shared, rows: lowRows })} columns={lowColumns} {...filterProps} empty="No low stock"
          toolbar={fastCount > 0 ? <StatusBadge value="urgent" label={`${fastCount} fast mover${fastCount === 1 ? "" : "s"}`} /> : undefined} />}
        {view === "demand" && <ListShell list={fetchedList({ ...shared, rows: demandRows })} columns={demandColumns} {...filterProps} empty="No open order shortfalls"
          rowHref={(r) => `/sales/orders/${r.so_id}`} rowLabel={(r) => r.so_no} />}
        {view === "supply" && <ListShell list={fetchedList({ ...shared, rows: supplyRows })} columns={supplyColumns} {...filterProps} empty="Nothing on its way"
          rowHref={(r) => r.kind === "preparation" ? `/inventory/stock?tab=prepare&location_id=${r.location_id}` : SUPPLY_PATH[r.kind] ? `${SUPPLY_PATH[r.kind]}/${r.doc_id}` : null} rowLabel={(r) => r.doc_no} />}
        {view === "rules" && <ListShell list={rules} columns={ruleColumns} searchPlaceholder={filterProps.searchPlaceholder} mainFilter={
          <FilterSelect icon={MapPin} value={rules.filters.location_id} onChange={(v) => rules.setFilter("location_id", v)} allLabel="All locations" options={places} />}
          empty="No reorder rules — the default threshold applies" itemLabel="rules" rowLabel={(r) => sized(r)}
          rowActions={canRules ? (r) => <>
            <DropdownMenuItem onSelect={() => setRuleForm({ ...r, target_qty: r.target_qty ?? "", safety_days: r.safety_days ?? "", supplier_lead_days: r.supplier_lead_days ?? "", season_from: r.season_from ?? "", season_to: r.season_to ?? "", variant_label: sized(r) })}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void removeRule(r)}><Trash2 className="h-4 w-4" /> Delete rule</DropdownMenuItem>
          </> : undefined} />}
      </div>
      <Checks items={[`Fast-selling sizes with less than ${data.data?.cover_days_target ?? 7} days of stock left come first.`, "You can set a minimum for each size and location.", "Stock waiting for labels and approved requisitions count as on the way. Submitted requisitions and draft purchase orders are shown, but not counted.", "A transfer is suggested only when the warehouse has the stock. A purchase uses the supplier's delivery days and smallest order when they are recorded."]} />
      {ruleForm && (
        <FormDialog open onOpenChange={(o) => !o && setRuleForm(null)} title="Reorder rule" submitLabel="Save rule" size="lg"
          onSubmit={async () => { const r = await api.post("/reorder-rules", { ...ruleForm, target_qty: ruleForm.target_qty || null, safety_days: ruleForm.safety_days || null, supplier_lead_days: ruleForm.supplier_lead_days || null, season_from: ruleForm.season_from || null, season_to: ruleForm.season_to || null }); setNonce((n) => n + 1); rules.reload(); return r; }}>
          <FieldGroup title="Stock rule" cols={2}>
            <Field label="Location" required><LocationSelect value={ruleForm.location_id} onChange={(v) => setRuleForm({ ...ruleForm, location_id: v })} types={["warehouse", "shop", "stall", "school", "samples"]} mine /></Field>
            <Field label="Item / size" required><VariantPicker value={ruleForm.variant_id} selectedLabel={ruleForm.variant_label} onChange={(v) => setRuleForm({ ...ruleForm, variant_id: v?.id ?? null, uom: v?.uom })} /></Field>
            <Field label="Minimum qty" required><NumberStepper uom={ruleForm.uom} value={ruleForm.min_qty} onChange={(v) => setRuleForm({ ...ruleForm, min_qty: v })} /></Field>
            <Field label="Preferred source" className="sm:col-span-2">
              <SegmentedControl
                value={ruleForm.preferred_source}
                onChange={(v) => setRuleForm({ ...ruleForm, preferred_source: v })}
                ariaLabel="Preferred source"
                options={[
                  { value: "transfer", label: "Transfer from warehouse" },
                  { value: "production", label: "Production" },
                  { value: "purchase", label: "Purchase" },
                ]}
              />
            </Field>
          </FieldGroup>
          <FieldGroup title="More details" collapsible cols={2} summary="Target, lead time and season">
            <Field label="Target qty"><NumberStepper uom={ruleForm.uom} value={ruleForm.target_qty} onChange={(v) => setRuleForm({ ...ruleForm, target_qty: v })} /></Field>
            <Field label="Safety days"><NumberStepper uom="days" value={ruleForm.safety_days} onChange={(v) => setRuleForm({ ...ruleForm, safety_days: v })} /></Field>
            <Field label="Supplier lead days"><NumberStepper uom="days" value={ruleForm.supplier_lead_days} onChange={(v) => setRuleForm({ ...ruleForm, supplier_lead_days: v })} /></Field>
            <Field label="Season from"><DateInput value={ruleForm.season_from} max={ruleForm.season_to || undefined} onChange={(v) => setRuleForm({ ...ruleForm, season_from: v })} /></Field>
            <Field label="Season to"><DateInput value={ruleForm.season_to} min={ruleForm.season_from || undefined} onChange={(v) => setRuleForm({ ...ruleForm, season_to: v })} /></Field>
          </FieldGroup>
        </FormDialog>
      )}
    </div>
  );
}

/** IN-03 Replenishment Planner — redirects into Stock Overview -> Needs replenishing when the login can view stock. */
export default function Replenishment() {
  const { can } = useAuth();
  const [params] = useSearchParams();
  if (can("stock.view")) {
    const next = new URLSearchParams(params);
    next.set("tab", "replenish");
    return <Navigate to={`/inventory/stock?${next.toString()}`} replace />;
  }
  return (
    <Screen code="IN-03" title="Needs replenishing" description="See low-stock items before they sell out; choose transfer, production or purchase.">
      <ReplenishPanel />
    </Screen>
  );
}
