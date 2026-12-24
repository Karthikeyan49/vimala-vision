import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, PrintSignatory } from "@/components/PrintLayout";
import { useRecord } from "@/hooks/useRecord";
import { formatDate, formatQty, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { gstSplit, type Quotation } from "./shared";

type PrintQuotation = Quotation & { opp_no?: string | null; opp_season?: string | null };

/** Printable A4 quotation (/print/quotations/:id) — GST-inclusive rates with the tax split shown clearly. */
export default function QuotationPrint() {
  const { id } = useParams();
  const numId = id ? Number(id) : null;
  const { data: q, loading, error } = useRecord<PrintQuotation>("/quotations", numId);

  return (
    <PrintLayout title={q ? `Quotation ${q.quote_no}` : "Quotation"} paper="A4" backTo="/teams/leads" loading={loading} error={error}>
      {q && (
        <div className="space-y-5 text-sm">
          <PrintShopHeader heading="Quotation" />

          <div className="grid grid-cols-2 gap-6 border-b pb-4">
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Quotation For</p>
              <p className="text-base font-bold">{q.customer_name}</p>
              {q.customer_contact && <p className="text-xs">Attn: {q.customer_contact}</p>}
              {q.customer_phone && <p className="text-xs">Phone: {q.customer_phone}</p>}
              {(q.customer_address || q.customer_city) && (
                <p className="text-xs text-muted-foreground">{[q.customer_address, q.customer_city].filter(Boolean).join(", ")}</p>
              )}
              {q.party_gstin && <p className="text-xs font-mono">GSTIN: {q.party_gstin}</p>}
            </div>

            <div className="space-y-1 text-right">
              <p className="text-base font-bold font-mono">{q.quote_no}</p>
              <p className="text-xs">Date: <span className="font-medium">{formatDate(q.quote_date)}</span></p>
              <p className="text-xs">Valid until: <span className="font-medium">{formatDate(q.valid_until)}</span></p>
              <p className="text-xs">Status: <span className="font-medium">{statusLabel(q.status)}</span></p>
              {q.lead_no && <p className="text-xs text-muted-foreground">Ref: {q.lead_no}</p>}
              {q.opp_no && <p className="text-xs text-muted-foreground">Opportunity: {q.opp_no}{q.opp_season ? ` (${q.opp_season})` : ""}</p>}
              {q.created_by_name && <p className="text-xs text-muted-foreground">Prepared by: {q.created_by_name}</p>}
            </div>
          </div>

          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-y bg-muted/40">
                <th className="py-2 pl-2 pr-2 text-left text-xs font-semibold">#</th>
                <th className="py-2 px-2 text-left text-xs font-semibold">Item / Description</th>
                <th className="py-2 px-2 text-right text-xs font-semibold">Qty</th>
                <th className="py-2 px-2 text-right text-xs font-semibold">Rate (incl. GST)</th>
                <th className="py-2 px-2 text-right text-xs font-semibold">GST %</th>
                <th className="py-2 px-2 text-right text-xs font-semibold">Taxable</th>
                <th className="py-2 px-2 text-right text-xs font-semibold">GST</th>
                <th className="py-2 pl-2 pr-2 text-right text-xs font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {q.lines.map((l, i) => {
                const split = gstSplit(l.qty, l.rate, l.tax_rate);
                return (
                  <tr key={l.id ?? i}>
                    <td className="py-2 pl-2 pr-2 tabular-nums text-xs text-muted-foreground">{i + 1}</td>
                    <td className="py-2 px-2 font-medium">{l.description}</td>
                    <td className="py-2 px-2 text-right tabular-nums">{formatQty(l.qty)} {l.uom ?? "pc"}</td>
                    <td className="py-2 px-2 text-right tabular-nums">{inr(l.rate)}</td>
                    <td className="py-2 px-2 text-right tabular-nums">{l.tax_rate}%</td>
                    <td className="py-2 px-2 text-right tabular-nums">{inr(split.taxable)}</td>
                    <td className="py-2 px-2 text-right tabular-nums">{inr(split.tax)}</td>
                    <td className="py-2 pl-2 pr-2 text-right font-semibold tabular-nums">{inr(l.amount)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="flex flex-col justify-between gap-4 border-t pt-4 sm:flex-row">
            <div className="max-w-md space-y-2 text-xs">
              {q.terms && (
                <div>
                  <p className="font-semibold uppercase tracking-wider text-muted-foreground">Terms & Conditions</p>
                  <p className="mt-0.5 whitespace-pre-line">{q.terms}</p>
                </div>
              )}
              {q.notes && (
                <div>
                  <p className="font-semibold uppercase tracking-wider text-muted-foreground">Notes</p>
                  <p className="mt-0.5 whitespace-pre-line">{q.notes}</p>
                </div>
              )}
            </div>

            <div className="w-full max-w-xs space-y-1.5 text-sm sm:ml-auto">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Subtotal (before GST)</span>
                <span className="tabular-nums">{inr(q.subtotal)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">GST (included in rate)</span>
                <span className="tabular-nums">{inr(q.tax)}</span>
              </div>
              <div className="flex justify-between border-t pt-1.5 text-base font-bold">
                <span>Total (GST Inclusive)</span>
                <span className="tabular-nums">{inr(q.total)}</span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-8 pt-10 text-xs text-muted-foreground">
            <div>
              <p className="border-t pt-2">Customer Acceptance (Sign & Seal)</p>
            </div>
            <PrintSignatory />
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
