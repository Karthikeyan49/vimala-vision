import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ClipboardList } from "lucide-react";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { FormPageLoading, useRouteForm } from "@/components/erp/formSurface";
import { LineEditor } from "@/components/erp/LineEditor";
import { RecordPicker, type LookupOption } from "@/components/erp/Pickers";
import { DateInput, FieldGroup, MoneyInput, NumberStepper, PercentInput } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { inr, todayIso } from "@/lib/format";
import type { PurchaseRequestDetail } from "@/types/mptv/purchases";

interface Line { product_id: number | null; name: string; unit: string; quantity: string; rate: string; gst_rate: string; keep?: Record<string, unknown> }
interface Form { vendor_id: number | null; request_date: string; needed_by: string; notes: string; terms: string; lines: Line[] }

const blankLine = (): Line => ({ product_id: null, name: "", unit: "", quantity: "1", rate: "", gst_rate: "" });
const money = (l: Line) => { const net = Math.round((Number(l.quantity) || 0) * (Number(l.rate) || 0) * 100) / 100; return { net, gst: Math.round(net * (Number(l.gst_rate) || 0)) / 100 }; };

/**
 * One form for four jobs: a new request, a new order, editing either, and confirming a request as an order
 * (/inventory/purchases/:id/confirm). An order needs a supplier and a rate on every line; a request does not.
 */
export default function PurchaseForm() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const asOrder = pathname.startsWith("/inventory/purchases");
  const confirming = pathname.endsWith("/confirm");
  const base = asOrder ? "/admin/mptv-purchase-orders" : "/admin/mptv-purchase-requests";
  const list = asOrder ? "/inventory/purchases" : "/purchase-requests";
  const { editId, form: raw, setForm, error, dirty } = useRouteForm({
    blank: () => ({ vendor_id: null, request_date: todayIso(), needed_by: "", notes: "", terms: "", lines: [blankLine()] } satisfies Form),
    load: async (id) => {
      const p = (await api.get<PurchaseRequestDetail>(`${base}/${id}`)).data;
      return { vendor_id: p.vendor_id ?? null, request_date: p.request_date, needed_by: p.needed_by ?? "", notes: p.notes ?? "", terms: p.terms ?? "", number: p.po_number ?? p.pr_number,
        lines: p.items.map((i) => ({ product_id: i.product_id || null, name: i.product_name ?? "", unit: i.uom || i.unit || "", quantity: String(i.quantity), rate: i.rate ? String(i.rate) : i.amount && i.quantity ? String(Math.round((i.amount / i.quantity) * 100) / 100) : "", gst_rate: i.gst_rate === null || i.gst_rate === undefined ? "" : String(i.gst_rate), keep: i.item_kind === "machine" ? { item_kind: "machine", machine_id: i.machine_id } : undefined })) };
    },
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (!raw) return <FormPageLoading error={error} what="the order" />;
  const form = raw as unknown as Form & { number?: string };
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f!, ...p }));
  const totals = form.lines.reduce((t, l) => { const m = money(l); return { net: t.net + m.net, gst: t.gst + m.gst }; }, { net: 0, gst: 0 });
  const back = editId ? `${list}/${editId}` : list;
  const title = confirming ? `Order ${form.number}` : `${editId ? "Edit" : "New"} purchase ${asOrder ? "order" : "request"}`;
  const pick = (o: LookupOption | null): Partial<Line> => (o ? { product_id: Number(o.value), name: o.label, unit: o.unit ?? "", rate: o.price ? String(o.price) : "", gst_rate: o.gst_rate === null || o.gst_rate === undefined ? "" : String(Number(o.gst_rate)) } : { product_id: null, name: "", unit: "" });

  return (
    <FormPage title={title} icon={ClipboardList} backTo={back} backLabel={editId ? form.number ?? "Order" : asOrder ? "Purchase orders" : "Purchase requests"} dirty={dirty} onCancel={() => navigate(back)} onFieldErrors={setErrors}
      submitLabel={confirming ? "Confirm order" : asOrder ? "Save order" : editId ? "Save request" : "Send request"}
      onSubmit={async ({ idempotencyKey }) => {
        setErrors({});
        const lines = form.lines.filter((l) => l.product_id || l.keep);
        if (!lines.length) throw new Error("Add at least one item");
        const body = { vendor_id: form.vendor_id, request_date: form.request_date, needed_by: form.needed_by, notes: form.notes, ...(asOrder ? { terms: form.terms } : editId ? {} : { status: "submitted" }),
          items: lines.map((l) => ({ item_kind: "stock", ...l.keep, product_id: l.product_id ?? 0, product_name: l.name, quantity: Number(l.quantity) || 0, uom: l.unit, rate: Number(l.rate) || 0, amount: money(l).net, gst_rate: l.gst_rate === "" ? null : Number(l.gst_rate) })) };
        try {
          const r = confirming ? await api.post<PurchaseRequestDetail>(`${base}/${editId}/confirm`, body, { idempotencyKey }) : editId ? await api.put<PurchaseRequestDetail>(`${base}/${editId}`, body, { idempotencyKey }) : await api.post<PurchaseRequestDetail>(base, body, { idempotencyKey });
          setTimeout(() => navigate(`${list}/${r.data.id}`, { replace: true }), 0);
          return r;
        } catch (e) { throw e instanceof Error ? e : new Error(errorMessage(e)); }
      }}
      summary={<FormSummary rows={[{ label: "Items", value: form.lines.filter((l) => l.product_id || l.keep).length }, { label: "Before GST", value: inr(totals.net) }, { label: "GST", value: inr(totals.gst) }, { label: "Total", value: inr(totals.net + totals.gst), strong: true }]} />}>
      <FieldGroup title="Supplier and date">
        <Field label="Supplier" required={asOrder} error={errors.vendor_id} className="sm:col-span-2"><RecordPicker kind="supplier" value={form.vendor_id} clearLabel={form.vendor_id && !asOrder ? "Not chosen yet" : undefined} placeholder={asOrder ? "Search a supplier…" : "Can be chosen later"} onChange={(o) => set({ vendor_id: o ? Number(o.value) : null })} /></Field>
        <Field label="Date" required error={errors.request_date}><DateInput value={form.request_date} onChange={(request_date) => set({ request_date })} max={todayIso()} /></Field>
        <Field label="Needed by" error={errors.needed_by}><DateInput value={form.needed_by} onChange={(needed_by) => set({ needed_by })} presets={["+7", "+15"]} /></Field>
      </FieldGroup>
      <FieldGroup title="Items" cols={1}>
        <LineEditor<Line> lines={form.lines} onChange={(lines) => set({ lines })} blank={blankLine} addLabel="Add item" columns={[
          { label: "Item", render: (l, up) => l.keep ? <span className="block py-2 font-medium">{l.name}</span> : <RecordPicker kind="item" value={l.product_id} selected={l.product_id ? { value: String(l.product_id), label: l.name } : null} placeholder="Choose an item" onChange={(o) => up(pick(o))} /> },
          { label: "Quantity", width: "w-32", render: (l, up) => <NumberStepper value={l.quantity} onChange={(quantity) => up({ quantity })} uom={l.unit || null} allowDecimal={/met|km|kg/i.test(l.unit)} min={0} /> },
          { label: "Rate", width: "w-32", align: "right", render: (l, up) => <MoneyInput value={l.rate} onChange={(rate) => up({ rate })} /> },
          { label: "GST", width: "w-24", align: "right", render: (l, up) => <PercentInput value={l.gst_rate} onChange={(gst_rate) => up({ gst_rate })} max={100} /> },
          { label: "Amount", width: "w-28", align: "right", render: (l) => <span className="block py-2 font-medium tabular-nums">{inr(money(l).net + money(l).gst)}</span> },
        ]} />
      </FieldGroup>
      <FieldGroup title="Notes" cols={1} collapsible summary={form.notes || form.terms || "Note and terms"}>
        <Field label="Note"><Textarea rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
        {asOrder && <Field label="Terms printed on the order"><Textarea rows={3} value={form.terms} onChange={(e) => set({ terms: e.target.value })} /></Field>}
      </FieldGroup>
    </FormPage>
  );
}
