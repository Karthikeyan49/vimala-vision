import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, PrintSignatory } from "@/components/PrintLayout";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { amountInWords } from "@/lib/amountInWords";
import { formatDate, humanise, inr, monthStartIso, todayIso } from "@/lib/format";
import type { PartyStatementData } from "./Statements";

function formatSignedBalance(val: number): { amount: number; drCr: "Dr" | "Cr" | "" } {
  const n = Number(val || 0);
  if (Math.abs(n) < 0.005) return { amount: 0, drCr: "" };
  return { amount: Math.abs(n), drCr: n >= 0 ? "Dr" : "Cr" };
}

export default function StatementPrint() {
  const { partyId } = useParams<{ partyId: string }>();
  const [searchParams] = useSearchParams();
  const from = searchParams.get("from") || monthStartIso();
  const to = searchParams.get("to") || todayIso();

  const [data, setData] = useState<PartyStatementData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!partyId) return;
    setLoading(true);
    api
      .get<PartyStatementData>(`/parties/${partyId}/statement`, { from, to })
      .then((r) => setData(r.data))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, [partyId, from, to]);

  const op = data ? formatSignedBalance(data.opening) : null;
  const cl = data ? formatSignedBalance(data.closing) : null;

  return (
    <PrintLayout
      title={data ? `Statement · ${data.party.name}` : "Statement of Account"}
      paper="A4"
      backTo="/accounts/statements"
      loading={loading}
      error={error}
    >
      {data && op && cl && (
        <div className="space-y-4 text-xs">
          <PrintShopHeader heading="Statement of Account" />

          <div className="grid grid-cols-2 gap-4 border-b pb-3">
            <div>
              <p className="text-[10px] uppercase text-muted-foreground">Account Of</p>
              <p className="text-sm font-semibold">{data.party.name}</p>
              <p className="font-mono text-[11px] text-muted-foreground">Code: {data.party.code}</p>
              {data.party.address && <p className="whitespace-pre-line">{data.party.address}</p>}
              {data.party.city && <p>{[data.party.city, data.party.pin].filter(Boolean).join(" - ")}</p>}
              {data.party.gstin && <p className="font-mono">GSTIN: {data.party.gstin}</p>}
              {data.party.mobile && <p>Ph: {data.party.mobile}</p>}
            </div>
            <div className="text-right space-y-1">
              <p>
                <span className="text-muted-foreground">Period: </span>
                <span className="font-semibold">
                  {formatDate(data.from)} to {formatDate(data.to)}
                </span>
              </p>
              <p>
                <span className="text-muted-foreground">Opening Balance: </span>
                <span className="font-medium tabular-nums">
                  {inr(op.amount)} {op.drCr}
                </span>
              </p>
              <p>
                <span className="text-muted-foreground">Closing Balance: </span>
                <span className="text-sm font-bold tabular-nums">
                  {inr(cl.amount)} {cl.drCr}
                </span>
              </p>
            </div>
          </div>

          <table className="w-full border-collapse">
            <thead>
              <tr className="border-y bg-muted/40 text-left">
                <th className="py-1.5 px-2">Date</th>
                <th className="py-1.5 px-2">Type</th>
                <th className="py-1.5 px-2">Doc No</th>
                <th className="py-1.5 px-2">Particulars</th>
                <th className="py-1.5 px-2 text-right">Debit (₹)</th>
                <th className="py-1.5 px-2 text-right">Credit (₹)</th>
                <th className="py-1.5 px-2 text-right">Balance (₹)</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b bg-muted/10 italic">
                <td className="py-1.5 px-2">{formatDate(data.from)}</td>
                <td className="py-1.5 px-2">Opening</td>
                <td className="py-1.5 px-2 font-mono">—</td>
                <td className="py-1.5 px-2">Opening Balance b/f</td>
                <td className="py-1.5 px-2 text-right tabular-nums">—</td>
                <td className="py-1.5 px-2 text-right tabular-nums">—</td>
                <td className="py-1.5 px-2 text-right font-medium tabular-nums">
                  {inr(op.amount)} {op.drCr}
                </td>
              </tr>
              {data.lines.map((l, i) => {
                const b = formatSignedBalance(l.balance);
                return (
                  <tr key={i} className="border-b">
                    <td className="py-1.5 px-2 whitespace-nowrap">{formatDate(l.date)}</td>
                    <td className="py-1.5 px-2 whitespace-nowrap">{humanise(l.kind)}</td>
                    <td className="py-1.5 px-2 font-mono whitespace-nowrap">{l.doc_no}</td>
                    <td className="py-1.5 px-2">{l.narration}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{l.debit > 0 ? inr(l.debit) : "—"}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{l.credit > 0 ? inr(l.credit) : "—"}</td>
                    <td className="py-1.5 px-2 text-right font-medium tabular-nums whitespace-nowrap">
                      {inr(b.amount)} {b.drCr}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t-2 font-semibold bg-muted/20">
                <td colSpan={4} className="py-2 px-2 text-right">Period Totals & Closing Balance</td>
                <td className="py-2 px-2 text-right tabular-nums">{inr(data.total_debit)}</td>
                <td className="py-2 px-2 text-right tabular-nums">{inr(data.total_credit)}</td>
                <td className="py-2 px-2 text-right tabular-nums">
                  {inr(cl.amount)} {cl.drCr}
                </td>
              </tr>
            </tfoot>
          </table>

          <div className="rounded border bg-muted/20 px-3 py-2">
            <span className="text-muted-foreground">Closing Balance in Words {cl.drCr ? `(${cl.drCr})` : ""}: </span>
            <span className="font-medium">{amountInWords(cl.amount)}</span>
          </div>

          {(data.ageing.receivable.total > 0 || data.ageing.payable.total > 0) && (
            <div className="grid grid-cols-2 gap-4 pt-1">
              {data.ageing.receivable.total > 0 && (
                <div className="rounded border p-2">
                  <p className="font-semibold mb-1">Receivable Ageing Summary (as of {formatDate(data.to)})</p>
                  <div className="grid grid-cols-4 gap-2 text-[11px]">
                    <div>0–30d: {inr(data.ageing.receivable.b0_30)}</div>
                    <div>31–60d: {inr(data.ageing.receivable.b31_60)}</div>
                    <div>61–90d: {inr(data.ageing.receivable.b61_90)}</div>
                    <div>90+d: {inr(data.ageing.receivable.b90_plus)}</div>
                  </div>
                </div>
              )}
              {data.ageing.payable.total > 0 && (
                <div className="rounded border p-2">
                  <p className="font-semibold mb-1">Payable Ageing Summary (as of {formatDate(data.to)})</p>
                  <div className="grid grid-cols-4 gap-2 text-[11px]">
                    <div>0–30d: {inr(data.ageing.payable.b0_30)}</div>
                    <div>31–60d: {inr(data.ageing.payable.b31_60)}</div>
                    <div>61–90d: {inr(data.ageing.payable.b61_90)}</div>
                    <div>90+d: {inr(data.ageing.payable.b90_plus)}</div>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-6 pt-8 text-[11px]">
            <div className="text-muted-foreground">
              Please verify this statement and report any discrepancy within 7 days.
            </div>
            <PrintSignatory />
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
