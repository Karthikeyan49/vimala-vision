import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, PrintSignatory } from "@/components/PrintLayout";
import { useRecord } from "@/hooks/useRecord";
import { formatDate, inr } from "@/lib/format";
import { amountInWords } from "@/lib/amountInWords";

interface Dn {
  dn_no: string; dn_date: string; reason: string; supplier_name: string; supplier_gstin: string | null; supplier_address: string | null; supplier_city: string | null; supplier_pin: string | null; supplier_pan: string | null;
  supplier_bill_no: string | null; supplier_bill_date: string | null; place_of_supply_label: string; taxable: number; tax_amount: number; total: number; gst: { cgst: number; sgst: number; igst: number }; remarks: string | null; return_no: string | null; status: string;
  lines: { id: number; description: string; hsn_code: string | null; qty: number | null; rate: number | null; tax_rate: number; taxable: number; tax_amount: number }[];
}
const REASON: Record<string, string> = { purchase_return: "Goods returned", rate_difference: "Rate difference", shortage: "Shortage", quality_claim: "Quality claim", other: "Other" };

/** A GST debit note to a vendor (/print/debit-notes/:id): their GSTIN, the bill it corrects, place of supply, the tax split, the amount in words. */
export default function DebitNotePrint() {
  const { id } = useParams();
  const { data: d, loading, error } = useRecord<Dn>("/debit-notes", id ? Number(id) : null);
  return (
    <PrintLayout title={d ? `Debit note · ${d.dn_no}` : "Debit note"} backTo="/purchase/returns?tab=debit_notes" loading={loading} error={error}>
      {d && (
        <div className="space-y-4 text-sm">
          <PrintShopHeader heading="Debit Note" />
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-xs text-muted-foreground">Issued to</p><p className="font-semibold">{d.supplier_name}</p>
              <p>{[d.supplier_address, d.supplier_city, d.supplier_pin].filter(Boolean).join(", ")}</p>
              {d.supplier_gstin && <p className="font-mono text-xs">GSTIN {d.supplier_gstin}</p>}{d.supplier_pan && <p className="font-mono text-xs">PAN {d.supplier_pan}</p>}
            </div>
            <div className="text-right">
              <p><strong>{d.dn_no}</strong>{d.status === "cancelled" && <span className="ml-2 font-bold text-red-600">CANCELLED</span>}</p><p>Date {formatDate(d.dn_date)}</p>
              {d.supplier_bill_no && <p>Against bill {d.supplier_bill_no}{d.supplier_bill_date ? ` dated ${formatDate(d.supplier_bill_date)}` : ""}</p>}
              <p>Place of supply {d.place_of_supply_label}</p><p>Reason: {REASON[d.reason] ?? d.reason}{d.return_no ? ` (${d.return_no})` : ""}</p>
            </div>
          </div>
          <table className="w-full border-collapse text-xs">
            <thead><tr className="border-y"><th className="py-1 text-left">#</th><th className="py-1 text-left">Description</th><th className="py-1 text-left">HSN</th><th className="py-1 text-right">Qty</th><th className="py-1 text-right">Rate</th><th className="py-1 text-right">Taxable</th><th className="py-1 text-right">GST %</th><th className="py-1 text-right">GST</th></tr></thead>
            <tbody>{d.lines.map((l, i) => (
              <tr key={l.id} className="border-b"><td className="py-1 tabular-nums">{i + 1}</td><td className="py-1">{l.description}</td><td className="py-1">{l.hsn_code ?? ""}</td><td className="py-1 text-right tabular-nums">{l.qty ?? ""}</td><td className="py-1 text-right tabular-nums">{l.rate !== null ? inr(l.rate) : ""}</td>
                <td className="py-1 text-right tabular-nums">{inr(l.taxable)}</td><td className="py-1 text-right tabular-nums">{l.tax_rate}</td><td className="py-1 text-right tabular-nums">{inr(l.tax_amount)}</td></tr>
            ))}</tbody>
          </table>
          <div className="ml-auto w-64 space-y-1 text-right tabular-nums">
            <p>Taxable value {inr(d.taxable)}</p>{d.gst.igst > 0 ? <p>IGST {inr(d.gst.igst)}</p> : <><p>CGST {inr(d.gst.cgst)}</p><p>SGST {inr(d.gst.sgst)}</p></>}
            <p className="text-base font-bold">Debit note value {inr(d.total)}</p>
          </div>
          <p className="border-t pt-2 text-xs"><strong>Amount in words:</strong> {amountInWords(d.total)}</p>
          {d.remarks && <p className="whitespace-pre-line text-xs"><strong>Remarks:</strong> {d.remarks}</p>}
          <p className="text-xs">This debit note reduces the amount payable to you against the bill above.</p>
          <PrintSignatory className="pt-4" />
        </div>
      )}
    </PrintLayout>
  );
}
