import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader } from "@/components/PrintLayout";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { amountInWords } from "@/lib/amountInWords";
import { formatDate, inr } from "@/lib/format";
import type { NoteDetail } from "./Notes";

export default function NotePrint() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<NoteDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    api
      .get<NoteDetail>(`/notes/${id}`)
      .then((r) => setData(r.data))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, [id]);

  const heading = data?.doc_type === "debit_note" ? "GST DEBIT NOTE" : "GST CREDIT NOTE";

  return (
    <PrintLayout
      title={data ? `${heading} · ${data.invoice_no}` : "Credit / Debit Note"}
      paper="A4"
      backTo="/accounts/notes"
      loading={loading}
      error={error}
    >
      {data && (
        <div className="space-y-4 text-xs">
          <PrintShopHeader heading={heading} />

          <div className="grid grid-cols-2 gap-4 border-b pb-3">
            <div>
              <p className="text-[10px] uppercase text-muted-foreground">Issued To</p>
              <p className="text-sm font-semibold">{data.party_name || "Customer"}</p>
              {data.party_address && <p className="whitespace-pre-line">{data.party_address}</p>}
              {data.party_city && <p>{[data.party_city, data.party_pin].filter(Boolean).join(" - ")}</p>}
              <p className="font-mono">GSTIN: {data.party_gstin || "Unregistered"}</p>
              {data.party_mobile && <p>Ph: {data.party_mobile}</p>}
            </div>
            <div className="text-right space-y-1">
              <p>
                <span className="text-muted-foreground">Note No: </span>
                <span className="font-mono font-bold text-sm">{data.invoice_no}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Note Date: </span>
                <span className="font-semibold">{formatDate(data.invoice_date)}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Place of Supply: </span>
                <span>{data.place_of_supply_label}</span>
              </p>
              {data.ref && (
                <p>
                  <span className="text-muted-foreground">Original Invoice: </span>
                  <span className="font-mono font-semibold">
                    {data.ref.invoice_no} ({formatDate(data.ref.invoice_date)})
                  </span>
                </p>
              )}
              {data.reason_label && (
                <p>
                  <span className="text-muted-foreground">Reason: </span>
                  <span>{data.reason_label}</span>
                </p>
              )}
            </div>
          </div>

          <table className="w-full border-collapse">
            <thead>
              <tr className="border-y bg-muted/40 text-left">
                <th className="py-1.5 px-2">#</th>
                <th className="py-1.5 px-2">Description / Particulars</th>
                <th className="py-1.5 px-2">HSN</th>
                <th className="py-1.5 px-2 text-right">Qty</th>
                <th className="py-1.5 px-2 text-right">GST %</th>
                <th className="py-1.5 px-2 text-right">Taxable (₹)</th>
                <th className="py-1.5 px-2 text-right">GST (₹)</th>
                <th className="py-1.5 px-2 text-right">Total (₹)</th>
              </tr>
            </thead>
            <tbody>
              {data.lines.map((l, i) => (
                <tr key={i} className="border-b">
                  <td className="py-1.5 px-2">{i + 1}</td>
                  <td className="py-1.5 px-2">{l.desc}</td>
                  <td className="py-1.5 px-2 font-mono">{l.hsn || "—"}</td>
                  <td className="py-1.5 px-2 text-right tabular-nums">{l.qty > 0 ? `${l.qty} ${l.uqc}` : "—"}</td>
                  <td className="py-1.5 px-2 text-right tabular-nums">{l.rate}%</td>
                  <td className="py-1.5 px-2 text-right tabular-nums">{inr(l.taxable)}</td>
                  <td className="py-1.5 px-2 text-right tabular-nums">{inr(l.tax)}</td>
                  <td className="py-1.5 px-2 text-right font-medium tabular-nums">{inr(l.taxable + l.tax)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="grid grid-cols-2 gap-4 pt-2">
            <div className="space-y-2">
              <div className="rounded border bg-muted/20 px-3 py-2">
                <span className="text-muted-foreground">Amount in Words: </span>
                <span className="font-medium">{amountInWords(data.total)}</span>
              </div>
              {data.remarks && (
                <div className="text-[11px] text-muted-foreground">
                  <strong>Remarks:</strong> {data.remarks}
                </div>
              )}
            </div>
            <div className="space-y-1 text-right">
              <div className="flex justify-between px-2">
                <span className="text-muted-foreground">Taxable Amount:</span>
                <span className="tabular-nums font-medium">{inr(data.taxable)}</span>
              </div>
              {data.intra ? (
                <>
                  <div className="flex justify-between px-2">
                    <span className="text-muted-foreground">CGST:</span>
                    <span className="tabular-nums">{inr(data.cgst)}</span>
                  </div>
                  <div className="flex justify-between px-2">
                    <span className="text-muted-foreground">SGST:</span>
                    <span className="tabular-nums">{inr(data.sgst)}</span>
                  </div>
                </>
              ) : (
                <div className="flex justify-between px-2">
                  <span className="text-muted-foreground">IGST:</span>
                  <span className="tabular-nums">{inr(data.igst)}</span>
                </div>
              )}
              <div className="flex justify-between border-t pt-1.5 px-2 text-sm font-bold">
                <span>Total Note Value:</span>
                <span className="tabular-nums">{inr(data.total)}</span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-6 pt-10 text-[11px]">
            <div className="text-muted-foreground">
              Subject to Karur jurisdiction.
            </div>
            <div className="text-right">
              <p className="font-medium">For {data.business.name}</p>
              <div className="h-10" />
              <p className="border-t pt-1 text-muted-foreground">{data.business.signatory || "Authorised Signatory"}</p>
            </div>
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
