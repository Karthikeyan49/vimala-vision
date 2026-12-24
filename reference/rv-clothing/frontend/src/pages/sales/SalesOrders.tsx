import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { soNextStep } from "@/lib/nextSteps";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { confirmAction } from "@/lib/confirm";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowLeftRight, Ban, BadgeCheck, CreditCard, PackageCheck, CalendarClock, CheckCircle2, Factory, FilePen, Layers, Plus, Printer, RefreshCw, Scissors, ShoppingCart, Trash2, Truck } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { Pipeline as RecordPipeline, type Step } from "@/components/erp/Pipeline";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Checks, DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LineEditor } from "@/components/erp/LineEditor";
import { ItemPicker, LocationSelect, PagedRecordCombobox, PartyPicker, RefSelect, SchoolSelect, VariantPicker, type ItemHit, type VariantHit } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { MiniTable } from "@/components/erp/MiniTable";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { statusLabel } from "@/lib/status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useRecord, useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage, isApiError } from "@/lib/api/errors";
import { EXPORTS } from "@/lib/exportColumns";
import { days, addDaysIso, formatDate, formatDateTime, inr, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";
import { StudentPicker } from "@/pages/pos/StudentPicker";
import { FieldGroup, ChoiceChips, DateInput, MoneyInput, NumberStepper, PercentInput, SegmentedControl, SizeQtyGrid, SuggestSelect } from "@/components/forms";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { useSalesPageTitle } from "./useSalesPageTitle";
import { OrderTrackingPanel } from "./OrderTracking";
import type { WoPrefill } from "@/pages/production/WorkOrders";
import { PromiseBox, type PromiseResult } from "./PromiseBox";
import { goodsTotal, type GarmentGst } from "./orderMoney";

interface SoRow { id: number; so_no: string; channel: string; order_date: string; required_date: string; status: string; total: number; source: string; customer_name: string; school_name: string | null; items: string | null; qty: number; available_qty: number; short_qty: number; proofs_pending: number; overdue: boolean }
interface SoLine { id: number; cloth_metres?: number | string | null; item_id?: number; variant_id: number; variant_sku: string; size: string | null; item_name: string; uom: string; item_type: string; customizable: boolean; tax_included?: boolean; item_tax_rate?: number | null; qty: number; rate: number; rule_rate?: number | null; override_reason?: string | null; price_rule_name: string | null; discount_pct: number; discount_cap?: number | null; tax_rate: number; amount: number; unit_cost?: number | null; margin_pct?: number | null; reserved_qty: number; dispatched_qty: number; returned_qty: number; short_qty: number; free_now: number; printed_name: string | null; role_title: string | null; logo_ref: string | null; placement: string | null; preview_ref: string | null; proof_approved: boolean; fulfilment: Method; fit_type: Fit; line_note: string | null; pattern_id: number | null; prepared_qty?: number; packed_qty?: number; at_point_qty?: number; open_stitch_jobs?: number; sent_out_jobs?: number; checked_stitch_qty?: number; needs_marking?: boolean }
interface CreditCheck { level: "ok" | "warn" | "block"; mode: string; reasons: string[]; limit: number | null; exposure: number; available: number | null }
interface Revision { id: number; revision_no: number; action: "amend" | "short_close"; reason: string; total_before: number; total_after: number; created_at: string; created_by_name: string | null; changes: { line: string | null; field: string; from: unknown; to: unknown }[] }
interface SoMoney { total: number; credited?: number; advance: number; paid: number; received: number; balance: number; legacy_advance_amount: number; legacy_advance_unreconciled: number; by_location: { location_id: number; location_name: string; kind: string; amount: number }[] }
interface SoProgressLog { id: number; so_line_id: number | null; stage: string; qty: number; note: string | null; created_at: string; user_name: string | null; variant_sku: string | null; size: string | null; item_name: string | null; blocked_reason?: string }
interface SoPayment { id: number; receipt_no: string | null; kind: string; method: string; amount: number; reference: string | null; created_at: string; location_name: string | null; payment_id: number; payment_no: string; payment_date: string; status: string; refunded_amount: number }
interface SoReturn { id: number; return_no: string; return_date: string; reason: string | null; refund_type: string | null; status: string; credit_note_id: number | null; credit_note_no: string | null; amount: number }
interface SoCostSummary { total_cost: number; known_revenue: number; margin_amount: number; margin_pct: number | null; uncosted_lines: number }
/** Brief v2 S2, S4: the goods from reservation to handover beside the money; where the customer collects; reservation history. */
interface Pipeline { goods: { key: string; label: string; qty: number }[]; money: { total: number; advance: number; paid: number; balance: number }; collect: { location_id: number | null; location_name: string | null; from: string | null } }
interface ResLog { id: number; event: string; qty: number; variant_sku: string; other_so_no: string | null; reason: string | null; user_name: string | null; created_at: string }
export interface SoDetail { pipeline: Pipeline; reservation_log: ResLog[]; collect_location_id: number | null; collect_location_name: string | null; collect_from: string | null; salesperson_id: number | null; salesperson_name: string | null; quotation_id?: number | null; quotation_no?: string | null; revision_no: number; revised_at: string | null; hold_note: string | null; credit_overridden: boolean; credit: CreditCheck | null; credit_approval: { id: number; status: string; decision_note: string | null } | null; discount_approval?: { id: number; request_no?: string; status: string; reason?: string | null; decision_note: string | null } | null; discount_reason?: string | null; discount_approved?: boolean; freight_charge?: number; freight_tax_rate?: number; freight_tax_amount?: number; money?: SoMoney; cost_summary?: SoCostSummary; progress_log?: SoProgressLog[]; payments?: SoPayment[]; returns?: SoReturn[]; revisions: Revision[]; student_id: number | null; student_name: string | null; student_code: string | null; student_advance: { balance: number; used_on_order: number; taken_for_order: number } | null; id: number; so_no: string; channel: string; party_id: number; customer_name: string; customer_mobile: string | null; customer_gstin: string | null; school_id: number | null; school_name: string | null; ship_to: string | null; fulfil_location_id: number; location_name: string; order_date: string; required_date: string; discount_amount: number; delivery_method: string | null; advance_amount: number; customer_po_ref: string | null; notes: string | null; subtotal: number; tax_amount: number; total: number; status: string; external_order_id: string | null; source: string; cancel_reason: string | null; created_by_name: string | null; version: number; overdue: boolean; short_qty: number; lines: SoLine[]; work_orders: { id: number; wo_no: string; status: string; planned_pcs: number; due_date: string; current_stage: string | null; unit_name: string; assigned_name: string | null; department: string | null }[];
  tracking: TrackLine[]; progress: { stage: string; with: string[]; pending_qty: number; open_cards: number }; purchase_orders: { id: number; po_no: string; status: string; expected_date: string | null; supplier_name: string }[]; measured_people: number; dispatches: { id: number; dispatch_no: string; status: string; dispatch_date: string | null; carrier: string | null; tracking_no: string | null; invoice_id?: number | null }[]; invoices: { id: number; invoice_no: string; doc_type: string; invoice_date: string; total: number; paid: number; status: string }[] }
type Method = "stock" | "buy" | "buy_process" | "make";
type Fit = "standard" | "alteration" | "custom";
type JobGroup = Omit<WoPrefill, "lines"> & {
  fit_type: Fit;
  pattern_name: string | null;
  lines: { so_line_id: number; variant_id: number; size: string | null; qty: number }[];
};
const FIT_LABEL = { standard: "Standard size", alteration: "Alteration", custom: "Custom fit" };
interface Line { so_line_id?: number | null; variant_id: number | null; item_id?: number; item_type?: string | null; item_tax_rate?: number | null; tax_rate?: number | null; tax_included?: boolean; preview_ref?: string | null; label?: string; uom?: string; customizable?: boolean; rule_rate?: number | null; discount_cap?: number | null; unit_cost?: number | null; qty: string; rate: string; discount_pct: string; override_reason: string; printed_name: string; role_title: string; logo_ref: string; placement: string; proof_approved: boolean;
  /** How the line is met (empty: from the item — made, bought, or from stock). */
  fulfilment?: Method | ""; fit_type?: Fit; line_note?: string; cloth_metres?: string; pattern_id?: number | null }
interface TrackLine { id: number; variant_id: number; label: string; item_name: string; size: string | null; qty: number; reserved_qty: number; dispatched_qty: number; fulfilment: Method; method_label: string; fit_type: Fit; line_note: string | null; pattern_name: string | null;
  po_qty: number; po_received: number; po_nos: string | null; wo_planned: number; wo_good: number; wo_rejected: number; wo_nos: string | null; people: number; pending_qty: number; state: string }
const METHODS: { value: Method; label: string }[] = [{ value: "stock", label: "From stock" }, { value: "buy", label: "Buy and sell" }, { value: "buy_process", label: "Buy, then send for work" }, { value: "make", label: "Make" }];

const CHANNEL_PRICE: Record<string, string> = { school: "school", wholesale: "b2b", institution: "b2b", website: "online", retail: "retail" };
const FREIGHT_GST_RATES = [0, 5, 12, 18, 28];
const freightChoices = (defaultRate: number, rate: string) => [
  { value: "default", label: `Default (${defaultRate}%)` },
  ...[...new Set([...FREIGHT_GST_RATES, ...(rate !== "default" && rate !== "" ? [Number(rate)] : [])])].sort((a, b) => a - b).map((g) => ({ value: g, label: `${g}%` })),
];
interface OrderOptions { freight_tax_rate: number; garment_gst?: GarmentGst; patterns: { id: number; code: string; name: string }[] }

const PAYMENT_METHODS = [{ value: "upi", label: "UPI" }, { value: "cash", label: "Cash" }, { value: "card", label: "Card" }, { value: "bank", label: "Bank" }];
// eslint-disable-next-line react-refresh/only-export-components
export const blankLine = (): Line => ({ variant_id: null, qty: "", rate: "", discount_pct: "", override_reason: "", printed_name: "", role_title: "", logo_ref: "", placement: "", proof_approved: false });

/** A new order as the form starts it (`warehouse`: where it ships from by default). */
// eslint-disable-next-line react-refresh/only-export-components
export const newOrder = (warehouse: number | null, over: Record<string, unknown> = {}): Record<string, any> => ({ channel: "school", party_id: null, school_id: null, student_id: null, salesperson_id: null, ship_to: "", fulfil_location_id: warehouse, order_date: todayIso(), required_date: addDaysIso(todayIso(), 30), discount_amount: "", discount_reason: "", freight_charge: "", freight_tax_rate: "default", delivery_method: "", advance_amount: "", advance_receipt_amount: "", advance_receipt_method: "upi", advance_receipt_location_id: warehouse, advance_receipt_date: todayIso(), advance_receipt_reference: "", customer_po_ref: "", notes: "", confirm: true, lines: [blankLine()], ...over });

/** A saved order (GET /sales-orders/{id}) as the form edits it. */
// eslint-disable-next-line react-refresh/only-export-components
export const soToForm = (so: SoDetail): Record<string, any> => ({
  ...so, discount_amount: so.discount_amount || "", discount_reason: so.discount_reason ?? "", freight_charge: so.freight_charge || "", freight_tax_rate: so.freight_charge && so.freight_tax_rate != null ? String(so.freight_tax_rate) : "default", advance_amount: so.advance_amount || "", confirm: true, salesperson_id: so.salesperson_id,
  lines: so.lines.map((l) => ({ so_line_id: l.id, cloth_metres: l.cloth_metres != null ? String(Number(l.cloth_metres)) : "", variant_id: l.variant_id, item_id: l.item_id, item_type: l.item_type, item_tax_rate: l.item_tax_rate, tax_rate: l.tax_rate, tax_included: l.tax_included, preview_ref: l.preview_ref, label: `${l.item_name}${l.size ? ` · ${l.size}` : ""}`, uom: l.uom, customizable: l.customizable, rule_rate: l.rule_rate ?? null, discount_cap: l.discount_cap ?? null, unit_cost: l.unit_cost ?? null, qty: String(l.qty), rate: String(l.rate), discount_pct: String(l.discount_pct || ""), override_reason: l.override_reason ?? "", printed_name: l.printed_name ?? "", role_title: l.role_title ?? "", logo_ref: l.logo_ref ?? "", placement: l.placement ?? "", proof_approved: l.proof_approved, fulfilment: l.fulfilment, fit_type: l.fit_type, line_note: l.line_note ?? "", pattern_id: l.pattern_id })),
});

/** SL-01 Sales Orders — one order queue for school wholesale, hospital B2B, online B2C and manual bulk sales, plus Order Tracking (`SL-10`). New / Edit open on their own page (SalesOrderFormPage). */
export default function SalesOrders() {
  const { can } = useAuth();
  const list = useServerList<SoRow, CountsSummary>(listFetcher("/sales-orders"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "channel", "school_id"], tabKeys: ["status"] });
  const { options } = useReference();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const counts = list.summary?.counts ?? {};
  const viewParam = params.get("view");
  const view: "orders" | "backorders" | "tracking" = viewParam === "tracking" ? "tracking" : viewParam === "backorders" ? "backorders" : "orders";
  const location = useLocation();
  useOpenRedirect((id) => `/sales/orders/${id}`);
  useSalesPageTitle(location.pathname, view === "tracking" ? "Order Tracking" : view === "backorders" ? "Backorders" : "Sales Orders");
  // "New order" from a customer's 360 arrives with the customer chosen.
  useEffect(() => {
    const p = (location.state as { prefillParty?: { id: number; name: string } } | null)?.prefillParty;
    if (p && can("sales.manage")) navigate("/sales/orders/new", { replace: true, state: { prefillParty: p } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickTab = (v: string) => {
    const next = new URLSearchParams(params);
    next.delete("page");
    if (v === "tracking" || v === "backorders") next.set("view", v);
    else {
      next.delete("view");
      if (v) next.set("status", v);
      else next.delete("status");
    }
    setParams(next, { replace: true });
  };

  const columns: Column<SoRow>[] = [
    { key: "no", label: "Order", sortKey: "date", render: (r) => <div data-list-cell=""><p><strong>{r.so_no}</strong><small>{formatDate(r.order_date)}</small></p></div> },
    { key: "channel", label: "Channel", render: (r) => <><StatusBadge value={r.channel} />{r.source === "website" && r.channel !== "website" && <small className="block text-muted-foreground">Website</small>}</> },
    { key: "customer", label: "Customer", sortKey: "customer", render: (r) => <span>{r.customer_name}{r.school_name && r.school_name !== r.customer_name ? <span className="block text-xs text-muted-foreground">{r.school_name}</span> : null}</span> },
    { key: "items", label: "Items", render: (r) => <div className="max-w-52">
      <span className="line-clamp-2" title={r.items ?? undefined}>{r.items ?? "—"}</span>
      <small className="block text-muted-foreground">{r.available_qty} of {r.qty} available{r.short_qty > 0 && <span className="font-semibold text-destructive"> · {r.short_qty} short</span>}</small>
      {r.proofs_pending > 0 && <small className="block font-medium text-warning">{r.proofs_pending} proofs pending</small>}
    </div> },
    { key: "required", label: "Required by", sortKey: "required", render: (r) => <span className={r.overdue ? "font-semibold text-destructive" : ""}>{formatDate(r.required_date)}</span> },
    { key: "value", label: "Total", sortKey: "total", align: "right", render: (r) => <span className="font-semibold">{inr(r.total)}</span> },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  const activeTab = view === "orders" ? (list.filters.status ?? "") : view;

  return (
    <Screen code="SL-01" title="Sales Orders" description="Follow orders from stock reservation to delivery and payment."
      actions={<>
        {view === "orders" && (
          <ListExport spec={EXPORTS.salesOrders} list={list}>
            {can(["sales.manage", "sales.reallocate"]) && (
              <DropdownMenuItem onSelect={async () => {
                if (!(await confirmAction({ title: "Release expired reservations?", body: "Reservations past the expiry limit are returned to free stock so waiting orders or counters can use them.", confirmLabel: "Release expired" }))) return;
                try {
                  const r = await api.post<unknown[]>("/sales-orders/release-expired", {});
                  toast.success(r.message ?? "Done");
                  list.reload();
                } catch (e) { toast.error(errorMessage(e)); }
              }}>Release expired reservations</DropdownMenuItem>
            )}
          </ListExport>
        )}
        {can("sales.manage") && <Button onClick={() => navigate("/sales/orders/new")}><Plus className="h-4 w-4" /> New order</Button>}
      </>}>
      <div>
        <ListTabs ariaLabel="Order views" value={activeTab} onValueChange={pickTab}
          tabs={[
            { value: "", label: "All", count: counts.all, group: "Orders" },
            { value: "to_allocate", label: "To allocate", count: counts.to_allocate, group: "Orders" },
            { value: "pending_approval", label: "Pending approval", count: counts.pending_approval, group: "Orders" },
            { value: "to_produce", label: "To produce", count: counts.to_produce, group: "Orders" },
            { value: "ready", label: "Ready", count: counts.ready, group: "Orders" },
            { value: "dispatched", label: "Dispatched", count: counts.dispatched, group: "Orders" },
            { value: "credit_hold", label: "Credit hold", count: counts.credit_hold, group: "Orders" },
            { value: "cancelled", label: "Cancelled", count: counts.cancelled, group: "Orders" },
            { value: "backorders", label: "Backorders", count: counts.backorders, group: "Orders" },
            { value: "tracking", label: "Tracking", group: "Stage" },
          ]} />
        {view === "tracking" ? <OrderTrackingPanel /> : view === "backorders" ? <Backorders onOpen={(id) => navigate(`/sales/orders/${id}`)} /> : (
          <ListShell list={list} columns={columns} moreSorts={[{ label: "Order number", sortKey: "so_no" }]} searchPlaceholder="Order number, customer or reference…" rowHref={(r) => `/sales/orders/${r.id}`} rowLabel={(r) => r.so_no} itemLabel="orders"
            rowClassName={(r) => r.overdue ? "bg-destructive/5" : r.status === "cancelled" ? "opacity-60" : undefined}
            mainFilter={<NativeSelect aria-label="Channel" value={list.filters.channel} onChange={(v) => list.setFilter("channel", v)} placeholder="All channels" options={options("order_channels")} />}
            moreFilters={<>
              <SchoolSelect aria-label="School" value={Number(list.filters.school_id) || null} onChange={(id) => list.setFilter("school_id", id ? String(id) : "")} placeholder="All schools" create={false} />
            </>}
            rowActions={(r) => <>
              <DropdownMenuItem asChild><Link to={`/sales/orders/${r.id}`}>Open</Link></DropdownMenuItem>
              {r.status !== "draft" && <DropdownMenuItem asChild><a href={`/print/sales-orders/${r.id}`} target="_blank" rel="noreferrer">Print confirmation</a></DropdownMenuItem>}
            </>} />
        )}
      </div>
    </Screen>
  );
}

interface MatrixVariant {
  id: number; itemId: number; label: string; sizeLabel: string; uom: string; customizable: boolean; stock: number;
}

/** The order form: on its own page from SL-01 (SalesOrderFormPage); FormDialog draws it as a page there. */
export function SoForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id: number) => void }) {
  const { can } = useAuth();
  const canReceive = can(["payments.record", "advances.collect", "pos.use"]);
  const canSeeCost = can(["costing.view", "stock.valuation", "reports.financial"]);
  const options = useFetch<OrderOptions>("/sales-orders/options");
  const defaultFreightTax = options.data?.freight_tax_rate ?? 18;
  const currentForm = useRef(form);
  currentForm.current = form;
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const lines: Line[] = form.lines;
  /** The customer's own record already holds the address and the school: carry them over instead of asking again. */
  const chooseCustomer = async (p: { id: number; name: string } | null) => {
    setForm({ ...currentForm.current, party_id: p?.id ?? null, customer_name: p?.name });
    if (!p) return;
    try {
      const { data } = await api.get<{ party?: { address?: string | null; shipping_address?: string | null; city?: string | null }; schools?: { id: number }[] }>(`/parties/${p.id}`);
      const now = currentForm.current;
      if (now.party_id !== p.id) return;
      const site = [p.name, data.party?.shipping_address || data.party?.address, data.party?.city].filter(Boolean).join(", ");
      setForm({ ...now, ship_to: now.ship_to || site, school_id: now.school_id ?? (data.schools?.length === 1 ? data.schools[0].id : null) });
    } catch { /* only a help: the boxes can still be filled by hand */ }
  };
  const [promise, setPromise] = useState<PromiseResult | null>(null);
  const [showMatrix, setShowMatrix] = useState(false);
  const [matrixItem, setMatrixItem] = useState<ItemHit | null>(null);
  const [matrixVariants, setMatrixVariants] = useState<MatrixVariant[]>([]);
  const [matrixQtys, setMatrixQtys] = useState<Record<string, string>>({});
  const [matrixLoading, setMatrixLoading] = useState(false);
  const [matrixAdding, setMatrixAdding] = useState(false);

  useEffect(() => {
    if (!showMatrix || !matrixItem) { setMatrixVariants([]); return; }
    let active = true;
    setMatrixLoading(true);
    api.get<{
      item: { name: string; uom: string; customizable: boolean; is_active: boolean };
      variants: { id: number; variant_sku: string; size: string | null; colour: string | null; tier: string | null; is_active: boolean; available: number }[];
      stock: { location_id: number; variant_sku: string; available: number }[];
    }>(`/items/${matrixItem.id}`).then(({ data }) => {
      if (!active) return;
      const stock = new Map((data.stock ?? []).filter((s) => s.location_id === form.fulfil_location_id).map((s) => [s.variant_sku, s.available]));
      setMatrixVariants(data.variants.filter((v) => data.item.is_active && v.is_active).map((v) => {
        const sizeLabel = [v.size, v.colour, v.tier].filter(Boolean).join(" · ") || v.variant_sku;
        return {
          id: v.id,
          itemId: matrixItem.id,
          sizeLabel,
          label: `${data.item.name} · ${sizeLabel}`,
          uom: data.item.uom,
          customizable: data.item.customizable,
          stock: form.fulfil_location_id ? stock.get(v.variant_sku) ?? 0 : v.available,
        };
      }));
    }).catch((err) => {
      if (active) { setMatrixVariants([]); toast.error(errorMessage(err)); }
    }).finally(() => { if (active) setMatrixLoading(false); });
    return () => { active = false; };
  }, [showMatrix, matrixItem, form.fulfil_location_id]);

  // The price can change with the quantity: lines still at their list price follow it.
  const qtyKey = lines.map((l) => `${l.variant_id ?? ""}:${l.item_id ?? ""}:${l.qty}`).join("|");
  const firstKey = useRef(qtyKey);
  useEffect(() => {
    if (firstKey.current === qtyKey) return;
    let live = true;
    const t = setTimeout(async () => {
      const now = currentForm.current;
      const all = (now.lines ?? []) as Line[];
      const got = await Promise.all(all.map(async (l) => {
        if (!l.variant_id || !(Number(l.qty) > 0) || l.rule_rate == null || Number(l.rate) !== Number(l.rule_rate)) return null;
        const itemQty = l.item_id ? all.filter((x) => x.item_id === l.item_id).reduce((s, x) => s + (Number(x.qty) || 0), 0) : undefined;
        try {
          return (await api.get<{ price: { rate: number; tax_rate?: number } | null }>("/price-rules/preview", {
            variant_id: l.variant_id, qty: l.qty, item_qty: itemQty, channel: CHANNEL_PRICE[now.channel] ?? "retail",
            school_id: now.school_id ?? undefined, party_id: now.party_id ?? undefined, date: now.order_date || undefined,
          })).data?.price ?? null;
        } catch { return null; }
      }));
      if (!live || currentForm.current !== now) return;
      firstKey.current = qtyKey;
      if (got.some((p, i) => p && Number(p.rate) !== Number(all[i].rate))) {
        set("lines", all.map((l, i) => (got[i] && Number(got[i]!.rate) !== Number(l.rate) ? { ...l, rate: String(got[i]!.rate), rule_rate: got[i]!.rate, tax_rate: got[i]!.tax_rate ?? l.tax_rate } : l)));
      }
    }, 500);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qtyKey]);

  const applyMatrix = async () => {
    const picked = matrixVariants.filter((mv) => Number(matrixQtys[String(mv.id)] || 0) > 0);
    if (!picked.length || matrixAdding) return;
    setMatrixAdding(true);
    // A quantity price counts all sizes of the garment on the order.
    const itemQty = picked.reduce((s, mv) => s + (Number(matrixQtys[String(mv.id)]) || 0), 0) + lines.filter((l) => l.item_id === picked[0].itemId).reduce((s, l) => s + (Number(l.qty) || 0), 0);
    try {
      const added = await Promise.all(picked.map(async (mv) => {
        const sizeQty = matrixQtys[String(mv.id)];
        const { data } = await api.get<{ price: (NonNullable<VariantHit["price"]> & { tax_rate: number; item_tax_rate?: number; item_type?: string }) | null; unit_cost?: number | null }>("/price-rules/preview", {
          variant_id: mv.id, qty: sizeQty, item_qty: itemQty, channel: CHANNEL_PRICE[form.channel] ?? "retail",
          school_id: form.school_id ?? undefined, party_id: form.party_id ?? undefined, date: form.order_date || undefined,
        });
        return {
          ...blankLine(),
          variant_id: mv.id,
          item_id: mv.itemId,
          item_type: data.price?.item_type,
          item_tax_rate: data.price?.item_tax_rate,
          tax_rate: data.price?.tax_rate,
          tax_included: data.price?.tax_included,
          label: mv.label,
          uom: mv.uom,
          customizable: mv.customizable,
          rule_rate: data.price?.rate ?? null,
          discount_cap: data.price?.discount_cap ?? null,
          unit_cost: data.unit_cost,
          qty: sizeQty,
          rate: data.price ? String(data.price.rate) : "",
        };
      }));
      if (currentForm.current !== form) {
        toast.info("The order changed while prices were loading. Add the sizes again.");
        return;
      }
      set("lines", [...lines.filter((l) => l.variant_id !== null), ...added]);
      setPromise(null);
      setMatrixQtys({});
      setShowMatrix(false);
      setMatrixItem(null);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setMatrixAdding(false);
    }
  };

  const check = async () => {
    try {
      const r = await api.post<typeof promise>("/sales-orders/promise", { fulfil_location_id: form.fulfil_location_id, school_id: form.school_id, lines: lines.filter((l) => l.variant_id).map((l) => ({ variant_id: l.variant_id, qty: Number(l.qty || 0) })) });
      setPromise(r.data);
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const orderDiscount = Number(form.discount_amount || 0);
  const freight = Number(form.freight_charge || 0);
  const freightRate = String(form.freight_tax_rate ?? "default");
  const freightGstRate = freightRate === "" || freightRate === "default" ? defaultFreightTax : Number(freightRate);
  const freightTax = Math.round(freight * freightGstRate) / 100;
  const total = goodsTotal(lines, orderDiscount, options.data?.garment_gst) + freight + freightTax;
  const hasAnyDiscount = orderDiscount > 0 || lines.some((l) => Number(l.discount_pct || 0) > 0);

  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? `Edit ${form.so_no}` : "New order"} confirmSubmit={() => (form.confirm) ? { title: `Confirm ${form.so_no || "this order"}?`, body: "The selected quantities will be confirmed for this customer and stock reservations will be made.", confirmLabel: form.confirm ? "Confirm & reserve" : "Save draft" } : null} size="xl" submitLabel={form.confirm ? "Confirm & reserve" : "Save draft"}
      onSubmit={async ({ idempotencyKey, confirmed }) => {
        const {
          advance_receipt_amount,
          advance_receipt_method,
          advance_receipt_location_id,
          advance_receipt_date,
          advance_receipt_reference,
          ...restForm
        } = form;
        const receiptAmt = Number(advance_receipt_amount || 0);
        const body = {
          ...restForm,
          accept_date: Boolean(confirmed || form.accept_date),
          discount_amount: form.discount_amount || 0,
          discount_reason: hasAnyDiscount ? (form.discount_reason || null) : null,
          freight_charge: form.freight_charge || 0,
          freight_tax_rate: freightRate === "default" || freightRate === "" ? null : freightGstRate,
          advance_amount: form.id ? (form.advance_amount || 0) : 0,
          ...(!form.id && !form.student_id && canReceive && receiptAmt > 0 ? {
            advance_receipt: {
              amount: receiptAmt,
              method: advance_receipt_method || "upi",
              location_id: advance_receipt_location_id || form.fulfil_location_id,
              payment_date: advance_receipt_date || form.order_date || todayIso(),
              reference: advance_receipt_reference || null,
            },
          } : {}),
          school_id: form.school_id || null,
          student_id: form.student_id || null,
          lines: lines.filter((l) => l.variant_id).map((l) => ({ so_line_id: l.so_line_id, variant_id: l.variant_id, qty: l.qty, rate: l.rate === "" ? null : l.rate, discount_pct: l.discount_pct || 0, override_reason: l.override_reason || null,
            printed_name: l.printed_name || null, role_title: l.role_title || null, logo_ref: l.logo_ref || null, placement: l.placement || null, preview_ref: l.preview_ref, proof_approved: l.proof_approved,
            fulfilment: l.fulfilment || null, fit_type: l.fit_type ?? "standard", line_note: l.line_note || null, cloth_metres: l.fit_type && l.fit_type !== "standard" && l.cloth_metres ? Number(l.cloth_metres) : null, pattern_id: l.pattern_id ?? null })),
        };
        const r = form.id ? await api.put<{ id: number; credit_warning?: string | null; discount_hold?: boolean }>(`/sales-orders/${form.id}`, body) : await api.post<{ id: number; credit_warning?: string | null; discount_hold?: boolean }>("/sales-orders", body, { idempotencyKey });
        if (r.data.discount_hold) toast.warning("Order saved pending discount approval — stock reservation waits until a supervisor approves.", { duration: 10000 });
        else if (r.data.credit_warning) toast.warning(r.data.credit_warning, { duration: 10000 });
        onDone(r.data.id);
        return r;
      }}
      summary={<FormSummary rows={[
        { label: "Items", value: lines.filter((line) => line.variant_id).length },
        ...(freight > 0 ? [{ label: "Freight with GST", value: inr(freight + freightTax) }] : []),
        { label: "Total", value: inr(total), strong: true },
        ...(Number(form.advance_receipt_amount) > 0 && !form.id && !form.student_id && canReceive
          ? [{ label: "Advance", value: inr(Number(form.advance_receipt_amount)) }] : []),
      ]} />}
      footerNote={<label className="flex items-center gap-2"><Switch checked={!!form.confirm} onCheckedChange={(v) => set("confirm", v)} /> Confirm now (reserves free stock)</label>}>
      <FieldGroup title="Customer and delivery" icon={Truck}>
        <Field label="Channel" required className="sm:col-span-2"><RefSelect list="order_channels" value={form.channel} onChange={(v) => set("channel", v)} /></Field>
        <Field label="Customer" required><PartyPicker value={form.party_id} role="customers" selectedLabel={form.customer_name} onChange={chooseCustomer} /></Field>
        <Field label="School"><SchoolSelect value={form.school_id} onChange={(v) => setForm({ ...form, school_id: v, student_id: null, student_name: null, student_balance: 0 })} /></Field>
        <Field label="Required by" required><DateInput value={form.required_date} onChange={(v) => { set("required_date", v); setPromise(null); }} presets={["today", "+7", "+30"]} /></Field>
        <Field label="Ship from" required><LocationSelect value={form.fulfil_location_id} onChange={(v) => { set("fulfil_location_id", v); setPromise(null); }} types={["warehouse", "shop"]} /></Field>
        <Field label="Ship to" required className="sm:col-span-2"><Textarea rows={2} value={form.ship_to ?? ""} onChange={(e) => set("ship_to", e.target.value)} placeholder="Delivery address" /></Field>
        <Field label="Order date" required><DateInput value={form.order_date} onChange={(v) => set("order_date", v)} presets={["today", "yesterday"]} /></Field>
      </FieldGroup>
      <FieldGroup title="Items by size" cols={1} icon={Layers}>
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" size="sm" variant={showMatrix ? "default" : "outline"} onClick={() => setShowMatrix((v) => !v)}><Layers className="h-4 w-4" /> Add garment (all sizes)</Button>
          </div>
          {showMatrix && (
            <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                <Field label="Garment / item (all sizes)"><ItemPicker value={matrixItem?.id} selectedLabel={matrixItem?.name} schoolId={form.school_id} onChange={(it) => { setMatrixItem(it); setMatrixQtys({}); }} placeholder="Search shirt, pant, coat…" /></Field>
                <div className="flex gap-2">
                  <Button type="button" size="sm" onClick={applyMatrix} disabled={matrixLoading || matrixAdding || !matrixVariants.some((mv) => Number(matrixQtys[String(mv.id)] || 0) > 0)}>Add sizes</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => { setShowMatrix(false); setMatrixItem(null); }}>Close</Button>
                </div>
              </div>
              {matrixLoading && <p className="text-xs text-muted-foreground">Loading sizes and stock…</p>}
              {!matrixLoading && matrixItem && matrixVariants.length > 0 && (
                <SizeQtyGrid showStock uom={matrixItem.uom}
                  sizes={matrixVariants.map((mv) => ({ key: String(mv.id), label: mv.sizeLabel, stock: mv.stock }))}
                  values={matrixQtys} onChange={setMatrixQtys} autoFocus />
              )}
            </div>
          )}
        </div>
        <LineEditor<Line> lines={lines} onChange={(l) => { set("lines", l); setPromise(null); }} blank={blankLine} addLabel="Add item"
          below={(l, u) => (l.variant_id ? (
            <div className="space-y-1.5 font-normal">
              {l.customizable && <PersonalisationFields line={l} update={u} />}
              <LineExtras open={!!l.fulfilment || !!l.line_note || !!l.pattern_id || (!!l.fit_type && l.fit_type !== "standard")}>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                  <NativeSelect aria-label="How it is fulfilled" value={l.fulfilment ?? ""} onChange={(v) => u({ fulfilment: v as Method | "" })} placeholder="Method: from the item" options={METHODS} />
                  <NativeSelect aria-label="Fit" value={l.fit_type ?? "standard"} onChange={(v) => u({ fit_type: (v || "standard") as Fit })} options={[{ value: "standard", label: "Standard size" }, { value: "alteration", label: "Alteration" }, { value: "custom", label: "Custom" }]} />
                  {l.fit_type && l.fit_type !== "standard" && <NumberStepper aria-label="Cloth for one piece" uom="m" allowDecimal step={0.1} min={0} placeholder="usual cloth" value={l.cloth_metres ?? ""} onChange={(v) => u({ cloth_metres: v })} />}
                  <Input className="h-9 text-xs" aria-label="Line instructions" placeholder="e.g. Sleeves 1 inch shorter" value={l.line_note ?? ""} onChange={(e) => u({ line_note: e.target.value })} />
                  {l.item_id && (l.pattern_id || l.fulfilment === "make" || (l.fit_type && l.fit_type !== "standard")) && <OrderPatternSelect itemId={l.item_id} schoolId={form.school_id} value={l.pattern_id} onChange={(v) => u({ pattern_id: v })} />}
                </div>
              </LineExtras>
            </div>
          ) : null)}
          columns={[
            { label: "Item / size", render: (l, u) => (
              <div className="space-y-1.5">
                <VariantPicker value={l.variant_id} selectedLabel={l.label} locationId={form.fulfil_location_id} channel={CHANNEL_PRICE[form.channel]} schoolId={form.school_id} partyId={form.party_id}
                  onChange={(v: VariantHit | null) => u({ so_line_id: v?.id === l.variant_id ? l.so_line_id : null, variant_id: v?.id ?? null, item_id: v?.item_id, item_type: v?.item_type, item_tax_rate: v?.tax_rate, tax_rate: v?.tax_rate, tax_included: v?.price?.tax_included, label: v?.label, uom: v?.uom, customizable: v?.customizable, rule_rate: v?.price?.rate ?? null, discount_cap: v?.price?.discount_cap ?? null, rate: v?.price ? String(v.price.rate) : "", unit_cost: undefined, pattern_id: null, preview_ref: null })} />
              </div>
            ) },
            { label: "Qty", width: "w-36", align: "right", render: (l, u) => <NumberStepper uom={l.uom} min={0} value={l.qty} onChange={(v) => u({ qty: v })} /> },
            { label: "Rate ₹", width: "w-36", align: "right", render: (l, u) => (
              <div className="space-y-1">
                <MoneyInput value={l.rate} onChange={(v) => u({ rate: v })} />
                {canSeeCost && l.variant_id && <OrderLineCost line={l} channel={CHANNEL_PRICE[form.channel] ?? "retail"} />}
                {l.rule_rate !== null && l.rule_rate !== undefined && l.rate !== "" && Number(l.rate) !== l.rule_rate && <Input className="h-8 text-xs" aria-label="Why this rate" placeholder="Why this rate? e.g. Agreed with the school" value={l.override_reason} onChange={(e) => u({ override_reason: e.target.value })} />}
              </div>
            ) },
            { label: "Disc %", width: "w-24", align: "right", render: (l, u) => (
              <div className="space-y-0.5">
                <PercentInput value={l.discount_pct} onChange={(v) => u({ discount_pct: v })} />
                {l.discount_cap !== null && l.discount_cap !== undefined && <p className="text-xs text-muted-foreground">Limit {l.discount_cap}%</p>}
              </div>
            ) },
            { label: "Amount", width: "w-28", align: "right", render: (l) => inr(Number(l.qty || 0) * Number(l.rate || 0) * (1 - Number(l.discount_pct || 0) / 100)) },
          ]}
          footer={
            <div className="space-y-2 text-sm">
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex items-center gap-2"><span>Freight</span><MoneyInput className="w-28" aria-label="Freight charge" value={form.freight_charge ?? ""} onChange={(v) => set("freight_charge", v)} /></span>
                <span className="flex items-center gap-1.5"><span>Freight GST %</span><NativeSelect aria-label="Freight GST percent" className="w-40" value={freightRate || "default"} onChange={(v) => set("freight_tax_rate", v)} options={freightChoices(defaultFreightTax, freightRate)} /></span>
                <span className="flex items-center gap-2"><span>Order discount</span><MoneyInput className="w-32" aria-label="Order discount" value={form.discount_amount} onChange={(v) => set("discount_amount", v)} /></span>
              </div>
              {hasAnyDiscount && (
                <div className="flex items-center gap-2">
                  <Input aria-label="Discount reason" className="h-8 text-xs" value={form.discount_reason ?? ""} onChange={(e) => set("discount_reason", e.target.value)} placeholder="Discount reason (required for exception approval)" />
                </div>
              )}
            </div>
          } />
        <div className="flex flex-wrap items-start gap-3">
          <Button type="button" variant="outline" size="sm" onClick={check}><CalendarClock className="h-4 w-4" /> Check delivery date</Button>
          {promise && <PromiseBox promise={promise} requiredDate={form.required_date} />}
        </div>
      </FieldGroup>
      {!form.id && !form.student_id && canReceive && (
        <FieldGroup title="Advance received now" collapsible summary={Number(form.advance_receipt_amount || 0) > 0 ? inr(Number(form.advance_receipt_amount)) : undefined}>
            <Field label="Amount received"><MoneyInput value={form.advance_receipt_amount ?? ""} onChange={(v) => set("advance_receipt_amount", v)} /></Field>
            <Field label="Mode"><SegmentedControl size="sm" ariaLabel="Mode" value={form.advance_receipt_method ?? "upi"} onChange={(v) => set("advance_receipt_method", v)} options={PAYMENT_METHODS} /></Field>
            <Field label="Received at"><LocationSelect value={form.advance_receipt_location_id ?? form.fulfil_location_id} onChange={(v) => set("advance_receipt_location_id", v)} types={["shop", "stall", "school", "warehouse"]} /></Field>
            <Field label="Receipt date"><DateInput value={form.advance_receipt_date ?? form.order_date} onChange={(v) => set("advance_receipt_date", v)} presets={["today", "yesterday"]} /></Field>
            <Field label="Reference" hint={form.advance_receipt_method !== "cash" ? "Required for UPI/card/bank" : undefined}><Input value={form.advance_receipt_reference ?? ""} onChange={(e) => set("advance_receipt_reference", e.target.value)} placeholder="UPI / card / bank ref" /></Field>
        </FieldGroup>
      )}
      <FieldGroup title="Notes" cols={1}>
        <Field label="Order note"><Textarea rows={2} value={form.notes ?? ""} onChange={(e) => set("notes", e.target.value)} /></Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible
        summary={[form.student_name, form.collect_location_id && "customer collects", form.delivery_method, form.customer_po_ref && `Order ${form.customer_po_ref}`, form.salesperson_id && "salesperson set"].filter(Boolean).join(" · ")}>
        {["school", "retail"].includes(form.channel) && (
          <Field label="Student (their advance pays at delivery)" className="sm:col-span-2" hint={form.student_balance > 0 ? `Advance held: ${inr(form.student_balance)}` : undefined}>
            <StudentPicker value={form.student_id} selectedLabel={form.student_name} schoolId={form.school_id} strictSchool={Boolean(form.school_id)}
              onChange={(st) => setForm({ ...form, student_id: st?.id ?? null, student_name: st?.name ?? null, student_balance: st?.balance ?? 0, school_id: st?.school_id ?? form.school_id })} />
          </Field>
        )}
        <Field label="Collected at" hint="Where the customer collects: a shop, a stall or the school"><LocationSelect value={form.collect_location_id ?? null} onChange={(v) => set("collect_location_id", v)} types={["shop", "stall", "school", "warehouse"]} placeholder="Delivered, not collected" /></Field>
        <Field label="Collect from" hint="The first school day"><DateInput value={form.collect_from ?? ""} onChange={(v) => set("collect_from", v || null)} /></Field>
        <Field label="Delivery method"><SuggestSelect what="method" value={form.delivery_method} onChange={(v) => set("delivery_method", v)} suggestions={["Own vehicle", "Courier", "Transport / lorry", "Customer collects"]} placeholder="Choose or type" /></Field>
        <Field label="Customer order number"><Input className="max-w-xs" value={form.customer_po_ref ?? ""} onChange={(e) => set("customer_po_ref", e.target.value)} /></Field>
        <Field label="Salesperson" hint="Counts towards their target"><SalespersonSelect value={form.salesperson_id} onChange={(v) => set("salesperson_id", v)} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

/** Alteration, how it is made and instructions: most lines need none of it, so it waits behind one small button. */
function LineExtras({ open: set, children }: { open: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(set);
  if (!open && !set) return <button type="button" onClick={() => setOpen(true)} className="cursor-pointer rounded text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">+ Alteration, method or note</button>;
  return <>{children}</>;
}

/** How an order line is met and where its pieces are: the method, the state, and the purchase orders and work cards behind it. */
function SupplyState({ line }: { line?: TrackLine }) {
  if (!line) return <>—</>;
  const small = "block text-xs text-muted-foreground";
  return (
    <span>
      {line.state}
      <span className={small}>{line.method_label}{line.pending_qty > 0 ? ` · ${qty(line.pending_qty)} to go` : ""}</span>
      {line.po_qty > 0 && <span className={small}>{line.po_received} of {line.po_qty} bought in{line.po_nos ? ` · ${line.po_nos}` : ""}</span>}
      {line.wo_planned > 0 && <span className={small}>{line.wo_good} of {line.wo_planned} made{line.wo_rejected > 0 ? `, ${line.wo_rejected} rejected` : ""}{line.wo_nos ? ` · ${line.wo_nos}` : ""}</span>}
      {line.people > 0 && <span className={small}>{line.people === 1 ? "1 person" : `${line.people} people`}</span>}
    </span>
  );
}

function OrderLineCost({ line, channel }: { line: Line; channel: string }) {
  const preview = useFetch<{ unit_cost?: number | null }>(line.unit_cost === undefined ? "/price-rules/preview" : null, { variant_id: line.variant_id ?? undefined, channel });
  const cost = line.unit_cost ?? preview.data?.unit_cost;
  if (cost == null) return null;
  const net = Number(line.rate) * (1 - Number(line.discount_pct || 0) / 100) / (line.tax_included !== false ? 1 + (line.tax_rate ?? 0) / 100 : 1);
  return <p className="text-xs text-muted-foreground">Cost {inr(cost)}{net > 0 ? ` · estimated margin ${((net - cost) / net * 100).toFixed(1)}%` : ""}</p>;
}

function OrderPatternSelect({ itemId, schoolId, value, onChange, disabled }: { itemId: number; schoolId?: number | null; value?: number | null; onChange: (v: number | null) => void; disabled?: boolean }) {
  const { data } = useFetch<OrderOptions>("/sales-orders/options", { item_id: itemId, school_id: schoolId });
  const options = (data?.patterns ?? []).map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }));
  if (value && !options.some((option) => option.value === value)) options.unshift({ value, label: `Saved pattern #${value}` });
  return <NativeSelect aria-label="Pattern" value={value ?? ""} options={options} placeholder="Default pattern" disabled={disabled} onChange={(v) => onChange(v ? Number(v) : null)} />;
}

function PersonalisationFields({ line, update }: { line: Line; update: (patch: Partial<Line>) => void }) {
  return (
    <div className="grid gap-1.5 rounded-md border border-dashed p-2 sm:grid-cols-2">
      <Input className="h-8" aria-label="Printed name" placeholder="Name: Dr. Priya" value={line.printed_name} onChange={(e) => update({ printed_name: e.target.value, proof_approved: false })} />
      <Input className="h-8" aria-label="Role / designation" placeholder="Role: Staff nurse" value={line.role_title} onChange={(e) => update({ role_title: e.target.value, proof_approved: false })} />
      <Input className="h-8" aria-label="Logo reference" placeholder="Logo ref: LOGO-01" value={line.logo_ref} onChange={(e) => update({ logo_ref: e.target.value, proof_approved: false })} />
      <Input className="h-8" aria-label="Placement / style" placeholder="Placement: left chest" value={line.placement} onChange={(e) => update({ placement: e.target.value, proof_approved: false })} />
      <label className="flex items-center gap-2 text-xs sm:col-span-2"><Switch checked={line.proof_approved} onCheckedChange={(v) => update({ proof_approved: v })} /> Proof approved</label>
    </div>
  );
}

/** An order's drawer — also opened from Order Tracking (SL-10). */
export function SoDrawer({ id, onClose, onChanged, onEdit }: { id: number | null; onClose: () => void; onChanged?: () => void; onEdit: (so: SoDetail) => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const { data: so, loading, error, reload } = useRecord<SoDetail>("/sales-orders", id);
  useEffect(() => {
    if (so && !loading && /^#order-receipt-\d+$/.test(hash)) {
      document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: "center" });
    }
  }, [so, loading, hash]);
  const [cancel, setCancel] = useState(false);
  const [amend, setAmend] = useState(false);
  const [raisePo, setRaisePo] = useState(false);
  const [moveOn, setMoveOn] = useState(false);
  const [realloc, setRealloc] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [closeLine, setCloseLine] = useState<SoLine | null>(null);
  const [jobChooser, setJobChooser] = useState<JobGroup[] | null>(null);
  const refresh = () => { void reload(); onChanged?.(); };
  const post = async (path: string, body: object = {}) => {
    const action = path.endsWith("/confirm") ? "Confirm order" : path.endsWith("/reserve") ? "Reserve stock" : path.endsWith("/proof") ? "Approve proof" : null;
    if (action && !(await confirmAction({ title: `${action} · ${so?.so_no ?? "order"}?`, body: "This commits the selected order, stock reservation or personalisation proof for this customer.", confirmLabel: action }))) return;
    try {
      const r = await api.post(path, body);
      toast.success(r.message ?? "Done");
      refresh();
    } catch (e) {
      if (isApiError(e) && e.code === "promise_warning") {
        if (await confirmAction({ title: `Earlier than promised date · ${so?.so_no ?? "order"}`, body: e.message, confirmLabel: "Confirm anyway" })) {
          try {
            const r = await api.post(path, { ...body, accept_date: true });
            toast.success(r.message ?? "Done");
            refresh();
          } catch (retryErr) {
            toast.error(errorMessage(retryErr));
          }
        }
        return;
      }
      toast.error(errorMessage(e));
    }
  };
  const createJob = async () => {
    try {
      if (!so) return;
      const r = await api.get<{ school_id: number | null; lines: {
        so_line_id: number; variant_id: number; item_id: number; item_name: string; size: string | null;
        fit_type: Fit; fulfilment: Method; pattern_id: number | null; pattern_name: string | null; to_make: number; on_card_qty?: number; card_nos?: string[]; blocked: string | null;
      }[] }>(`/sales-orders/${so.id}/shortfall`);
      const make = r.data.lines.filter((l) => l.to_make > 0);
      const blocked = make.filter((l) => l.blocked);
      if (blocked.length) { toast.error(`${blocked[0].item_name}: ${blocked[0].blocked} — approve the personalisation proof before production.`); return; }
      const onCard = r.data.lines.filter((l) => (l.on_card_qty ?? 0) > 0);
      if (onCard.length) toast.info(`${onCard.map((l) => `${l.item_name}${l.size ? ` ${l.size}` : ""}: ${l.on_card_qty}`).join(", ")} already being made on ${[...new Set(onCard.flatMap((l) => l.card_nos ?? []))].join(", ")}, so not made again here.`);
      if (!make.length && onCard.length) return;
      if (!make.length) { toast.info("Nothing left to produce — the shortfall is covered by stock or work cards."); return; }
      const groups: JobGroup[] = [];
      for (const m of make) {
        const issueKind = m.fit_type === "alteration" || m.fulfilment === "buy_process" ? "goods" : "fabric";
        let group = groups.find((g) => g.item_id === m.item_id && g.pattern_id === m.pattern_id &&
          g.fit_type === m.fit_type && g.issue_kind === issueKind && !g.lines.some((l) => l.variant_id === m.variant_id));
        if (!group) {
          group = {
            item_id: m.item_id, item_name: m.item_name, pattern_id: m.pattern_id, pattern_name: m.pattern_name,
            sales_order_id: so.id, school_id: r.data.school_id, receipt_location_id: so.fulfil_location_id,
            fit_type: m.fit_type, issue_kind: issueKind, lines: [],
          };
          groups.push(group);
        }
        group.lines.push({ so_line_id: m.so_line_id, variant_id: m.variant_id, size: m.size, qty: m.to_make });
      }
      if (groups.length === 1) {
        navigate("/production/work-orders", { state: { prefillWo: groups[0] } });
        return;
      }
      setJobChooser(groups);
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const live = so && !["cancelled", "dispatched", "delivered"].includes(so.status);
  const held = so && (so.status === "credit_hold" || so.status === "pending_approval");
  const workable = live && !held;
  const open = so && ["confirmed", "to_produce", "ready", "part_dispatched"].includes(so.status);
  const finished = !!so && ["dispatched", "delivered"].includes(so.status);
  // The badge says the status already: the stage is worth a line only when it tells more.
  const stageNow = so && !finished && so.status !== "cancelled" && so.progress.stage.toLowerCase() !== statusLabel(so.status).toLowerCase() ? so.progress.stage : null;
  const trackOf = (l: SoLine) => so?.tracking.find((t) => t.id === l.id);
  const canShortClose = (l: SoLine) => l.qty - l.dispatched_qty > 0 && (l.dispatched_qty > 0 || (so?.lines.length ?? 0) > 1);
  const canAmend = so && (open || (so.status === "pending_approval" && so.discount_approval?.status === "rejected"));
  const canEdit = live && so.source !== "website" && !so.dispatches.length && can("sales.manage") && so.status !== "credit_hold" && !(so.status === "pending_approval" && so.discount_approval?.status === "pending_approval");
  const balanceDue = so?.money ? so.money.balance : Math.max(0, (so?.total ?? 0) - (so?.advance_amount ?? 0));
  const parcel = so?.dispatches.find((d) => d.status === "packed" || d.status === "in_transit");
  const step = parcel && can("sales.dispatch")
    ? { title: parcel.status === "packed" ? `Send ${parcel.dispatch_no}` : `Confirm delivery of ${parcel.dispatch_no}`, action: "parcel", detail: "" }
    : so ? soNextStep(so, balanceDue) : null;
  // One place for each step's button: it stands in the "Next step" strip when it is due, else among the others.
  const steps: Record<string, ((main: boolean) => ReactNode) | false | null | undefined> = !so ? {} : {
    confirm: so.status === "draft" && can("sales.manage") && ((m) => <Button key="confirm" size="sm" variant={m ? "default" : "outline"} onClick={() => post(`/sales-orders/${so.id}/confirm`)}><CheckCircle2 className="h-4 w-4" /> Confirm</Button>),
    dispatch: workable && so.lines.some((l) => l.reserved_qty > 0) && can("sales.dispatch") && ((m) => <Button key="dispatch" size="sm" variant={m ? "default" : "outline"} onClick={() => navigate(`/sales/dispatch/pack/${so.id}`)}><Truck className="h-4 w-4" /> Pack order</Button>),
    reserve: workable && so.status !== "draft" && so.short_qty > 0 && can(["sales.manage", "sales.dispatch"]) && ((m) => <Button key="reserve" size="sm" variant={m ? "default" : "outline"} onClick={() => post(`/sales-orders/${so.id}/reserve`)}><Layers className="h-4 w-4" /> Reserve</Button>),
    make: workable && so.short_qty > 0 && can("production.manage") && ((m) => <Button key="make" size="sm" variant={m ? "default" : "outline"} onClick={createJob}><Factory className="h-4 w-4" /> New work card</Button>),
    buy: workable && so.tracking.some((l) => (l.fulfilment === "buy" || l.fulfilment === "buy_process") && l.po_qty < l.pending_qty) && can(["sales.manage", "purchase.manage"]) && ((m) => <Button key="buy" size="sm" variant={m ? "default" : "outline"} onClick={() => setRaisePo(true)}><ShoppingCart className="h-4 w-4" /> New purchase order</Button>),
    pay: so.status !== "cancelled" && balanceDue > 0.004 && can(["payments.record", "advances.collect", "pos.use"]) && ((m) => <Button key="pay" size="sm" variant={m ? "default" : "outline"} onClick={() => setPayOpen(true)}><CreditCard className="h-4 w-4" /> Record payment</Button>),
    move_on: open && can(["sales.manage", "sales.dispatch", "labels.print"]) && so.lines.some((l) => l.qty > l.dispatched_qty) && ((m) => <Button key="move_on" size="sm" variant={m ? "default" : "outline"} onClick={() => setMoveOn(true)}><PackageCheck className="h-4 w-4" /> Move on</Button>),
    parcel: !!parcel && can("sales.dispatch") && (() => <Button key="parcel" size="sm" asChild><Link to={`/sales/dispatch/${parcel.id}`}><Truck className="h-4 w-4" /> Open dispatch</Link></Button>),
    credit: so.status === "credit_hold" && can("sales.manage") && ((m) => <Button key="credit" size="sm" variant={m ? "default" : "outline"} onClick={() => post(`/sales-orders/${so.id}/recheck-credit`)}><RefreshCw className="h-4 w-4" /> Recheck credit</Button>),
  };
  const other = (key: string) => { const b = steps[key]; return b && step?.action !== key ? b(false) : null; };
  const due = step?.action ? steps[step.action] : null;

  return (
    <RecordDrawer next={step && <NextStepBanner step={step} action={due ? due(true) : null} />} open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} wide title={so ? `${so.so_no}${so.revision_no ? ` · rev ${so.revision_no}` : ""}` : "Sales order"}
      icon={ShoppingCart}
      eyebrow={so?.created_by_name ? `Raised by ${so.created_by_name}` : undefined}
      facts={so ? [
        { label: "Required by", icon: CalendarClock, value: <span className={so.overdue ? "font-semibold text-destructive" : undefined}>{formatDate(so.required_date)}</span> },
        { label: "Ships from", icon: Truck, value: so.location_name },
        ...(so.collect_location_name ? [{ label: "Collect at", icon: PackageCheck, value: so.collect_location_name }] : []),
      ] : undefined}
      figures={so ? [
        { label: "Order total", value: inr(so.total), sub: `${inr(so.tax_amount)} GST` },
        { label: "Received", value: inr(so.money?.received ?? so.advance_amount), sub: `${inr(so.money?.advance ?? so.advance_amount)} advance` },
        { label: "Balance", value: inr(balanceDue), tone: balanceDue > 0.004 ? "warn" : "good" },
        { label: "Pending quantity", value: so.progress.pending_qty, sub: `${so.short_qty} short` },
      ] : undefined}
      badge={so && <><StatusBadge value={so.status} /><StatusBadge value={so.channel} /></>}
      subtitle={so && (
        <>
          <Link className="text-primary hover:underline" to={`/sales/customers/${so.party_id}`}>{so.customer_name}</Link>{so.school_name && so.school_name !== so.customer_name ? ` · ${so.school_name}` : ""}
          {so.quotation_id && so.quotation_no && (
            <>
              {" · From quote "}
              {can("leads.view") ? (
                <Link className="font-mono text-primary hover:underline" to={`/teams/leads/quotations/${so.quotation_id}`}>
                  {so.quotation_no}
                </Link>
              ) : (
                <span className="font-mono">{so.quotation_no}</span>
              )}
            </>
          )}
        </>
      )}
      actions={so && <>
        {["confirm", "dispatch", "pay", "reserve", "make", "buy", "move_on", "credit"].map(other)}
        {canEdit && <Button size="sm" variant="outline" onClick={() => onEdit(so)}>Edit</Button>}
        {canAmend && so.source !== "website" && can("sales.manage") && <Button size="sm" variant="outline" onClick={() => setAmend(true)}><FilePen className="h-4 w-4" /> Amend</Button>}
        {open && so.short_qty > 0 && can("sales.reallocate") && <Button size="sm" variant="outline" onClick={() => setRealloc(true)}><ArrowLeftRight className="h-4 w-4" /> Take reserved stock</Button>}
        {(so.measured_people > 0 || so.lines.some((l) => l.line_note || l.fit_type !== "standard")) && <Button size="sm" variant="outline" asChild><a href={`/print/job-sheets/${so.id}`} target="_blank" rel="noreferrer"><Printer className="h-4 w-4" /> Job sheet</a></Button>}
        {so.measured_people > 0 && <Button size="sm" variant="outline" asChild><a href={`/print/sales-orders/${so.id}/packing-list`} target="_blank" rel="noreferrer"><Printer className="h-4 w-4" /> Packing list</a></Button>}
        {so.status !== "draft" && <Button size="sm" variant="outline" asChild><a href={`/print/sales-orders/${so.id}`} target="_blank" rel="noreferrer"><Printer className="h-4 w-4" /> Confirmation</a></Button>}
        {so.status !== "draft" && so.status !== "cancelled" && <Button size="sm" variant="outline" asChild><a href={`/print/sales-orders/${so.id}?type=proforma`} target="_blank" rel="noreferrer"><Printer className="h-4 w-4" /> Proforma</a></Button>}
        {live && !so.dispatches.length && can("sales.manage") && <Button size="sm" variant="destructiveOutline" onClick={() => setCancel(true)}><Ban className="h-4 w-4" /> Cancel</Button>}
      </>}>
      {so && <>
        <Facts cols={2} items={[["Order date", formatDate(so.order_date)], ["Ship to", so.ship_to], ["Delivery", so.delivery_method],
          ["Customer order no.", so.customer_po_ref], ["Website order", so.external_order_id],
          ...(so.money?.credited ? [["Credited", inr(so.money.credited)] as [string, string]] : []),
          ["Paid after advance", so.pipeline?.money ? inr(so.pipeline.money.paid) : null],
          ["Collect from", so.collect_from ? formatDate(so.collect_from) : null],
          ...(so.freight_charge && so.freight_charge > 0 ? [["Freight", `${inr(so.freight_charge)} (+ ${so.freight_tax_rate ?? 0}% GST)`] as [string, string]] : []),
          ...(so.discount_amount > 0 ? [["Order discount", `${inr(so.discount_amount)}${so.discount_reason ? ` · ${so.discount_reason}` : ""}`] as [string, string]] : []),
          ["Salesperson", so.salesperson_name]]} />
        {!!so.pipeline?.goods?.length && <DrawerSection title="Stock quantities" aside>
          <Facts cols={2} items={so.pipeline.goods.filter((stage) => !finished || stage.qty > 0).map((stage) => [stage.label, qty(stage.qty)])} />
        </DrawerSection>}
        <CreditBanner so={so} />
        <DiscountApprovalBanner so={so} />
        {(so.money?.legacy_advance_unreconciled ?? 0) > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-sm text-warning">
            <span>Old advance <strong>{inr(so.money!.legacy_advance_unreconciled)}</strong> has no payment entry yet.</span>
            {can("payments.record") && <Button size="sm" variant="outline" onClick={() => setReconcileOpen(true)}>Record old advance</Button>}
          </div>
        )}
        {so.student_id && so.student_advance && (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-lg border border-success/35 bg-success/5 px-3 py-2 text-sm text-success">
            <span><strong>{so.student_name}</strong> <span className="text-xs text-success">{so.student_code}</span></span>
            <span>Advance held <strong className="tabular-nums">{inr(so.student_advance.balance)}</strong></span>
            <span>Used on this order <strong className="tabular-nums">{inr(so.student_advance.used_on_order)}</strong></span>
            <span className="text-xs text-success">It pays each delivery's invoice automatically.</span>
          </div>
        )}
        {so.cancel_reason && <p className="rounded-lg bg-muted px-3 py-2 text-sm">Cancelled: {so.cancel_reason}</p>}
        {(stageNow || so.progress.with.length > 0 || so.measured_people > 0 || so.cost_summary) && (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
            {stageNow && <span>Stage <strong>{stageNow}</strong></span>}
            {so.progress.with.length > 0 && <span className="text-xs text-muted-foreground">With {so.progress.with.join(" · ")}</span>}
            {so.measured_people > 0 && <span className="text-xs text-muted-foreground">{so.measured_people === 1 ? "1 person" : `${so.measured_people} people`} measured</span>}
            {so.cost_summary && <span className="text-xs">Estimated cost <strong className="tabular-nums">{inr(so.cost_summary.total_cost)}</strong></span>}
            {so.cost_summary && <span className="text-xs">Margin <strong className="tabular-nums">{inr(so.cost_summary.margin_amount)}</strong>{so.cost_summary.margin_pct !== null ? ` (${so.cost_summary.margin_pct}%)` : ""}</span>}
            {so.cost_summary && so.cost_summary.uncosted_lines > 0 && <span className="text-xs text-muted-foreground">{so.cost_summary.uncosted_lines === 1 ? "1 line has" : `${so.cost_summary.uncosted_lines} lines have`} no cost yet</span>}
          </div>
        )}
        <RecordPipeline title="Order progress" label="Sales order progress" steps={orderStages(so)} />
        <DrawerSection title="Items">
          <MiniTable rows={so.lines} columns={[
            { label: "Item / size", render: (l) => <span>{l.item_name}{l.size ? ` · ${l.size}` : ""}<span className="block font-mono text-xs text-muted-foreground">{l.variant_sku}{l.price_rule_name ? ` · ${l.price_rule_name}` : ""}</span>
              {trackOf(l)?.pattern_name && <span className="block text-xs text-muted-foreground">Pattern {trackOf(l)?.pattern_name}</span>}
              {l.line_note && <span className="block text-xs italic text-muted-foreground">{l.line_note}</span>}
              {l.fit_type && l.fit_type !== "standard" && <span className="block"><StatusBadge value={l.fit_type} /></span>}
              {((l.prepared_qty ?? 0) > 0 || (l.packed_qty ?? 0) > 0 || (l.at_point_qty ?? 0) > 0) && (
                <span className="block text-xs text-muted-foreground">Prep {l.prepared_qty ?? 0} · Packed {l.packed_qty ?? 0} · Point {l.at_point_qty ?? 0}</span>
              )}
              {(l.needs_marking || (l.open_stitch_jobs ?? 0) > 0) && (
                <span className="block text-xs text-muted-foreground">
                  {(l.sent_out_jobs ?? 0) > 0 ? "Dhobi sent out" : (l.open_stitch_jobs ?? 0) > 0 ? `${l.open_stitch_jobs} marking pending` : `Marked ${l.checked_stitch_qty ?? 0}`}
                </span>
              )}
              {(l.printed_name || l.logo_ref) && <span className="mt-1 block rounded border border-dashed px-2 py-1 text-xs">“{l.printed_name}” {l.role_title ? `· ${l.role_title}` : ""} {l.logo_ref ? `· logo ${l.logo_ref}` : ""} {l.placement ? `· ${l.placement}` : ""}{l.preview_ref && /^(https?:\/\/|\/(?!\/))/i.test(l.preview_ref) ? <a className="ml-1 text-primary underline" href={l.preview_ref} target="_blank" rel="noreferrer">preview</a> : null}</span>}</span> },
            { label: "Qty", align: "right", render: (l) => qty(l.qty, l.uom) },
            { label: "Rate", align: "right", render: (l) => <span>{inr(l.rate)}{l.discount_pct > 0 && <span className="block text-xs text-muted-foreground">−{l.discount_pct}%</span>}{l.override_reason && <span className="block text-xs text-muted-foreground">{l.override_reason}</span>}</span> },
            ...(so.cost_summary ? [{ label: "Cost", align: "right" as const, render: (l: SoLine) => (l.unit_cost !== null && l.unit_cost !== undefined ? <span>{inr(l.unit_cost)}{l.margin_pct !== null && l.margin_pct !== undefined ? <span className="block text-xs text-muted-foreground">{l.margin_pct}% margin</span> : null}</span> : "—") }] : []),
            { label: "Reserved", align: "right", render: (l) => qty(l.reserved_qty, l.uom) },
            { label: so.collect_location_id ? "Handed over" : "Dispatched", align: "right", render: (l) => qty(l.dispatched_qty, l.uom) },
            ...(finished ? [] : [{ label: "Short", align: "right" as const, render: (l: SoLine) => <span>{l.short_qty ? <strong className="text-destructive">{qty(l.short_qty, l.uom)}</strong> : "—"}<span className="block text-xs text-muted-foreground">{qty(l.free_now, l.uom)} free</span></span> }]),
            { label: "Where it is", render: (l) => <SupplyState line={trackOf(l)} /> },
            ...(so.lines.some((l) => l.printed_name || l.logo_ref) || (open && can("sales.manage") && so.lines.some(canShortClose)) ? [{ label: "", align: "right" as const, render: (l: SoLine) => <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
              {(l.printed_name || l.logo_ref) ? (l.proof_approved ? <BadgeCheck className="h-4 w-4 text-success" aria-label="Proof approved" /> : can("sales.manage") ? <Button size="sm" variant="outline" onClick={() => post(`/sales-orders/${so.id}/proof`, { so_line_id: l.id, approved: true })}>Approve proof</Button> : <span className="text-xs text-warning">Proof pending</span>) : ""}
              {open && can("sales.manage") && canShortClose(l) && <Button size="sm" variant="outline" className="h-7 px-2 text-xs" title="Close the rest of this line" onClick={() => setCloseLine(l)}><Scissors className="h-3.5 w-3.5" /> Short-close</Button>}
            </span> }] : []),
          ]} />
          {so.purchase_orders.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Purchase orders: {so.purchase_orders.map((p) => <Link key={p.id} className="mr-2 text-primary hover:underline" to={`/purchase/orders/${p.id}`}>{p.po_no} ({p.supplier_name}, {p.status.replace(/_/g, " ")})</Link>)}</p>}
        </DrawerSection>
        {!!so.work_orders.length && <DrawerSection title="Production"><MiniTable rows={so.work_orders} columns={[{ label: "Work card", sortKey: "wo_no", sortValue: (w) => w.wo_no, render: (w) => <button type="button" className="cursor-pointer text-primary hover:underline" onClick={() => navigate(`/production/work-orders?q=${w.wo_no}`)}>{w.wo_no}</button> }, { label: "With", render: (w) => <span>{w.assigned_name ?? w.unit_name}{(w.department || w.current_stage) && <span className="block text-xs text-muted-foreground">{[w.department, w.current_stage].filter(Boolean).join(" · ")}</span>}</span> }, { label: "Pieces", align: "right", sortKey: "planned_pcs", sortValue: (w) => w.planned_pcs, render: (w) => w.planned_pcs }, { label: "Due", sortKey: "due_date", sortValue: (w) => w.due_date, render: (w) => formatDate(w.due_date) }, { label: "Status", render: (w) => <StatusBadge value={w.status} /> }]} /></DrawerSection>}
        {!!so.dispatches.length && <DrawerSection title="Dispatches"><MiniTable rows={so.dispatches} columns={[{ label: "Dispatch", sortKey: "dispatch_no", sortValue: (d) => d.dispatch_no, render: (d) => <Link className="font-medium text-primary hover:underline" to={`/sales/dispatch/${d.id}`}>{d.dispatch_no}</Link> }, { label: "Date", sortKey: "dispatch_date", sortValue: (d) => d.dispatch_date, render: (d) => formatDate(d.dispatch_date) }, { label: "Courier", render: (d) => [d.carrier, d.tracking_no].filter(Boolean).join(" · ") || "—" }, { label: "Status", render: (d) => <StatusBadge value={d.status} /> }, { label: "", align: "right", render: (d) => <a className="text-xs text-primary hover:underline" href={`/print/dispatches/${d.id}`} target="_blank" rel="noreferrer">Challan</a> }]} /></DrawerSection>}
        {!!so.invoices.length && <DrawerSection title="Invoices"><MiniTable rows={so.invoices} columns={[{ label: "Invoice", sortKey: "invoice_no", sortValue: (i) => i.invoice_no, render: (i) => (can("accounts.view") ? <Link className="font-medium text-primary hover:underline" to={`/accounts/invoices/${i.id}`}>{i.invoice_no}</Link> : i.invoice_no) }, { label: "Type", render: (i) => <StatusBadge value={i.doc_type} /> }, { label: "Date", sortKey: "invoice_date", sortValue: (i) => i.invoice_date, render: (i) => formatDate(i.invoice_date) }, { label: "Total", align: "right", sortKey: "total", sortValue: (i) => i.total, render: (i) => inr(i.total) }, { label: "Paid", align: "right", render: (i) => inr(i.paid) }, { label: "Status", render: (i) => <StatusBadge value={i.status} /> }, { label: "", align: "right", render: (i) => (can(["accounts.view", "sales.view"]) ? <a className="text-xs text-primary hover:underline" href={`/print/invoices/${i.id}`} target="_blank" rel="noreferrer">Print</a> : null) }]} /></DrawerSection>}
        {!!so.payments?.length && (
          <DrawerSection title="Payments & advances">
            <MiniTable rows={so.payments} columns={[
              { label: "Receipt", sortKey: "payment_no", sortValue: (p) => p.receipt_no ?? p.payment_no, render: (p) => <span id={p.receipt_no ? `order-receipt-${p.id}` : undefined}>{can(["accounts.view", "settlements.close"]) ? <Link className="font-medium text-primary hover:underline" to={`/accounts/payments/${p.payment_id}`}>{p.receipt_no ?? p.payment_no}</Link> : (p.receipt_no ?? p.payment_no)}<span className="block font-mono text-xs text-muted-foreground">{p.payment_no}</span></span> },
              { label: "Date", sortKey: "payment_date", sortValue: (p) => p.payment_date, render: (p) => formatDate(p.payment_date) },
              { label: "Where / how", render: (p) => <span>{p.location_name ?? "—"}<span className="block text-xs text-muted-foreground">{[p.kind, p.method, p.reference].filter(Boolean).join(" · ")}</span></span> },
              { label: "Amount", align: "right", sortKey: "amount", sortValue: (p) => p.amount, render: (p) => <span>{inr(p.amount)}{p.refunded_amount > 0 && <span className="block text-xs text-destructive">−{inr(p.refunded_amount)} refunded</span>}</span> },
              { label: "Status", render: (p) => <StatusBadge value={p.status} /> },
            ]} />
          </DrawerSection>
        )}
        {!!so.returns?.length && (
          <DrawerSection title="Returns">
            <MiniTable rows={so.returns} columns={[
              { label: "Return", sortKey: "return_no", sortValue: (r) => r.return_no, render: (r) => r.return_no },
              { label: "Date", sortKey: "return_date", sortValue: (r) => r.return_date, render: (r) => formatDate(r.return_date) },
              { label: "Reason", render: (r) => r.reason ?? "—" },
              { label: "Credit note", render: (r) => (r.credit_note_no ? (r.credit_note_id && can("accounts.view") ? <Link className="text-primary hover:underline" to={`/accounts/invoices/${r.credit_note_id}`}>{r.credit_note_no}</Link> : r.credit_note_no) : "—") },
              { label: "Amount", align: "right", sortKey: "amount", sortValue: (r) => r.amount, render: (r) => inr(r.amount) },
              { label: "Status", render: (r) => <StatusBadge value={r.status} /> },
            ]} />
          </DrawerSection>
        )}
        {!!so.progress_log?.length && (
          <DrawerSection title="Preparation history" aside>
            <MiniTable rows={so.progress_log} defaultSort={null} columns={[
              { label: "When", sortKey: "created_at", sortValue: (r) => r.created_at, render: (r) => formatDateTime(r.created_at) },
              { label: "Stage", render: (r) => <StatusBadge value={r.stage === "at_point" ? "ready" : r.stage} label={r.stage === "at_point" ? "At point" : undefined} /> },
              { label: "Item", render: (r) => <span className="text-xs">{r.item_name ? `${r.item_name}${r.size ? ` · ${r.size}` : ""}` : (r.variant_sku ?? "—")}</span> },
              { label: "Qty", align: "right", render: (r) => r.blocked_reason ? `${r.qty} requested` : <span className={r.qty < 0 ? "text-destructive" : "text-success"}>{r.qty > 0 ? "+" : ""}{r.qty}</span> },
              { label: "By / note", render: (r) => <span className="text-xs">{[r.user_name, r.note].filter(Boolean).join(" · ") || "—"}{r.blocked_reason && <span className="block text-destructive">Refused: {r.blocked_reason}</span>}</span> },
            ]} />
          </DrawerSection>
        )}
        {!!so.reservation_log?.length && (
          <DrawerSection title="Reservation history" aside>
            <MiniTable rows={so.reservation_log} columns={[
              { label: "When", sortKey: "created_at", sortValue: (r) => r.created_at, render: (r) => formatDate(r.created_at) }, { label: "What", render: (r) => RES_EVENT[r.event] ?? r.event }, { label: "Item", render: (r) => <span className="font-mono text-xs">{r.variant_sku}</span> },
              { label: "Qty", align: "right", sortKey: "qty", sortValue: (r) => r.qty, render: (r) => <span className={r.qty < 0 ? "text-destructive" : "text-success"}>{r.qty > 0 ? "+" : ""}{r.qty}</span> },
              { label: "Why", render: (r) => <span className="text-xs">{[r.other_so_no, r.reason].filter(Boolean).join(" · ")}{r.user_name ? <span className="block text-muted-foreground">{r.user_name}</span> : null}</span> },
            ]} />
          </DrawerSection>
        )}
        {so.notes && <DrawerSection title="Notes"><p className="whitespace-pre-line text-sm">{so.notes}</p></DrawerSection>}
        {!!so.revisions?.length && (
          <DrawerSection title="Changes after confirmation" aside>
            <MiniTable rows={so.revisions} columns={[
              { label: "Rev", sortKey: "revision_no", sortValue: (r) => r.revision_no, render: (r) => r.revision_no }, { label: "When", sortKey: "created_at", sortValue: (r) => r.created_at, render: (r) => <span>{formatDate(r.created_at)}<span className="block text-xs text-muted-foreground">{r.created_by_name}</span></span> },
              { label: "What", render: (r) => <span className="text-xs">{r.action === "short_close" ? "Short-closed: " : ""}{r.changes.map((c) => describeChange(c)).join("; ")}<span className="block text-muted-foreground">{r.reason}</span></span> },
              { label: "Value", align: "right", render: (r) => <span className="text-xs">{inr(r.total_before)} → <strong>{inr(r.total_after)}</strong></span> }]} />
          </DrawerSection>
        )}
        <Checks items={["For a 50-piece order with 20 available, reserve 20 and plan 30.", "Personalised item must carry an approved proof before production.", "Same website order ID cannot create a second ERP order."]} />
      </>}
      {amend && so && <AmendDialog so={so} onClose={() => setAmend(false)} onDone={refresh} />}
      {raisePo && so && <RaisePoDialog so={so} onClose={() => setRaisePo(false)} onDone={refresh} />}
      {moveOn && so && <MoveOnDialog so={so} onClose={() => setMoveOn(false)} onDone={refresh} />}
      {realloc && so && <ReallocateDialog so={so} onClose={() => setRealloc(false)} onDone={refresh} />}
      {payOpen && so && <OrderPaymentDialog so={so} onClose={() => setPayOpen(false)} onDone={refresh} />}
      {reconcileOpen && so && <ReconcileLegacyDialog so={so} onClose={() => setReconcileOpen(false)} onDone={refresh} />}
      {closeLine && so && <ReasonDialog title={`Short-close ${closeLine.item_name}${closeLine.size ? ` · ${closeLine.size}` : ""}`} submit="Close the rest" destructive={false}
        description={`${qty(closeLine.qty - closeLine.dispatched_qty, closeLine.uom)} still to ship will not be delivered: the line becomes the ${qty(closeLine.dispatched_qty, closeLine.uom)} delivered and its reservation is released.`}
        onClose={() => setCloseLine(null)} onSubmit={async (reason) => { const r = await api.post(`/sales-orders/${so.id}/lines/${closeLine.id}/short-close`, { reason }); refresh(); return r; }} />}
      {cancel && so && <CancelOrderDialog so={so} onClose={() => setCancel(false)} onDone={refresh} />}
      {jobChooser && so && (
        <Dialog open onOpenChange={(o) => !o && setJobChooser(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Choose work for {so.so_no}</DialogTitle>
              <DialogDescription>Choose the garment, pattern and fit for this work card.</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              {jobChooser.map((g) => (
                <div key={g.lines[0].so_line_id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                  <div>
                    <p className="font-medium text-sm">{g.item_name}</p>
                    <p className="text-xs text-muted-foreground">{g.pattern_name ?? "Default pattern"} · {FIT_LABEL[g.fit_type]} · {g.lines.map((l) => `${l.size ?? "SKU"}: ${l.qty}`).join(", ")}</p>
                  </div>
                  <Button size="sm" onClick={() => {
                    setJobChooser(null);
                    navigate("/production/work-orders", { state: { prefillWo: g } });
                  }}>Create work card</Button>
                </div>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </RecordDrawer>
  );
}

function describeChange(c: Revision["changes"][number]): string {
  const what = c.line ? `${c.line} ` : "";
  if (c.field === "added") return `${what}added (${c.to})`;
  if (c.field === "removed") return `${what}removed`;
  if (c.field === "short_closed") return `${what}${c.from} → ${c.to}`;
  if (c.field === "required_date") return `required by ${formatDate(String(c.from))} → ${formatDate(String(c.to))}`;
  const label = c.field === "discount_pct" ? "disc %" : c.field === "freight_charge" ? "freight" : c.field.replace(/_/g, " ");
  return `${what}${label} ${c.from ?? "—"} → ${c.to ?? "—"}`;
}

/** Credit position of the order's customer: held (waiting for an approval) or a warning shown to the user. */
function CreditBanner({ so }: { so: SoDetail }) {
  if (so.status === "credit_hold") {
    const ap = so.credit_approval;
    return (
      <div className="space-y-1 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-sm text-destructive">
        <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4" /> On credit hold — nothing is reserved or shipped until a credit override is approved.</p>
        {(so.credit?.reasons ?? []).map((r) => <p key={r} className="text-xs">• {r}</p>)}
        {so.hold_note && <p className="text-xs">{so.hold_note}</p>}
        <p className="text-xs">{ap ? <>Override request {ap.status === "pending_approval" ? "is waiting for a decision" : <>was {ap.status}{ap.decision_note ? `: ${ap.decision_note}` : ""}</>} — <Link className="underline" to="/settings/approvals">Approvals</Link>.</> : "Once the customer pays or the limit is raised, use Recheck credit."}</p>
      </div>
    );
  }
  if (so.credit && so.credit.level !== "ok" && !["cancelled", "dispatched", "delivered"].includes(so.status)) {
    return (
      <div className="rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-sm text-warning">
        <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4" /> Credit {so.credit.level === "block" ? "over the limit" : "warning"}{so.credit_overridden ? " — released by an approved override" : ""}</p>
        {so.credit.reasons.map((r) => <p key={r} className="text-xs">• {r}</p>)}
      </div>
    );
  }
  return null;
}

/** Discount exception banner when the order is held pending approval or had a rejected/approved exception. */
function DiscountApprovalBanner({ so }: { so: SoDetail }) {
  const ap = so.discount_approval;
  if (so.status !== "pending_approval" && !ap) return null;
  if (so.status === "pending_approval") {
    return (
      <div className="space-y-1 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-sm text-warning">
        <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4" /> Discount exception pending approval — reservations wait until a supervisor decides.</p>
        {so.discount_reason && <p className="text-xs">Reason: {so.discount_reason}</p>}
        {ap && <p className="text-xs">{ap.status === "pending_approval" ? "Approval request waiting in " : `Decision (${ap.status})${ap.decision_note ? `: ${ap.decision_note}` : ""} — see `}<Link className="underline" to="/settings/approvals">Approvals</Link>.</p>}
      </div>
    );
  }
  if (ap && ap.status === "approved") {
    return (
      <div className="rounded-lg border border-success/35 bg-success/5 px-3 py-2 text-xs text-success">
        Discount exception approved{ap.decision_note ? `: ${ap.decision_note}` : ""}.
      </div>
    );
  }
  return null;
}

/** Salespeople from the staff list (staff marked as salespeople). */
function SalespersonSelect({ value, onChange }: { value: number | null | undefined; onChange: (v: number | null) => void }) {
  const { data } = useFetch<{ id: number; label: string }[]>("/targets/subjects", { dimension: "salesperson" });
  return <NativeSelect value={value ?? ""} onChange={(v) => onChange(v ? Number(v) : null)} placeholder="None" options={[{ value: "", label: "None" }, ...(data ?? []).map((x) => ({ value: x.id, label: x.label }))]} />;
}

interface AmendLine extends Line { so_line_id: number | null; label: string; uom: string; dispatched: number }

/** Change a confirmed order: quantities (never below what has left), prices/discounts, lines added or dropped, freight, required date. */
function AmendDialog({ so, onClose, onDone }: { so: SoDetail; onClose: () => void; onDone: () => void }) {
  const [lines, setLines] = useState<AmendLine[]>(so.lines.map((l) => ({
    ...blankLine(), so_line_id: l.id, variant_id: l.variant_id, item_id: l.item_id, customizable: l.customizable, label: `${l.item_name}${l.size ? ` · ${l.size}` : ""}`, uom: l.uom,
    qty: String(l.qty), dispatched: l.dispatched_qty, rate: String(l.rate), rule_rate: l.rule_rate ?? null,
    discount_pct: String(l.discount_pct || ""), override_reason: l.override_reason ?? "", fulfilment: l.fulfilment ?? "", fit_type: l.fit_type ?? "standard", line_note: l.line_note ?? "", pattern_id: l.pattern_id,
    printed_name: l.printed_name ?? "", role_title: l.role_title ?? "", logo_ref: l.logo_ref ?? "", placement: l.placement ?? "", proof_approved: l.proof_approved,
  })));
  const [reason, setReason] = useState("");
  const [required, setRequired] = useState(so.required_date);
  const [discountAmount, setDiscountAmount] = useState(so.discount_amount ? String(so.discount_amount) : "");
  const [discountReason, setDiscountReason] = useState(so.discount_reason ?? "");
  const [freightCharge, setFreightCharge] = useState(so.freight_charge ? String(so.freight_charge) : "");
  const [freightTaxRate, setFreightTaxRate] = useState(so.freight_charge && so.freight_tax_rate != null ? String(so.freight_tax_rate) : "default");
  const options = useFetch<OrderOptions>("/sales-orders/options");
  const [notes, setNotes] = useState(so.notes ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (i: number, patch: Partial<AmendLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const hasDisc = Number(discountAmount || 0) > 0 || lines.some((l) => Number(l.discount_pct || 0) > 0);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Amend ${so.so_no}`} confirmSubmit={{ title: (`Amend ${so.so_no}`) + "?", body: "This saves a new revision and updates quantities, pricing and stock reservations.", confirmLabel: "Save revision" }} size="xl" submitLabel="Save revision" onFieldErrors={setErrors}
      description="Quantities cannot go below what has been dispatched. Reservations follow the change. The order keeps a record of every revision."
      onSubmit={async ({ confirmed }) => {
        const r = await api.post<{ credit_warning?: string | null; discount_hold?: boolean }>(`/sales-orders/${so.id}/amend`, {
          reason,
          version: so.version,
          required_date: required !== so.required_date ? required : undefined,
          notes: notes !== (so.notes ?? "") ? notes : undefined,
          discount_amount: discountAmount === "" ? 0 : Number(discountAmount),
          discount_reason: hasDisc ? (discountReason || null) : null,
          freight_charge: freightCharge === "" ? 0 : Number(freightCharge),
          freight_tax_rate: freightTaxRate === "default" ? options.data?.freight_tax_rate ?? null : Number(freightTaxRate),
          accept_date: confirmed || undefined,
          lines: lines.filter((l) => l.so_line_id || l.variant_id).map((l) => ({
            ...(l.so_line_id ? { so_line_id: l.so_line_id } : { variant_id: l.variant_id }),
            qty: l.qty,
            rate: l.rate === "" ? null : l.rate,
            discount_pct: l.discount_pct === "" ? 0 : Number(l.discount_pct),
            override_reason: l.override_reason || null,
            fulfilment: l.fulfilment || null,
            fit_type: l.fit_type || "standard",
            line_note: l.line_note || null,
            pattern_id: l.pattern_id,
            ...(l.customizable ? { printed_name: l.printed_name || null, role_title: l.role_title || null, logo_ref: l.logo_ref || null, placement: l.placement || null, proof_approved: l.proof_approved } : {}),
          })),
        });
        if (r.data.discount_hold) toast.warning("Amended order is waiting for discount exception approval.", { duration: 10000 });
        else if (r.data.credit_warning) toast.warning(r.data.credit_warning, { duration: 10000 });
        onDone();
        return r;
      }}>
      {errors.lines && <p className="rounded border border-destructive/35 bg-destructive/10 px-3 py-2 text-sm text-destructive">{errors.lines}</p>}
      <div className="space-y-3">
        {lines.map((l, i) => (
          <div key={l.so_line_id ?? `new-${i}`} className="space-y-2 rounded-lg border p-2.5">
            <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-[1fr_8.5rem_8rem_6.5rem_auto]">
              {l.so_line_id ? <span className="text-sm">{l.label}{l.dispatched > 0 && <span className="block text-xs text-muted-foreground">{qty(l.dispatched, l.uom)} dispatched</span>}</span>
                : <VariantPicker aria-label="Item" value={l.variant_id} selectedLabel={l.label} locationId={so.fulfil_location_id} channel={CHANNEL_PRICE[so.channel]} schoolId={so.school_id} partyId={so.party_id}
                    onChange={(v: VariantHit | null) => set(i, { variant_id: v?.id ?? null, item_id: v?.item_id, customizable: v?.customizable, pattern_id: null, label: v?.label ?? "", uom: v?.uom ?? "pc", rule_rate: v?.price?.rate ?? null, rate: v?.price ? String(v.price.rate) : "" })} />}
              <NumberStepper aria-label={`Qty${l.label ? ` — ${l.label}` : ""}`} uom={l.uom} min={l.dispatched} value={l.qty} onChange={(v) => set(i, { qty: v })} />
              <MoneyInput aria-label={`Rate${l.label ? ` — ${l.label}` : ""}`} value={l.rate} onChange={(v) => set(i, { rate: v })} disabled={l.dispatched > 0} />
              <PercentInput aria-label={`Disc %${l.label ? ` — ${l.label}` : ""}`} value={l.discount_pct} onChange={(v) => set(i, { discount_pct: v })} disabled={l.dispatched > 0} />
              <Button data-form-edit="" type="button" size="icon" variant="destructiveOutline" className="h-9 w-9" aria-label="Remove line" disabled={l.dispatched > 0} title={l.dispatched > 0 ? "Already dispatched — short-close the rest instead" : "Remove"}
                onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
              {l.rule_rate !== null && l.rule_rate !== undefined && l.rate !== "" && Number(l.rate) !== l.rule_rate && (
                <Input className="h-8 text-xs sm:col-span-2" aria-label="Override reason" placeholder={`Rate override reason (rule ${inr(l.rule_rate)})`} value={l.override_reason} onChange={(e) => set(i, { override_reason: e.target.value })} />
              )}
              <NativeSelect aria-label="Method" value={l.fulfilment ?? ""} disabled={l.dispatched > 0} onChange={(v) => set(i, { fulfilment: v as Method | "" })} placeholder="Method: default" options={METHODS} />
              <NativeSelect aria-label="Fit" value={l.fit_type ?? "standard"} disabled={l.dispatched > 0} onChange={(v) => set(i, { fit_type: (v || "standard") as Fit })} options={[{ value: "standard", label: "Standard" }, { value: "alteration", label: "Alteration" }, { value: "custom", label: "Custom" }]} />
              <Input className="h-9 text-xs" aria-label="Line note" placeholder="Line note" disabled={l.dispatched > 0} value={l.line_note ?? ""} onChange={(e) => set(i, { line_note: e.target.value })} />
              {l.item_id && (l.pattern_id || l.fulfilment === "make" || (l.fit_type && l.fit_type !== "standard")) && <OrderPatternSelect itemId={l.item_id} schoolId={so.school_id} value={l.pattern_id} disabled={l.dispatched > 0} onChange={(v) => set(i, { pattern_id: v })} />}
            </div>
            {l.customizable && l.dispatched === 0 && <PersonalisationFields line={l} update={(v) => set(i, v)} />}
            {Object.entries(errors).filter(([key]) => key.startsWith(`lines.${i}.`)).map(([key, msg]) => <p key={key} role="alert" className="text-xs text-destructive">{msg}</p>)}
          </div>
        ))}
        <Button data-form-edit="" type="button" size="sm" variant="outline" onClick={() => setLines([...lines, { ...blankLine(), so_line_id: null, label: "", uom: "pc", dispatched: 0 }])}><Plus className="h-4 w-4" /> Add item</Button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <Field label="Freight" error={errors.freight_charge}><MoneyInput value={freightCharge} onChange={setFreightCharge} /></Field>
        <Field label="Freight GST %"><NativeSelect value={freightTaxRate} onChange={setFreightTaxRate} options={freightChoices(options.data?.freight_tax_rate ?? 18, freightTaxRate)} /></Field>
        <Field label="Order discount" error={errors.discount_amount}><MoneyInput value={discountAmount} onChange={setDiscountAmount} /></Field>
        <Field label="Required by" error={errors.required_date}><DateInput value={required} onChange={setRequired} presets={["today", "+7", "+30"]} /></Field>
      </div>
      {hasDisc && (
        <Field label="Discount reason" error={errors.discount_reason}><Input value={discountReason} onChange={(e) => setDiscountReason(e.target.value)} placeholder="Why the discount applies" /></Field>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Reason for the change" required error={errors.reason}><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Customer added 20 pieces of size 32" /></Field>
        <Field label="Order notes"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
    </FormDialog>
  );
}

/** Take a payment or advance directly on this sales order (POST /sales-orders/{id}/payments). */
function OrderPaymentDialog({ so, onClose, onDone }: { so: SoDetail; onClose: () => void; onDone: () => void }) {
  const [loc, setLoc] = useState<number | null>(so.fulfil_location_id);
  const [method, setMethod] = useState("upi");
  const [amount, setAmount] = useState(String(so.money?.balance ?? so.total));
  const [date, setDate] = useState(todayIso());
  const [ref, setRef] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Record payment — ${so.so_no}`} size="md" submitLabel="Record payment"
      description={`Balance due: ${inr(so.money?.balance ?? so.total)}`}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/sales-orders/${so.id}/payments`, {
          location_id: loc, method, amount: Number(amount), payment_date: date, reference: ref || null,
        }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Amount" required><MoneyInput value={amount} onChange={setAmount} max={so.money?.balance ?? so.total} autoFocus /></Field>
        <Field label="Mode" required><SegmentedControl ariaLabel="Mode" value={method} onChange={setMethod} options={PAYMENT_METHODS} /></Field>
        <Field label="Received at" required><LocationSelect value={loc} onChange={setLoc} types={["shop", "stall", "school", "warehouse"]} mine /></Field>
        <Field label="Date" required><DateInput value={date} onChange={setDate} presets={["today", "yesterday"]} /></Field>
      </div>
      <Field label="Reference" required={method !== "cash"} hint={method !== "cash" ? "Required for UPI, card or bank" : "Optional receipt note"}>
        <Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="UPI / card / bank ref" />
      </Field>
    </FormDialog>
  );
}

/** Reconcile an older advance_amount row to a verified payment ledger receipt. */
function ReconcileLegacyDialog({ so, onClose, onDone }: { so: SoDetail; onClose: () => void; onDone: () => void }) {
  const unrec = so.money?.legacy_advance_unreconciled ?? 0;
  const [loc, setLoc] = useState<number | null>(so.fulfil_location_id);
  const [method, setMethod] = useState("cash");
  const [date, setDate] = useState(so.order_date);
  const [ref, setRef] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Record old advance — ${so.so_no}`} size="sm" submitLabel="Record advance"
      disabled={!loc || !ref.trim()}
      description={`Makes a payment entry for the ${inr(unrec)} advance already noted on this order.`}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post("/payments", {
          direction: "in", party_id: so.party_id, payment_date: date, amount: unrec, method, reference: ref.trim(), location_id: loc, legacy_order_id: so.id,
        }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Mode" required className="sm:col-span-2"><SegmentedControl ariaLabel="Mode" value={method} onChange={setMethod} options={PAYMENT_METHODS} /></Field>
        <Field label="Received at" required><LocationSelect value={loc} onChange={setLoc} types={["shop", "stall", "school", "warehouse"]} mine /></Field>
        <Field label="Original receipt date" required><DateInput value={date} onChange={setDate} /></Field>
        <Field label="Original receipt ref" required><Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Receipt # / UPI ref" autoFocus /></Field>
      </div>
    </FormDialog>
  );
}

interface CancelPreview {
  has_dependents: boolean;
  work_orders: { active: { id: number; wo_no: string; status: string }[]; open: { id: number; wo_no: string; status: string }[]; completed: { id: number; wo_no: string; status: string }[] };
  purchase_orders: { open: { id: number; po_no: string; status: string; other_lines: number }[]; received: { id: number; po_no: string }[] };
  stitch_jobs: { to_do: { id: number; job_no: string }[]; sent_out_or_stitched: { id: number; job_no: string; batch_no: string | null }[]; checked: { id: number; job_no: string }[] };
  measurements_count: number;
  advances: { unallocated_order_payments: number; order_payments_count: number; student_deposit: number; legacy_advance: number };
}

/** Cancel order with linked dependents preview & explicit reconciliation (GA3-04). */
function CancelOrderDialog({ so, onClose, onDone }: { so: SoDetail; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth();
  const preview = useFetch<CancelPreview>(`/sales-orders/${so.id}/cancel-preview`);
  const [reason, setReason] = useState("");
  const [woAction, setWoAction] = useState<"cancel_open" | "keep">(can("production.manage") ? "cancel_open" : "keep");
  const [poAction, setPoAction] = useState<"cancel_draft" | "unlink" | "keep">("unlink");
  const [stitchAction, setStitchAction] = useState<"cancel_todo" | "keep">("cancel_todo");
  const [advanceAction, setAdvanceAction] = useState<"refund_task" | "keep_credit">("refund_task");
  const p = preview.data;
  const hasWos = !!(p && (p.work_orders.active.length || p.work_orders.open.length));
  const hasPos = !!(p && p.purchase_orders.open.length);
  const hasSentStitches = !!(p && p.stitch_jobs.sent_out_or_stitched.length);
  const hasTodoStitches = !!(p && p.stitch_jobs.to_do.length);
  const hasAdv = !!(p && (p.advances.unallocated_order_payments > 0.004 || p.advances.student_deposit > 0.004));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Cancel ${so.so_no}`} submitLabel="Cancel order" destructive
      disabled={!reason.trim() || !p || preview.loading}
      description="Review the linked work and advances before releasing this order's reservations."
      onSubmit={async () => {
        const r = await api.post(`/sales-orders/${so.id}/cancel`, {
          reason,
          ...(hasWos ? { work_order_action: woAction } : {}),
          ...(hasPos ? { po_action: poAction } : {}),
          ...(hasSentStitches || hasTodoStitches ? { stitch_action: hasSentStitches ? "keep" : stitchAction } : {}),
          ...(hasAdv ? { advance_action: advanceAction } : {}),
        });
        onDone();
        return r;
      }}>
      {preview.loading && <p className="text-xs text-muted-foreground">Checking linked work cards, purchase orders and advances…</p>}
      {preview.error && <p role="alert" className="text-sm text-destructive">{preview.error}</p>}
      {p && p.measurements_count > 0 && (
        <p className="rounded border bg-muted/30 px-3 py-2 text-xs">{p.measurements_count} measurements stay on the student. They no longer belong to this order.</p>
      )}
      {hasWos && p && (
        <Field label={`Work cards (${p.work_orders.active.length} active, ${p.work_orders.open.length} open)`}
          hint={p.work_orders.active.length > 0 ? `Work has started on ${p.work_orders.active.map((w) => w.wo_no).join(", ")}. A production manager must allow this.` : undefined}>
          <ChoiceChips value={woAction} onChange={(v) => setWoAction(v as typeof woAction)}
            options={[...(can("production.manage") ? [{ value: "cancel_open", label: "Cancel open cards, free the started ones" }] : []), { value: "keep", label: "Keep the cards for stock" }]} />
        </Field>
      )}
      {hasPos && p && (
        <Field label={`Open purchase orders (${p.purchase_orders.open.map((x) => x.po_no).join(", ")})`}>
          <ChoiceChips value={poAction} onChange={(v) => setPoAction(v as typeof poAction)}
            options={[...(can("purchase.manage") ? [{ value: "cancel_draft", label: "Cancel drafts, free the rest" }] : []), { value: "unlink", label: "Keep them for stock" }, { value: "keep", label: "Leave as they are" }]} />
        </Field>
      )}
      {hasSentStitches && p && (
        <p className="rounded border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning">
          Dhobi marking jobs ({p.stitch_jobs.sent_out_or_stitched.map((s) => s.job_no).join(", ")}) are already sent out. They stay in their dhobi batch.
        </p>
      )}
      {hasTodoStitches && !hasSentStitches && p && (
        <Field label={`To-do marking jobs (${p.stitch_jobs.to_do.length})`}>
          <ChoiceChips value={stitchAction} onChange={(v) => setStitchAction(v as typeof stitchAction)}
            options={[{ value: "cancel_todo", label: "Cancel to-do marking" }, { value: "keep", label: "Keep marking jobs" }]} />
        </Field>
      )}
      {hasAdv && p && (
        <Field label={`Advances held (${inr(p.advances.unallocated_order_payments + p.advances.student_deposit)})`}>
          <ChoiceChips value={advanceAction} onChange={(v) => setAdvanceAction(v as typeof advanceAction)}
            options={[{ value: "refund_task", label: "Ask accounts to refund" }, { value: "keep_credit", label: "Keep as customer credit" }]} />
        </Field>
      )}
      <Field label="Reason" required><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Customer cancelled / school postponed" autoFocus /></Field>
    </FormDialog>
  );
}

interface BackorderRow { id?: number; line_id: number; so_id: number; so_no: string; status: string; order_date: string; required_date: string; customer_name: string; school_name: string | null; location_name: string; variant_sku: string; size: string | null; item_name: string; uom: string; qty: number; dispatched_qty: number; reserved_qty: number; pending_qty: number; short_qty: number; free_now: number; age_days: number; days_late: number; can_ship_now: number }

/** Every order line still to ship, oldest first, with what can go now and what is short. */
function Backorders({ onOpen }: { onOpen: (id: number) => void }) {
  const list = useServerList<BackorderRow, CountsSummary>(listFetcher("/sales-orders/backorders"), { defaultSort: "age", defaultDir: "asc" });
  const columns: Column<BackorderRow>[] = [
    { key: "so", label: "Order", sortKey: "so_no", render: (r) => <div data-list-cell=""><p><strong>{r.so_no}</strong></p></div> },
    { key: "age", minor: true, label: "Order date", sortKey: "age", render: (r) => <span>{formatDate(r.order_date)}<span className="block text-xs text-muted-foreground">{days(r.age_days)} old</span></span> },
    { key: "customer", label: "Customer", sortKey: "customer", render: (r) => <span>{r.customer_name}{r.school_name && r.school_name !== r.customer_name ? <span className="block text-xs text-muted-foreground">{r.school_name}</span> : null}</span> },
    { key: "item", label: "Item", sortKey: "item", render: (r) => <span>{r.item_name}{r.size ? ` · ${r.size}` : ""}<span className="block font-mono text-xs text-muted-foreground">{r.variant_sku}</span></span> },
    { key: "pending", label: "To ship", sortKey: "pending", align: "right", render: (r) => <span className="font-semibold">{qty(r.pending_qty, r.uom)}<span className="block text-xs font-normal text-muted-foreground">of {qty(r.qty, r.uom)}</span></span> },
    { key: "now", label: "Can ship now", align: "right", render: (r) => (r.can_ship_now > 0 ? <span className="text-success">{qty(r.can_ship_now, r.uom)}</span> : "-") },
    { key: "short", label: "Short", align: "right", render: (r) => <span>{r.short_qty > 0 ? <strong className="text-destructive">{qty(r.short_qty, r.uom)}</strong> : "—"}<span className="block text-xs text-muted-foreground">{qty(r.free_now, r.uom)} free</span></span> },
    { key: "required", label: "Required", sortKey: "required", render: (r) => <span className={r.days_late > 0 ? "font-semibold text-destructive" : ""}>{formatDate(r.required_date)}{r.days_late > 0 && <span className="block text-xs">{days(r.days_late)} late</span>}</span> },
  ];
  return <ListShell list={list} columns={columns} searchPlaceholder="Search order, customer or item…" onRowClick={(r) => onOpen(r.so_id)} itemLabel="lines" rowClassName={(r) => (r.days_late > 0 ? "bg-destructive/5" : undefined)} />;
}

/** A draft PO for the order's bought lines (requiremt2.md 6.3 §6): each PO line linked to its order line. */
const RES_EVENT: Record<string, string> = { allocated: "Reserved by priority", expired: "Released — reservation expired", reallocated_from: "Given to another order", reallocated_to: "Taken from another order" };

/** Each quantity is kept even if a direct dispatch skips a preparation step. */
function orderStages(so: SoDetail): Step[] {
  const goods = new Map(so.pipeline?.goods?.map((stage) => [stage.key, stage.qty]));
  const ordered = goods.get("ordered") ?? so.lines.reduce((total, line) => total + line.qty, 0);
  const handed = goods.get("handed") ?? so.lines.reduce((total, line) => total + line.dispatched_qty, 0);
  const reserved = goods.get("reserved") ?? handed + so.lines.reduce((total, line) => total + line.reserved_qty, 0);
  const packed = goods.get("packed") ?? 0;
  const prepared = goods.get("prepared") ?? 0;
  const atPoint = goods.get("at_point") ?? 0;
  const delivered = so.status === "delivered";
  const parcel = so.dispatches.some((d) => d.status === "packed");
  const hasShipped = so.dispatches.some((d) => d.status === "in_transit" || d.status === "delivered");
  const units = [...new Set(so.lines.map((line) => line.uom))];
  const amount = (n: number) => qty(n, units.length === 1 ? units[0] : null);
  const all = (n: number) => ordered > 0 && n >= ordered - 0.0005;
  const stages = [
    { key: "ordered", title: "Ordered", complete: true, detail: amount(ordered) },
    { key: "reserved", title: "Reserved", complete: all(reserved), detail: amount(reserved) },
    { key: "prepared", title: "Prepared", complete: all(prepared), detail: amount(prepared) },
    // Goods handed over at once were never entered as packed: the step is behind them all the same.
    { key: "packed", title: "Packed", complete: all(packed) || (all(handed) && (parcel || hasShipped)), detail: amount(Math.max(packed, all(handed) ? handed : 0)) },
    ...(so.collect_location_id || atPoint > 0
      ? [{ key: "at_point", title: "At collection point", complete: all(atPoint), detail: amount(atPoint) }]
      : []),
    { key: "handed", title: so.collect_location_id ? "Handed over" : "Dispatched", complete: all(handed) && (Boolean(so.collect_location_id) || !parcel), detail: amount(handed) },
    ...(!so.collect_location_id ? [{ key: "delivered", title: "Delivered", complete: delivered, detail: "" }] : []),
  ];
  const current = so.status === "draft" ? 0 : stages.map((stage, i) => stage.complete ? i : -1).reduce((last, i) => Math.max(last, i), 0) + 1;
  return stages.map(({ key, title, complete, detail }, i): Step => ({
    key,
    title,
    detail,
    state: so.status === "cancelled" && i === Math.min(current, stages.length - 1) ? "stopped"
      : i === current ? "current"
      : i < current && !complete ? "skipped"
      : i < current ? "done" : "todo",
  }));
}

/** Pieces moved on a stage: prepared (labelled, stitched) → packed → at the collection point. A minus corrects. */
function MoveOnDialog({ so, onClose, onDone }: { so: SoDetail; onClose: () => void; onDone: () => void }) {
  const [stage, setStage] = useState<"prepared" | "packed" | "at_point">("prepared");
  const [qtys, setQtys] = useState<Record<number, string>>({});
  const [note, setNote] = useState("");
  const reloadOnClose = useRef(false);
  const cur = (l: SoLine) => (stage === "prepared" ? l.prepared_qty ?? 0 : stage === "packed" ? l.packed_qty ?? 0 : l.at_point_qty ?? 0);
  const blocked = (l: SoLine) => (l.sent_out_jobs ?? 0) > 0 ? "Out for dhobi marking"
    : (l.open_stitch_jobs ?? 0) > 0 ? "Dhobi marking needs checking"
      : (l.printed_name || l.logo_ref) && !l.proof_approved ? "Proof needs approval" : null;
  const canMove = (l: SoLine) => {
    if (blocked(l)) return 0;
    const stock = Math.min(l.qty, l.reserved_qty + l.dispatched_qty, l.needs_marking ? l.checked_stitch_qty ?? 0 : Infinity);
    const cap = stage === "prepared" ? stock : Math.min(stock, stage === "packed" ? l.prepared_qty ?? 0 : l.packed_qty ?? 0);
    return Math.max(0, Math.round((cap - cur(l)) * 1000) / 1000);
  };
  return (
    <FormDialog open onOpenChange={(open) => {
      if (open) return;
      onClose();
      if (reloadOnClose.current) onDone();
    }} title={`Move on — ${so.so_no}`} confirmSubmit={{ title: (`Move on — ${so.so_no}`) + "?", body: "This advances the order and records the entered completed quantities.", confirmLabel: "Save" }} size="lg" submitLabel="Save"
      onSubmit={async ({ idempotencyKey }) => {
        try {
          const r = await api.post(`/sales-orders/${so.id}/progress`, { stage, note: note || null, lines: Object.entries(qtys).filter(([, q]) => Number(q)).map(([id, q]) => ({ line_id: Number(id), qty: Number(q) })) }, { idempotencyKey });
          reloadOnClose.current = false;
          onDone();
          return r;
        } catch (e) {
          if (isApiError(e) && e.code === "business_rule") reloadOnClose.current = true;
          throw e;
        }
      }}>
      <Field label="Stage">
        <ChoiceChips value={stage} onChange={(v) => { setStage(v as typeof stage); setQtys({}); }} options={[{ value: "prepared", label: "Prepared (labelled / stitched)" }, { value: "packed", label: "Packed" }, { value: "at_point", label: "At the collection point" }]} />
      </Field>
      <MiniTable rows={so.lines} columns={[
        { label: "Item", render: (l) => <span>{l.item_name}{l.size ? ` · ${l.size}` : ""}{blocked(l) && <span className="block text-xs text-muted-foreground">{blocked(l)}</span>}</span> },
        { label: "Can move", align: "right", render: (l) => qty(canMove(l), l.uom) }, { label: "Done", align: "right", render: (l) => qty(cur(l), l.uom) },
        { label: "Now", width: "w-36", align: "right", render: (l) => <NumberStepper uom={l.uom} allowNegative placeholder="0" value={qtys[l.id] ?? ""} onChange={(v) => setQtys({ ...qtys, [l.id]: v })} /> },
        { label: "", render: (l) => (canMove(l) > 0 ? <Button data-form-edit="" type="button" size="sm" variant="outline" onClick={() => setQtys({ ...qtys, [l.id]: String(canMove(l)) })}>All</Button> : null) },
      ]} />
      <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Labelled at the stockroom" /></Field>
    </FormDialog>
  );
}

/** Reserved stock taken from a later order for this one — with a reason, by someone allowed to (brief v2 S4). */
function ReallocateDialog({ so, onClose, onDone }: { so: SoDetail; onClose: () => void; onDone: () => void }) {
  const short = so.lines.filter((l) => l.short_qty > 0);
  const [variant, setVariant] = useState<number | null>(short[0]?.variant_id ?? null);
  const holders = useFetch<{ id: number; so_no: string; customer_name: string; required_date: string }[]>(variant ? "/sales-orders" : null, { holding_variant_id: variant ?? undefined, per_page: 50 });
  const [from, setFrom] = useState("");
  const [n, setN] = useState("");
  const [reason, setReason] = useState("");
  const line = short.find((l) => l.variant_id === variant);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Take reserved stock for ${so.so_no}`} confirmSubmit={{ title: (`Take reserved stock for ${so.so_no}`) + "?", body: "The entered stock reservation will move from the other order to this order.", confirmLabel: "Move it" }} size="md" submitLabel="Move it" disabled={!variant || !from || !(Number(n) > 0) || !reason.trim()}
      description="The stock stays where it is; only which order it is held for changes. Both orders and the reason are logged."
      onSubmit={async ({ idempotencyKey }) => { const r = await api.post(`/sales-orders/${so.id}/reallocate`, { from_so_id: Number(from), variant_id: variant, qty: Number(n), reason }, { idempotencyKey }); onDone(); return r; }}>
      <Field label="Item" required><NativeSelect value={variant ?? ""} onChange={(v) => { setVariant(v ? Number(v) : null); setFrom(""); }} options={short.map((l) => ({ value: l.variant_id, label: `${l.item_name}${l.size ? ` · ${l.size}` : ""} — short ${l.short_qty}` }))} /></Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="From order" required hint="Orders holding this item at the same location">
          <NativeSelect value={from} disabled={!variant} onChange={setFrom} placeholder={variant ? "Choose the order" : "Choose an item first"} options={(holders.data ?? []).filter((x) => x.id !== so.id).map((x) => ({ value: x.id, label: `${x.so_no} · ${x.customer_name} · needed ${formatDate(x.required_date)}` }))} />
        </Field>
        <Field label="How many" required hint={line ? `This order is short ${line.short_qty}` : undefined}><NumberStepper uom={line?.uom} min={0} value={n} onChange={setN} /></Field>
      </div>
      <Field label="Reason" required><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Needed first for the school opening" /></Field>
    </FormDialog>
  );
}

function RaisePoDialog({ so, onClose, onDone }: { so: SoDetail; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth();
  const lines = so.tracking.filter((l) => (l.fulfilment === "buy" || l.fulfilment === "buy_process") && l.po_qty < l.pending_qty);
  const [supplier, setSupplier] = useState<number | null>(null);
  const [draftPo, setDraftPo] = useState("");
  const [rows, setRows] = useState(lines.map((l) => ({ id: l.id, label: l.label, uom: so.lines.find((x) => x.id === l.id)?.uom, qty: String(Math.max(0, l.pending_qty - l.po_qty)), rate: "" })));
  const [expected, setExpected] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Purchase for ${so.so_no}`} size="lg" submitLabel={draftPo ? "Add to this purchase order" : "Make draft purchase order"} disabled={!supplier || !rows.some((r) => Number(r.qty) > 0)}
      description="With no rate typed, the supplier's last rate or best quote is used. Purchase places the draft."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/sales-orders/${so.id}/purchase`, { supplier_id: supplier, po_id: draftPo ? Number(draftPo) : undefined, expected_date: draftPo ? null : expected || null, lines: rows.filter((x) => Number(x.qty) > 0).map((x) => ({ so_line_id: x.id, qty: Number(x.qty), rate: x.rate === "" ? null : Number(x.rate) })) }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Supplier" required><PartyPicker role="supplier" value={supplier} onChange={(p) => { setSupplier(p?.id ?? null); setDraftPo(""); }} placeholder="Search supplier…" /></Field>
        {can("purchase.manage") && can("purchase.view") && <Field label="Purchase order" hint="Drafts for this supplier at the order's delivery location">
          <PagedRecordCombobox<{ id: number; po_no: string; expected_date: string }>
            path={supplier ? "/purchase-orders" : null} params={{ status: "draft", supplier_id: supplier, location_id: so.fulfil_location_id }}
            value={draftPo} onChange={setDraftPo} disabled={!supplier} placeholder={supplier ? "New draft" : "Choose a supplier first"}
            emptyOption={supplier ? { value: "", label: "New draft" } : undefined}
            toOption={(po) => ({ value: String(po.id), label: po.po_no, meta: `Expected ${formatDate(po.expected_date)}` })} />
        </Field>}
        {!draftPo && <Field label="Expected by"><DateInput value={expected} onChange={setExpected} presets={["today", "+7", "+30"]} /></Field>}
      </div>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={r.id} className="grid grid-cols-[1fr_9.5rem_9rem] items-center gap-2">
            <span className="text-sm">{r.label}</span>
            <NumberStepper aria-label={`Qty — ${r.label}`} uom={r.uom} min={0} value={r.qty} onChange={(v) => setRows(rows.map((x, j) => (j === i ? { ...x, qty: v } : x)))} />
            <MoneyInput aria-label={`Rate — ${r.label}`} placeholder="Last rate" value={r.rate} onChange={(v) => setRows(rows.map((x, j) => (j === i ? { ...x, rate: v } : x)))} />
          </div>
        ))}
      </div>
    </FormDialog>
  );
}
