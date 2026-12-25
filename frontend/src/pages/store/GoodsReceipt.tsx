import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { CalendarDays, ClipboardPaste, FileText, PackageCheck, Plus, Truck, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { DrawerSection, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordPicker } from "@/components/erp/Pickers";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DateInput, DateRangeInput, FieldGroup, NumberStepper } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason } from "@/lib/confirm";
import { formatDate, formatQty, todayIso } from "@/lib/format";
import type { GoodsReceipt, GoodsReceiptDetail } from "@/types/mptv/goodsReceipts";
import type { PurchaseRequest, PurchaseRequestDetail, PurchaseRequestItem } from "@/types/mptv/purchases";

type Row = GoodsReceipt & { po_number?: string | null; vendor_name?: string | null };
const fetchReceipts = listFetcher<Row>("/admin/mptv-goods-receipts");

export default function GoodsReceipts() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchReceipts, { defaultSort: "received_on", defaultDir: "desc", filterKeys: ["vendor_id", "from", "to"], byService: false });
  return (
    <Screen code="SR-08" title="Goods receipt" description="Every delivery against a purchase order. Receiving adds the goods to the stock; ONTs and routers are saved one by one with their MAC."
      actions={<>{canEdit("goods_receipt") && <Button asChild><Link to="/goods-receipt/new"><Plus className="h-4 w-4" /> Receive goods</Link></Button>}<ListExport list={list} spec={{ key: "goods-receipts", title: "Goods receipts", columns: [["no", "Receipt", (g) => g.grn_number], ["date", "Date", (g) => formatDate(g.received_on)], ["order", "Order", (g) => g.po_number], ["supplier", "Supplier", (g) => g.vendor_name], ["bill", "Supplier's bill", (g) => g.supplier_bill_no], ["by", "Received by", (g) => g.received_by_name]] }} /></>}>
      <ListShell list={list} rowHref={(g) => `/goods-receipt/${g.id}`} searchPlaceholder="Receipt, order, supplier or bill…" itemLabel="receipts" empty="No goods received yet" rowLabel={(g) => g.grn_number}
        mainFilter={<RecordPicker kind="supplier" value={list.filters.vendor_id} clearLabel="All suppliers" create={false} aria-label="Supplier" onChange={(o) => list.setFilter("vendor_id", o?.value ?? "")} />}
        moreFilters={<DateRangeInput from={list.filters.from} to={list.filters.to} onChange={(from, to) => list.setFilters({ from, to })} />}
        columns={[
          { key: "no", label: "Receipt", sortKey: "grn_number", render: (g) => <><span className="font-medium text-foreground">{g.grn_number}</span><small className="block text-xs text-muted-foreground">{g.line_count} item{g.line_count === 1 ? "" : "s"}</small></> },
          { key: "date", label: "Received on", sortKey: "received_on", render: (g) => formatDate(g.received_on) }, { key: "order", label: "Order", render: (g) => g.po_number ?? g.pr_number ?? "—" }, { key: "supplier", label: "Supplier", render: (g) => g.vendor_name ?? "—" },
          { key: "bill", label: "Supplier's bill", minor: true, render: (g) => g.supplier_bill_no || "—" }, { key: "by", label: "Received by", minor: true, render: (g) => g.received_by_name ?? "Owner" }, { key: "status", label: "Status", render: (g) => <StatusBadge value={g.status} /> },
        ]} />
    </Screen>
  );
}

const hex = (s: string) => s.toUpperCase().replace(/[^0-9A-F]/g, "");
/** The MACs in a pasted list or a scanned box label: 12 letters and numbers each, however they are written. */
export const macsIn = (text: string): string[] => [...new Set((text.match(/(?:[0-9A-Fa-f]{2}[:\-. ]?){5}[0-9A-Fa-f]{2}/g) ?? []).map(hex).filter((m) => m.length === 12).map((m) => m.match(/../g)!.join(":")))];

interface LineForm { item: PurchaseRequestItem; quantity: string; make: string; macs: string }

/** Receive goods: /goods-receipt/new?order=12. ONTs and routers ask for one MAC each; they can be pasted or scanned one after another. */
export function GoodsReceiptForm() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const orderId = Number(params.get("order")) || null;
  const orders = useFetch<PurchaseRequest[]>("/admin/mptv-purchase-orders", { per_page: 100, sort: "created", dir: "desc" });
  const { data: order, error } = useRecord<PurchaseRequestDetail>("/admin/mptv-purchase-orders", orderId);
  const [lines, setLines] = useState<LineForm[]>([]);
  const [head, setHead] = useState({ received_on: todayIso(), supplier_bill_no: "", notes: "" });
  useEffect(() => { if (order) { setLines(order.items.filter((i) => (i.outstanding ?? i.quantity) > 0).map((item) => ({ item, quantity: String(item.outstanding ?? item.quantity), make: "", macs: "" }))); setHead((h) => ({ ...h, supplier_bill_no: order.bill_no || h.supplier_bill_no })); } }, [order]);
  const set = (i: number, p: Partial<LineForm>) => setLines((all) => all.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const waiting = (orders.data ?? []).filter((o) => ["approved", "partially_received"].includes(o.status));
  const total = lines.reduce((n, l) => n + (Number(l.quantity) || 0), 0);
  return (
    <FormPage title="Receive goods" icon={PackageCheck} backTo={orderId ? `/inventory/purchases/${orderId}` : "/goods-receipt"} backLabel={order?.po_number ?? "Goods receipt"} submitLabel="Save receipt" onCancel={() => navigate(orderId ? `/inventory/purchases/${orderId}` : "/goods-receipt")} disabled={!order || !lines.length}
      onSubmit={async ({ idempotencyKey }) => {
        const body = { purchase_request_id: orderId, ...head, lines: lines.filter((l) => Number(l.quantity) > 0).map((l) => {
          const serial = l.item.is_serialised || l.item.item_kind === "machine"; const macs = macsIn(l.macs);
          if (serial && macs.length !== Number(l.quantity)) throw new Error(`${l.item.product_name}: ${l.quantity} received, but ${macs.length} MAC${macs.length === 1 ? "" : "s"} entered`);
          return { item_id: l.item.id, quantity: Number(l.quantity), units: serial ? macs.map((mac) => ({ mac, serial_no: mac, make: l.make })) : undefined };
        }) };
        const r = await api.post<GoodsReceiptDetail>("/admin/mptv-goods-receipts", body, { idempotencyKey });
        setTimeout(() => navigate(`/goods-receipt/${r.data.id}`, { replace: true }), 0);
        return r;
      }}
      summary={<FormSummary rows={[{ label: "Order", value: order?.po_number ?? "—" }, { label: "Supplier", value: order?.vendor_name ?? "—" }, { label: "Quantity now", value: formatQty(total), strong: true }]} />}>
      <FieldGroup title="Order and date">
        <Field label="Purchase order" required className="sm:col-span-2" hint={error ?? (orders.data && !waiting.length ? "No order is waiting for goods" : undefined)}><NativeSelect value={orderId ?? ""} placeholder="Choose an order" onChange={(v) => setParams(v ? { order: v } : {}, { replace: true })} options={[...waiting, ...(order && !waiting.some((o) => o.id === order.id) ? [order] : [])].map((o) => ({ value: o.id, label: `${o.po_number} · ${o.vendor_name ?? "No supplier"}` }))} /></Field>
        <Field label="Received on" required><DateInput value={head.received_on} onChange={(received_on) => setHead({ ...head, received_on })} max={todayIso()} presets={["today", "yesterday"]} /></Field>
        <Field label="Supplier's bill"><Input value={head.supplier_bill_no} onChange={(e) => setHead({ ...head, supplier_bill_no: e.target.value })} /></Field>
      </FieldGroup>
      <FieldGroup title="Items" cols={1}>
        {!lines.length && <p className="text-sm text-muted-foreground">{order ? "Everything on this order has been received." : "Choose an order to see its items."}</p>}
        {lines.map((l, i) => {
          const serial = l.item.is_serialised || l.item.item_kind === "machine"; const found = macsIn(l.macs).length; const need = Number(l.quantity) || 0;
          return (
            <div key={l.item.id} className="space-y-3 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0"><p className="font-medium">{l.item.product_name}</p><p className="text-xs text-muted-foreground">{formatQty(l.item.outstanding ?? l.item.quantity)} {l.item.uom || l.item.unit} still to come</p></div>
                <NumberStepper aria-label={`Quantity of ${l.item.product_name}`} value={l.quantity} onChange={(quantity) => set(i, { quantity })} uom={l.item.uom || l.item.unit} min={0} max={l.item.outstanding ?? undefined} className="w-40" /></div>
              {serial && need > 0 && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Make" required><Input value={l.make} onChange={(e) => set(i, { make: e.target.value })} /></Field>
                  <Field label="MAC of each one" required className="sm:col-span-2" hint={<span className={found === need ? "text-success" : "text-warning"}><ClipboardPaste className="mr-1 inline h-3.5 w-3.5" />{found} of {need} read. Paste a list, or scan them one after another.</span>}><Textarea rows={Math.min(8, Math.max(3, need))} value={l.macs} onChange={(e) => set(i, { macs: e.target.value })} placeholder={"A0:B1:C2:D3:E4:F5\nA0B1C2D3E4F6"} className="font-mono text-sm" /></Field>
                </div>
              )}
            </div>
          );
        })}
      </FieldGroup>
      <FieldGroup title="Notes" cols={1} collapsible summary={head.notes || "Damaged or missing goods"}><Field label="Note"><Textarea rows={2} value={head.notes} onChange={(e) => setHead({ ...head, notes: e.target.value })} /></Field></FieldGroup>
    </FormPage>
  );
}

export function GoodsReceiptDetailPage() {
  const id = Number(useParams().id);
  const { canEdit } = useAuth();
  const { data: g, loading, error, reload } = useRecord<GoodsReceiptDetail & Row>("/admin/mptv-goods-receipts", id);
  const undo = async () => { const reason = await askReason({ title: "Cancel this receipt?", body: "The goods are taken out of the stock again. Not possible once any of them has been used.", submit: "Cancel receipt", destructive: true }); if (!reason) return; try { await api.post(`/admin/mptv-goods-receipts/${id}/void`, { reason }); toast.success("Receipt cancelled"); await reload(); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <RecordRoute backTo="/goods-receipt" backLabel="Goods receipt">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !g} error={error} icon={PackageCheck} title={g?.grn_number ?? "Goods receipt"} eyebrow={g && `Received by ${g.received_by_name ?? "the owner"}`} badge={g && <StatusBadge value={g.status} />} subtitle={g?.vendor_name}
        facts={g ? [{ icon: CalendarDays, label: "Received on", value: formatDate(g.received_on) }, { icon: FileText, label: "Order", value: g.po_number ?? g.pr_number, href: canEdit("purchase_orders") ? `/inventory/purchases/${g.purchase_request_id}` : undefined }, { icon: Truck, label: "Supplier's bill", value: g.supplier_bill_no }, { icon: UserRound, label: "Received by", value: g.received_by_name ?? "Owner" }] : undefined}
        actions={g && g.status !== "void" && canEdit("goods_receipt") && <Button variant="outline" onClick={() => void undo()}>Cancel receipt</Button>}>
        {g && <>
          {g.status === "void" && <p className="rounded-lg border bg-muted px-4 py-3 text-sm">Cancelled{g.void_reason ? `: ${g.void_reason}` : ""}</p>}
          <DrawerSection title="Items" aside={false}><MiniTable rows={g.lines} columns={[{ label: "Item", render: (l) => <>{l.display_name}{l.sku && <small className="block text-xs text-muted-foreground">{l.sku}</small>}</> }, { label: "Ordered", align: "right", render: (l) => `${formatQty(l.ordered_quantity)} ${l.uom || l.unit}` }, { label: "Received", align: "right", render: (l) => `${formatQty(l.quantity)} ${l.uom || l.unit}` }]} /></DrawerSection>
          {g.notes && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{g.notes}</p></DrawerSection>}
        </>}
      </RecordDrawer>
    </RecordRoute>
  );
}
