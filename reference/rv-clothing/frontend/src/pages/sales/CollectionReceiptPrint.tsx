import { useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { PrintLayout } from "@/components/PrintLayout";
import { SegmentedControl } from "@/components/forms";
import { useBusinessProfile } from "@/hooks/useBusinessProfile";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { qty } from "@/lib/units";
import { Letterhead, type DocBusiness } from "./TaxDocument";

interface ReceiptPayment {
  id: number;
  receipt_no: string;
  kind: string;
  method: string;
  amount: number;
  reference: string | null;
  location_name: string;
  by_name: string | null;
  created_at: string;
}

interface ReceiptItem {
  id: number;
  variant_id: number;
  item_name: string;
  size: string | null;
  uom: string;
  qty: number;
}

interface CollectionReceiptData {
  business: DocBusiness;
  handover: {
    id: number;
    dispatch_no: string;
    date: string;
    delivered_at: string | null;
    location_id: number;
    location_name: string;
    location_address: string | null;
    handed_over_by_name: string | null;
    unpaid_allowed: number | null;
    unpaid_reason: string | null;
    unpaid_allowed_by_name: string | null;
    so_id: number;
    so_no: string;
    so_status: string;
  };
  customer: { name: string; mobile: string | null };
  student: {
    id: number;
    name: string;
    phone: string | null;
    dhobi_no: string | null;
    class_name: string | null;
    section: string | null;
    school_name: string | null;
  } | null;
  items: ReceiptItem[];
  payment: {
    total: number;
    credited: number;
    paid_before: number;
    paid_before_items: ReceiptPayment[];
    student_credit: number;
    legacy_advance: number;
    other_allocated: number;
    paid_now: ReceiptPayment[];
    paid_now_by_mode: { method: string; amount: number }[];
    paid_now_total: number;
    balance_after: number;
    current_balance: number;
  };
}

const MODE_LABEL: Record<string, string> = { cash: "Cash", upi: "UPI", card: "Card", bank: "Bank" };

/** Printable collection desk handover receipt (`/print/collections/:id`), 80 mm thermal or A5. */
export default function CollectionReceiptPrint() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const [paper, setPaper] = useState<"80mm" | "A5">(params.get("paper") === "80mm" ? "80mm" : "A5");
  const { data: d, loading, error } = useLoad(() => api.get<CollectionReceiptData>(`/collections/handovers/${id}/receipt`), [id]);
  const logo = useBusinessProfile()?.logo;
  const h = d?.handover;
  const st = d?.student;
  const isThermal = paper === "80mm";
  const whoClass = st ? [st.class_name ? `Class ${st.class_name}${st.section && !st.class_name.endsWith(st.section) ? ` ${st.section}` : ""}` : null, st.dhobi_no ? `Dhobi ${st.dhobi_no}` : null].filter(Boolean).join(" · ") : "";

  return (
    <PrintLayout
      title={h ? `Receipt · ${h.dispatch_no}` : "Collection receipt"}
      paper={paper}
      orientation="portrait"
      backTo={h ? `/sales/collections/${h.so_id}` : "/sales/dispatch?view=collections"}
      loading={loading}
      error={error}
    >
      {d && h && (
        <div className="mb-3 flex justify-end print:hidden">
          <SegmentedControl<"80mm" | "A5">
            size="sm"
            ariaLabel="Paper size"
            value={paper}
            onChange={setPaper}
            options={[{ value: "80mm", label: "80 mm" }, { value: "A5", label: "A5" }]}
          />
        </div>
      )}
      {d && h && (isThermal ? (
        <div className="mx-auto max-w-[74mm] space-y-2 font-mono text-[11px] text-foreground">
          <div className="text-center">
            {logo && <img src={logo} alt="" className="mx-auto mb-1 max-h-12 max-w-[60%] object-contain grayscale" />}
            <p className="text-sm font-bold">{d.business.name}</p>
            {d.business.address && <p className="whitespace-pre-line text-[10px]">{d.business.address}</p>}
            {d.business.gstin && <p className="text-[10px]">GSTIN {d.business.gstin}</p>}
            <p className="mt-1 font-bold uppercase">Collection receipt</p>
          </div>

          <div className="space-y-0.5 border-y border-dashed py-1.5">
            <p>Receipt: <strong>{h.dispatch_no}</strong></p>
            <p>Order: {h.so_no}</p>
            <p>Date: {h.delivered_at ? formatDateTime(h.delivered_at) : formatDate(h.date)}</p>
            <p>Place: {h.location_name}</p>
            {h.handed_over_by_name && <p>Handed by: {h.handed_over_by_name}</p>}
          </div>

          <div className="space-y-0.5 border-b border-dashed pb-1.5">
            <p className="font-bold">{st ? st.name : d.customer.name}</p>
            {st?.school_name && <p>{st.school_name}</p>}
            {whoClass && <p>{whoClass}</p>}
            {st && d.customer.name !== st.name && <p>Customer: {d.customer.name}</p>}
            {(st?.phone || d.customer.mobile) && <p>Phone: {st?.phone ?? d.customer.mobile}</p>}
          </div>

          <table className="w-full">
            <thead>
              <tr className="border-b border-dashed text-left">
                <th className="py-1">Item / size</th>
                <th className="py-1 text-right">Qty</th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((item) => (
                <tr key={item.id}>
                  <td className="py-0.5">{item.item_name}{item.size ? ` · ${item.size}` : ""}</td>
                  <td className="py-0.5 text-right tabular-nums">{qty(item.qty, item.uom)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="space-y-0.5 border-t border-dashed pt-1.5 text-right tabular-nums">
            <p>Order total: {inr(d.payment.total)}</p>
            {d.payment.credited > 0 && <p>Credits: −{inr(d.payment.credited)}</p>}
            <p>Paid before: {inr(d.payment.paid_before)}</p>
            {d.payment.paid_now.map((p) => (
              <p key={p.id}>
                Paid now ({MODE_LABEL[p.method] ?? p.method}{p.reference ? ` · ${p.reference}` : ""}): <strong>{inr(p.amount)}</strong>
              </p>
            ))}
            {d.payment.paid_now.length === 0 && <p>Paid now: {inr(0)}</p>}
            <p className="border-t border-dashed pt-1 text-xs font-bold">Left to pay: {inr(d.payment.balance_after)}</p>
            {h.unpaid_allowed !== null && h.unpaid_allowed > 0 && (
              <p className="text-left text-[10px]">
                Released unpaid: {inr(h.unpaid_allowed)}{h.unpaid_reason ? ` (${h.unpaid_reason})` : ""}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3 pt-6 text-[10px]">
            <p className="border-t border-dashed pt-1 text-center">Received by</p>
            <p className="border-t border-dashed pt-1 text-center">Handed over by</p>
          </div>
          {d.business.footer && <p className="border-t border-dashed pt-1 text-center text-[10px]">{d.business.footer}</p>}
        </div>
      ) : (
        <div className="space-y-3 text-xs text-foreground">
          <Letterhead business={d.business} title="Collection receipt">
            <p>No. <strong>{h.dispatch_no}</strong></p>
            <p>Date {h.delivered_at ? formatDateTime(h.delivered_at) : formatDate(h.date)}</p>
            <p>Order <strong>{h.so_no}</strong></p>
            <p>Place <strong>{h.location_name}</strong></p>
          </Letterhead>

          <div className="grid grid-cols-2 gap-3 rounded border p-2.5">
            <div className="space-y-0.5">
              <p className="text-[11px] font-semibold uppercase text-muted-foreground">{st ? "Student" : "Customer"}</p>
              <p className="text-sm font-bold">{st ? st.name : d.customer.name}</p>
              {st?.school_name && <p>{st.school_name}</p>}
              {whoClass && <p>{whoClass}</p>}
              {st && d.customer.name !== st.name && <p className="text-muted-foreground">Customer: {d.customer.name}</p>}
              {(st?.phone || d.customer.mobile) && <p>Mobile: {st?.phone ?? d.customer.mobile}</p>}
            </div>
            <div className="space-y-0.5 border-l pl-3">
              <p className="text-[11px] font-semibold uppercase text-muted-foreground">Handover details</p>
              <p>Place: <strong>{h.location_name}</strong></p>
              {h.location_address && <p className="text-muted-foreground">{h.location_address}</p>}
              <p>Handed over by: <strong>{h.handed_over_by_name ?? "—"}</strong></p>
              {h.unpaid_allowed !== null && h.unpaid_allowed > 0 && (
                <p>Unpaid allowed: <strong>{inr(h.unpaid_allowed)}</strong>{h.unpaid_reason ? ` — ${h.unpaid_reason}` : ""}{h.unpaid_allowed_by_name ? ` (${h.unpaid_allowed_by_name})` : ""}</p>
              )}
            </div>
          </div>

          <table className="w-full border-collapse rounded border">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                <th className="px-2 py-1">#</th>
                <th className="px-2 py-1">Item</th>
                <th className="px-2 py-1">Size</th>
                <th className="px-2 py-1 text-right">Qty</th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((item, i) => (
                <tr key={item.id} className="border-b last:border-0">
                  <td className="px-2 py-1 text-muted-foreground">{i + 1}</td>
                  <td className="px-2 py-1 font-medium">{item.item_name}</td>
                  <td className="px-2 py-1">{item.size ?? "—"}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{qty(item.qty, item.uom)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="grid grid-cols-2 gap-3 rounded border p-2.5">
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase text-muted-foreground">Paid before (advance)</p>
              {d.payment.paid_before_items.map((p) => (
                <p key={p.id}>
                  <span className="font-mono">{p.receipt_no}</span> · {MODE_LABEL[p.method] ?? p.method} · <strong>{inr(p.amount)}</strong>
                  {p.reference ? ` (${p.reference})` : ""}
                  <span className="text-muted-foreground"> · {p.location_name}</span>
                </p>
              ))}
              {d.payment.student_credit > 0 && <p>Student advance used · <strong>{inr(d.payment.student_credit)}</strong></p>}
              {d.payment.legacy_advance > 0 && <p>Earlier advance · <strong>{inr(d.payment.legacy_advance)}</strong></p>}
              {d.payment.other_allocated > 0 && <p>Other payment allocated · <strong>{inr(d.payment.other_allocated)}</strong></p>}
              {d.payment.paid_before <= 0 && <p className="text-muted-foreground">Nothing paid before</p>}

              <p className="pt-2 text-[11px] font-semibold uppercase text-muted-foreground">Paid now by mode</p>
              {d.payment.paid_now.length === 0 ? (
                <p className="text-muted-foreground">No payment taken at handover</p>
              ) : (
                d.payment.paid_now.map((p) => (
                  <p key={p.id}>
                    <span className="font-mono">{p.receipt_no}</span> · {MODE_LABEL[p.method] ?? p.method} · <strong>{inr(p.amount)}</strong>
                    {p.reference ? ` (${p.reference})` : ""}
                  </p>
                ))
              )}
            </div>
            <div className="space-y-1 border-l pl-3 text-right tabular-nums">
              <p><span className="text-muted-foreground">Order total: </span><strong>{inr(d.payment.total)}</strong></p>
              {d.payment.credited > 0 && <p><span className="text-muted-foreground">Credits: </span><strong>−{inr(d.payment.credited)}</strong></p>}
              <p><span className="text-muted-foreground">Paid before: </span><strong>{inr(d.payment.paid_before)}</strong></p>
              <p><span className="text-muted-foreground">Paid now: </span><strong>{inr(d.payment.paid_now_total)}</strong></p>
              <p className="border-t pt-1 text-sm"><span className="text-muted-foreground">Left to pay: </span><strong>{inr(d.payment.balance_after)}</strong></p>
              {Math.abs(d.payment.current_balance - d.payment.balance_after) > 0.004 && (
                <p className="text-[11px] text-muted-foreground">Current order balance: {inr(d.payment.current_balance)}</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-6 pt-6 text-[11px]">
            <div>
              <p className="text-muted-foreground">Received the items listed above</p>
              <p className="mt-10 border-t px-4 pt-1 text-center">Receiver's signature</p>
            </div>
            <div>
              <p className="text-right text-muted-foreground">For <strong className="text-foreground">{d.business.name}</strong></p>
              <p className="mt-10 border-t px-4 pt-1 text-center">Handed over by {h.handed_over_by_name ?? "—"}</p>
            </div>
          </div>
          {d.business.footer && <p className="border-t pt-2 text-center text-[11px] text-muted-foreground">{d.business.footer}</p>}
        </div>
      ))}
    </PrintLayout>
  );
}
