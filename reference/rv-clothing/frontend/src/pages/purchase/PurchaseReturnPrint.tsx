import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, PrintSignatory } from "@/components/PrintLayout";
import { CHALLAN_COPY_LABELS } from "@/hooks/useBusinessProfile";
import { useRecord } from "@/hooks/useRecord";
import { formatDate, inr } from "@/lib/format";
import { qty } from "@/lib/units";

interface Ret {
  return_no: string; return_date: string; reason: string; status: string; settlement?: "credit" | "replacement"; supplier_name: string; supplier_gstin: string | null; supplier_address: string | null; supplier_city: string | null; supplier_pin: string | null; supplier_mobile: string | null;
  location_name: string; grn_no: string | null; supplier_bill_no: string | null; transporter: string | null; lr_no: string | null; vehicle_no: string | null; ewb_no: string | null; notes: string | null;
  place_of_supply_label: string; taxable: number; tax_amount: number; total: number; gst: { cgst: number; sgst: number; igst: number }; debit_note: { dn_no: string } | null;
  lines: { id: number; label: string; uom: string; lot_no: string; qty: number; rate: number; tax_rate: number; taxable: number; hsn_code: string | null; from_bucket: string }[];
}
const REASON: Record<string, string> = { defect: "Defect", wrong_item: "Wrong item", excess: "Excess supplied", quality: "Quality", other: "Other" };

/** The delivery challan that travels with goods returned to a vendor (/print/purchase-returns/:id). */
export default function PurchaseReturnPrint() {
  const { id } = useParams();
  const { data: r, loading, error } = useRecord<Ret>("/purchase-returns", id ? Number(id) : null);
  const isReplacement = r?.settlement === "replacement" && !r?.debit_note;
  return (
    <PrintLayout title={r ? `${isReplacement ? "Replacement challan" : "Return challan"} · ${r.return_no}` : "Return challan"} backTo="/purchase/returns" loading={loading} error={error} copies={CHALLAN_COPY_LABELS}>
      {r && (
        <div className="space-y-4 text-sm">
          <PrintShopHeader heading={isReplacement ? "Delivery Challan — Returned for Replacement (Not a Sale)" : "Delivery Challan - Goods Returned"} />
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-xs text-muted-foreground">Returned to</p><p className="font-semibold">{r.supplier_name}</p>
              <p className="whitespace-pre-line">{[r.supplier_address, r.supplier_city, r.supplier_pin].filter(Boolean).join(", ")}</p>
              <p>{r.supplier_mobile}</p>{r.supplier_gstin && <p className="font-mono text-xs">GSTIN {r.supplier_gstin}</p>}
            </div>
            <div className="text-right">
              <p><strong>{r.return_no}</strong></p><p>Date {formatDate(r.return_date)}</p><p>Sent from {r.location_name}</p>
              {r.grn_no && <p>Against GRN {r.grn_no}{r.supplier_bill_no ? ` (bill ${r.supplier_bill_no})` : ""}</p>}
              <p>Place of supply {r.place_of_supply_label}</p>{r.debit_note ? <p>Debit note {r.debit_note.dn_no}</p> : isReplacement ? <p>Settlement: Replacement expected</p> : null}
            </div>
          </div>
          <p>Reason: <strong>{REASON[r.reason] ?? r.reason}</strong>{r.notes ? ` - ${r.notes}` : ""}</p>
          <table className="w-full border-collapse text-xs">
            <thead><tr className="border-y"><th className="py-1 text-left">#</th><th className="py-1 text-left">Item</th><th className="py-1 text-left">HSN</th><th className="py-1 text-right">Qty</th><th className="py-1 text-right">Rate</th><th className="py-1 text-right">GST %</th><th className="py-1 text-right">Taxable</th></tr></thead>
            <tbody>{r.lines.map((l, i) => (
              <tr key={l.id} className="border-b"><td className="py-1 tabular-nums">{i + 1}</td><td className="py-1">{l.label}{l.lot_no && <span className="text-muted-foreground"> · lot {l.lot_no}</span>}{l.from_bucket === "rejected" && <span className="text-muted-foreground"> · rejected</span>}</td>
                <td className="py-1">{l.hsn_code ?? ""}</td><td className="py-1 text-right tabular-nums">{qty(l.qty, l.uom)}</td><td className="py-1 text-right tabular-nums">{inr(l.rate)}</td><td className="py-1 text-right tabular-nums">{l.tax_rate}</td><td className="py-1 text-right tabular-nums">{inr(l.taxable)}</td></tr>
            ))}</tbody>
          </table>
          <div className="ml-auto w-64 space-y-1 text-right tabular-nums">
            <p>Taxable {inr(r.taxable)}</p>{r.gst.igst > 0 ? <p>IGST {inr(r.gst.igst)}</p> : <><p>CGST {inr(r.gst.cgst)}</p><p>SGST {inr(r.gst.sgst)}</p></>}<p className="text-base font-bold">Value {inr(r.total)}</p>
          </div>
          <div className="grid grid-cols-2 gap-2 border-t pt-2 text-xs">
            <p>Transporter: {r.transporter ?? "________________"}</p><p>LR no.: {r.lr_no ?? "________________"}</p>
            <p>Vehicle no.: {r.vehicle_no ?? "________________"}</p><p>E-way bill no.: {r.ewb_no ?? (r.total > 50000 ? "REQUIRED - ________________" : "not needed")}</p>
          </div>
          <p className="text-xs">{r.status === "draft" ? "Draft return. Goods are awaiting dispatch." : isReplacement
            ? "Returned goods for replacement against the same purchase order, not for sale."
            : `Returned goods, not for sale.${r.debit_note ? ` Debit note ${r.debit_note.dn_no}.` : ""}`}</p>
          <div className="flex items-end justify-between gap-4 pt-4 text-xs"><p>Received by (supplier) ____________________</p><PrintSignatory /></div>
        </div>
      )}
    </PrintLayout>
  );
}
