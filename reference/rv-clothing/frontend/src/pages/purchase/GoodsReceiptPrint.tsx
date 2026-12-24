import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, PrintSignatory } from "@/components/PrintLayout";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDate, inr } from "@/lib/format";
import { qty } from "@/lib/units";

interface GrnPrint {
  id: number; grn_no: string; receipt_date: string; status: string; po_no: string | null; direct: boolean;
  supplier_name: string; supplier_gstin: string | null; supplier_mobile: string | null; supplier_address: string | null; supplier_city: string | null;
  location_name: string; supplier_bill_no: string | null; supplier_bill_date: string | null; due_days: number | null;
  dc_no: string | null; dc_date: string | null; transporter: string | null; lr_no: string | null; lr_date: string | null; bundles: number | null;
  created_by_name: string | null; remarks: string | null; replaces_return_no: string | null;
  taxable_value: number; tax_amount: number; value_with_gst: number; landed_total: number;
  place_of_supply_label?: string; gst?: { cgst: number; sgst: number; igst: number; intra: boolean };
  lines: {
    id: number; label: string; hsn_code?: string | null; uom: string; lot_no: string; roll_no?: string | null; supplier_lot?: string | null;
    qty_received: number; qty_accepted: number; qty_rejected: number; rate: number; tax_rate: number; qc_status: string;
    qc_checked_by_name?: string | null; rejection_reason_code?: string | null;
  }[];
}

/** Printable Goods Receipt Note (/print/goods-receipts/:id) — GA2-14. */
export default function GoodsReceiptPrint() {
  const { id } = useParams();
  const { data: g, loading, error } = useLoad(() => api.get<GrnPrint>(`/goods-receipts/${id}`), [id]);
  return (
    <PrintLayout title={g ? `Goods receipt · ${g.grn_no}` : "Goods receipt"} backTo="/purchase/receipts" loading={loading} error={error}>
      {g && (
        <div className="space-y-4 text-sm">
          <PrintShopHeader heading="Goods Receipt Note (GRN)" />
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-xs text-muted-foreground">Received from</p>
              <p className="font-semibold">{g.supplier_name}</p>
              <p className="whitespace-pre-line">{[g.supplier_address, g.supplier_city].filter(Boolean).join(", ")}</p>
              <p>{g.supplier_mobile}{g.supplier_gstin ? ` · GSTIN ${g.supplier_gstin}` : ""}</p>
            </div>
            <div className="text-right">
              <p><strong>{g.grn_no}</strong></p>
              <p>Receipt date {formatDate(g.receipt_date)}</p>
              <p>Location: {g.location_name}</p>
              <p>{g.po_no ? `Against PO ${g.po_no}` : "Direct receipt (no PO)"}</p>
              {g.replaces_return_no && <p>Replacement for {g.replaces_return_no}</p>}
              {g.place_of_supply_label && <p>Place of supply: {g.place_of_supply_label}</p>}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded border p-2 text-xs sm:grid-cols-4">
            <p><span className="text-muted-foreground">Supplier bill:</span> {g.supplier_bill_no || "—"}</p>
            <p><span className="text-muted-foreground">Bill date:</span> {g.supplier_bill_date ? formatDate(g.supplier_bill_date) : "—"}</p>
            <p><span className="text-muted-foreground">DC no.:</span> {g.dc_no || "—"}{g.dc_date ? ` (${formatDate(g.dc_date)})` : ""}</p>
            <p><span className="text-muted-foreground">Due days:</span> {g.due_days != null ? `${g.due_days} days` : "—"}</p>
            <p><span className="text-muted-foreground">Transporter:</span> {g.transporter || "—"}</p>
            <p><span className="text-muted-foreground">LR / docket:</span> {g.lr_no || "—"}{g.lr_date ? ` (${formatDate(g.lr_date)})` : ""}</p>
            <p><span className="text-muted-foreground">Bundles:</span> {g.bundles ?? "—"}</p>
            <p><span className="text-muted-foreground">Received by:</span> {g.created_by_name || "—"}</p>
          </div>

          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-y">
                <th className="py-1 text-left">#</th>
                <th className="py-1 text-left">Item</th>
                <th className="py-1 text-left">HSN</th>
                <th className="py-1 text-left">Lot / roll</th>
                <th className="py-1 text-right">Received</th>
                <th className="py-1 text-right">Accepted</th>
                <th className="py-1 text-right">Rejected</th>
                <th className="py-1 text-right">Rate</th>
                <th className="py-1 text-right">GST %</th>
                <th className="py-1 text-right">Taxable</th>
              </tr>
            </thead>
            <tbody>
              {g.lines.map((l, i) => (
                <tr key={l.id} className="border-b">
                  <td className="py-1 tabular-nums">{i + 1}</td>
                  <td className="py-1">{l.label}</td>
                  <td className="py-1 font-mono text-[11px]">{l.hsn_code || "—"}</td>
                  <td className="py-1">{l.roll_no ? `Roll ${l.roll_no}` : (l.lot_no || "—")}{l.supplier_lot ? ` (${l.supplier_lot})` : ""}</td>
                  <td className="py-1 text-right tabular-nums">{qty(l.qty_received, l.uom)}</td>
                  <td className="py-1 text-right tabular-nums">{qty(l.qty_accepted, l.uom)}</td>
                  <td className="py-1 text-right tabular-nums">{l.qty_rejected ? qty(l.qty_rejected, l.uom) : "—"}</td>
                  <td className="py-1 text-right tabular-nums">{inr(l.rate)}</td>
                  <td className="py-1 text-right tabular-nums">{l.tax_rate}%</td>
                  <td className="py-1 text-right tabular-nums">{inr(l.qty_accepted * l.rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="ml-auto w-64 space-y-1 text-right tabular-nums">
            <p>Taxable value {inr(g.taxable_value)}</p>
            {g.gst ? (
              g.gst.intra
                ? <><p>CGST {inr(g.gst.cgst)}</p><p>SGST {inr(g.gst.sgst)}</p></>
                : <p>IGST {inr(g.gst.igst)}</p>
            ) : <p>GST {inr(g.tax_amount)}</p>}
            <p className="text-base font-bold">Total (incl. GST) {inr(g.value_with_gst)}</p>
            {g.landed_total > 0 && <p className="text-xs text-muted-foreground">Landed cost added: {inr(g.landed_total)}</p>}
          </div>

          {g.remarks && <p className="whitespace-pre-line text-xs"><strong>Remarks:</strong> {g.remarks}</p>}

          <div className="flex items-end justify-between gap-4 pt-6 text-xs">
            <p>Received &amp; verified by ____________________</p>
            <p>QC checked by ____________________</p>
            <PrintSignatory />
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
