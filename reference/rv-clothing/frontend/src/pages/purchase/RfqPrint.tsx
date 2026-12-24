import { useParams, useSearchParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, PrintSignatory } from "@/components/PrintLayout";
import { useRecord } from "@/hooks/useRecord";
import { formatDate } from "@/lib/format";
import { qty } from "@/lib/units";

interface Rfq {
  rfq_no: string; title: string; needed_by: string | null; samples_needed?: boolean; notes: string | null; location_name: string | null; sent_at: string | null; created_at: string;
  lines: { id: number; label: string; uom: string; qty: number }[];
  vendors: { id: number; supplier_id: number; supplier_name: string; mobile: string | null; city: string | null; gstin: string | null }[];
}

/** The request for quotation as a letter to each vendor (/print/rfqs/:id, ?vendor=<vendor id> for one). */
export default function RfqPrint() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const only = Number(params.get("vendor")) || null;
  const { data: r, loading, error } = useRecord<Rfq>("/rfqs", id ? Number(id) : null);
  const vendors = r ? r.vendors.filter((v) => !only || v.supplier_id === only) : [];
  return (
    <PrintLayout title={r ? `Request for quotation · ${r.rfq_no}` : "Request for quotation"} backTo="/purchase/rfqs" loading={loading} error={error}>
      {r && vendors.map((v, i) => (
        <div key={v.id} className="space-y-4 text-sm" style={i > 0 ? { breakBefore: "page", pageBreakBefore: "always" } : undefined}>
          <PrintShopHeader heading="Request for Quotation" />
          <div className="grid grid-cols-2 gap-4">
            <div><p className="text-xs text-muted-foreground">To</p><p className="font-semibold">{v.supplier_name}</p>{v.city && <p>{v.city}</p>}{v.mobile && <p>{v.mobile}</p>}{v.gstin && <p className="font-mono text-xs">GSTIN {v.gstin}</p>}</div>
            <div className="text-right"><p><strong>{r.rfq_no}</strong></p><p>Date {formatDate(r.sent_at ?? r.created_at)}</p>{r.needed_by && <p>Needed by {formatDate(r.needed_by)}</p>}{r.location_name && <p>Deliver to {r.location_name}</p>}</div>
          </div>
          <p>Dear Sir / Madam, please quote your best rate for the following, with GST, freight, delivery time and how long your rate is valid.{r.samples_needed !== false && " Please also enclose a physical sample / swatch of each item with your quotation."}</p>
          <p className="font-medium">{r.title}</p>
          <table className="w-full border-collapse text-xs">
            <thead><tr className="border-y"><th className="py-1 text-left">#</th><th className="py-1 text-left">Item</th><th className="py-1 text-right">Quantity</th><th className="py-1 text-right">Your rate ₹</th><th className="py-1 text-right">Disc %</th><th className="py-1 text-right">GST %</th></tr></thead>
            <tbody>{r.lines.map((l, n) => (
              <tr key={l.id} className="border-b"><td className="py-2 tabular-nums">{n + 1}</td><td className="py-2">{l.label}</td><td className="py-2 text-right tabular-nums">{qty(l.qty, l.uom)}</td><td className="w-12 border-l py-2 sm:w-28 print:w-28" /><td className="w-8 border-l py-2 sm:w-16 print:w-16" /><td className="w-8 border-l py-2 sm:w-16 print:w-16" /></tr>
            ))}</tbody>
          </table>
          <div className="grid grid-cols-3 gap-4 pt-2 text-xs">
            <p>Lead time: ____________ days</p><p>Rate valid until: ____________</p><p>Freight: ₹ ____________</p>
            <p className="col-span-3">Payment terms: ______________________________________________</p>
          </div>
          {r.notes && <p className="whitespace-pre-line"><strong>Notes:</strong> {r.notes}</p>}
          <PrintSignatory className="pt-4" />
        </div>
      ))}
      {r && !vendors.length && <p className="py-10 text-center text-sm text-muted-foreground">No suppliers on this RFQ.</p>}
    </PrintLayout>
  );
}
