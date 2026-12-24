import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, PrintSignatory } from "@/components/PrintLayout";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDate, inr } from "@/lib/format";
import { qty } from "@/lib/units";

interface Po {
  po_no: string; revision: number; status: string; po_date: string; expected_date: string; supplier_name: string; supplier_gstin: string | null; supplier_mobile: string | null; supplier_address: string | null;
  location_name: string; payment_mode?: string; credit_days?: number | null; advance_pct?: number | null; payment_terms: string | null; notes: string | null; subtotal: number; tax_amount: number; freight: number; total: number;
  place_of_supply?: string; place_of_supply_label?: string; gst?: { cgst: number; sgst: number; igst: number; intra: boolean };
  lines: { item_name: string; hsn_code?: string | null; size: string | null; variant_sku: string; uom: string; qty: number; rate: number; discount_pct: number; tax_rate: number; amount: number }[];
}

/** The purchase order as sent to the supplier. */
export default function PurchaseOrderPrint() {
  const { id } = useParams();
  const { data: po, loading, error } = useLoad(() => api.get<Po>(`/purchase-orders/${id}`), [id]);
  return (
    <PrintLayout title={po ? `Purchase order · ${po.po_no}` : "Purchase order"} backTo="/purchase/orders" loading={loading} error={error}>
      {po && (
        <div className="space-y-4 text-sm">
          <PrintShopHeader heading={po.revision > 0 ? `Purchase Order - Revision ${po.revision}` : "Purchase Order"} />
          <div className="grid grid-cols-2 gap-4">
            <div><p className="text-xs text-muted-foreground">To</p><p className="font-semibold">{po.supplier_name}</p><p className="whitespace-pre-line">{po.supplier_address}</p><p>{po.supplier_mobile}{po.supplier_gstin ? ` · GSTIN ${po.supplier_gstin}` : ""}</p></div>
            <div className="text-right"><p><strong>{po.po_no}</strong>{po.revision > 0 && <span className="ml-2 rounded border px-1.5 py-0.5 text-xs font-semibold">Revision {po.revision}</span>}</p><p>Date {formatDate(po.po_date)}</p><p>Deliver by {formatDate(po.expected_date)}</p><p>Deliver to {po.location_name}</p>{po.place_of_supply_label && <p>Place of supply: {po.place_of_supply_label}</p>}</div>
          </div>
          <table className="w-full border-collapse text-xs">
            <thead><tr className="border-y"><th className="py-1 text-left">#</th><th className="py-1 text-left">Item</th><th className="py-1 text-left">HSN</th><th className="py-1 text-right">Qty</th><th className="py-1 text-right">Rate</th><th className="py-1 text-right">Disc %</th><th className="py-1 text-right">GST %</th><th className="py-1 text-right">Amount</th></tr></thead>
            <tbody>{po.lines.map((l, i) => (
              <tr key={i} className="border-b"><td className="py-1 tabular-nums">{i + 1}</td><td className="py-1">{l.item_name}{l.size ? ` · ${l.size}` : ""} <span className="text-muted-foreground">{l.variant_sku}</span></td><td className="py-1 font-mono text-[11px]">{l.hsn_code || "—"}</td><td className="py-1 text-right tabular-nums">{qty(l.qty, l.uom)}</td><td className="py-1 text-right tabular-nums">{inr(l.rate)}</td><td className="py-1 text-right tabular-nums">{l.discount_pct || ""}</td><td className="py-1 text-right tabular-nums">{l.tax_rate}</td><td className="py-1 text-right tabular-nums">{inr(l.amount)}</td></tr>
            ))}</tbody>
          </table>
          <div className="ml-auto w-64 space-y-1 text-right tabular-nums">
            <p>Subtotal {inr(po.subtotal)}</p>
            {po.gst ? (
              po.gst.intra
                ? <><p>CGST {inr(po.gst.cgst)}</p><p>SGST {inr(po.gst.sgst)}</p></>
                : <p>IGST {inr(po.gst.igst)}</p>
            ) : <p>GST {inr(po.tax_amount)}</p>}
            {po.freight > 0 && <p>Freight {inr(po.freight)}</p>}
            <p className="text-base font-bold">Total {inr(po.total)}</p>
          </div>
          {(po.payment_terms || po.credit_days !== null && po.credit_days !== undefined) && (
            <p>
              <strong>Payment terms:</strong> {po.payment_terms || (po.payment_mode === "on_delivery" ? "Payment on delivery" : "Credit")}
              {po.credit_days !== null && po.credit_days !== undefined && (
                <span className="ml-2 text-muted-foreground">({po.credit_days} credit days)</span>
              )}
            </p>
          )}
          {po.notes && <p className="whitespace-pre-line"><strong>Notes:</strong> {po.notes}</p>}
          {po.revision > 0 && <p className="text-xs text-muted-foreground">This order replaces the earlier version(s). Please follow this revision.</p>}
          <PrintSignatory className="pt-6" />
        </div>
      )}
    </PrintLayout>
  );
}
