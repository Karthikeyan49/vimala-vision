import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { PrintLayout, PrintShopHeader } from "@/components/PrintLayout";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { qty, UOM_LONG } from "@/lib/units";
import { downloadStallSettlementCsv } from "./stallSettlementCsv";

export interface SettlementRow {
  variant_id: number;
  label: string;
  item_name: string;
  size: string | null;
  variant_sku: string;
  uom: string;
  opening: number;
  sent_in: number;
  sold: number;
  returned: number;
  cut_out: number;
  cut_in: number;
  trial: number;
  damaged: number;
  damaged_at_close: number;
  sent_back: number;
  other_adj: number;
  should_be_there: number;
  counted: number | null;
  difference: number | null;
}

export interface SettlementTotal {
  uom: string;
  opening: number;
  sent_in: number;
  sold: number;
  returned: number;
  cut_out: number;
  cut_in: number;
  trial: number;
  damaged: number;
  sent_back: number;
  other_adj: number;
  should_be_there: number;
  counted: number | null;
  difference: number | null;
}

export interface SettlementShift {
  id: number;
  shift_no: string;
  status: string;
  opened_at: string;
  closed_at: string | null;
  cashier_name: string;
  closed_by_name: string | null;
  approved_by_name: string | null;
  opening_float: number;
  expected_cash: number | null;
  counted_cash: number | null;
  drops: number;
  paid_in: number;
  paid_out: number;
  variance: number | null;
}

export interface StallSettlementData {
  event: {
    id: number;
    event_no: string;
    status: "planned" | "open" | "closing" | "closed";
    school_name: string;
    school_code: string;
    location_name: string;
    location_code: string;
    location_address: string | null;
    open_date: string;
    close_date: string | null;
    closed_at: string | null;
    opened_by_name: string | null;
    closed_by_name: string | null;
    return_transfer_no: string | null;
    close_note: string | null;
  };
  window: { from: string; to: string };
  ledger_ok: boolean;
  rows: SettlementRow[];
  totals: SettlementTotal[];
  sales: {
    totals: {
      bills: number;
      net: number;
      returns: number;
      return_docs: number;
      net_after_returns: number;
      tender_diff: number;
    };
    modes: { key: string; label: string; amount: number }[];
  };
  cash: {
    shifts_count: number;
    opening_float: number;
    expected_cash: number | null;
    counted_cash: number | null;
    drops: number;
    paid_in: number;
    paid_out: number;
    cash_handed_over: number | null;
    variance: number | null;
    shifts: SettlementShift[];
  };
  people: {
    opened_by_name: string | null;
    counted_by_name: string | null;
    checked_by_name: string | null;
    approval_request_no: string | null;
    approval_status: string | null;
    approval_decided_at: string | null;
  };
  printed_at: string;
  printed_by: string | null;
}

function fmtCell(v: number | null, uom: string): string {
  if (v === null) return "—";
  if (Math.abs(v) < 0.0005) return "0";
  return qty(v, uom);
}

function fmtDiff(v: number | null, uom: string): string {
  if (v === null) return "—";
  if (Math.abs(v) < 0.0005) return "0";
  return `${v > 0 ? "+" : ""}${qty(v, uom)}`;
}

export default function StallSettlementPrint() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<StallSettlementData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    setError(null);
    api
      .get<StallSettlementData>(`/stalls/${id}/settlement`)
      .then((r) => setData(r.data))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, [id]);

  const e = data?.event;

  const handleCsv = async () => {
    if (!e) return;
    setDownloading(true);
    try {
      await downloadStallSettlementCsv(e.id, e.event_no);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <PrintLayout
      title={e ? `Stall Settlement Sheet · ${e.event_no}` : "Stall Settlement Sheet"}
      paper="A4"
      orientation="landscape"
      backTo={e ? `/schools/stalls/${e.id}` : "/schools/stalls"}
      loading={loading}
      error={error}
      actions={
        e && (
          <Button size="sm" variant="outline" onClick={() => void handleCsv()} disabled={downloading}>
            <Download className="h-4 w-4" /> Export CSV
          </Button>
        )
      }
    >
      {data && e && (
        <div className="space-y-4 text-xs text-foreground">
          <PrintShopHeader heading="Stall Settlement Sheet">
            <p>
              <span className="text-muted-foreground">Stall: </span>
              <span className="font-mono font-bold">{e.event_no}</span>
            </p>
            <p>
              <span className="text-muted-foreground">Status: </span>
              <span className="font-semibold uppercase">{e.status}</span>
            </p>
            {e.return_transfer_no && (
              <p>
                <span className="text-muted-foreground">Return transfer: </span>
                <span className="font-mono font-medium">{e.return_transfer_no}</span>
              </p>
            )}
          </PrintShopHeader>

          <div className="grid grid-cols-2 gap-4 border-b border-border pb-3 print:grid-cols-3 sm:grid-cols-3">
            <div className="space-y-0.5">
              <p className="text-[10px] uppercase text-muted-foreground">School</p>
              <p className="text-sm font-semibold">{e.school_name}</p>
              <p className="font-mono text-[11px] text-muted-foreground">{e.school_code}</p>
            </div>
            <div className="space-y-0.5">
              <p className="text-[10px] uppercase text-muted-foreground">Location</p>
              <p className="font-semibold">
                {e.location_name} <span className="font-mono font-normal text-muted-foreground">({e.location_code})</span>
              </p>
              {e.location_address && <p className="text-muted-foreground">{e.location_address}</p>}
            </div>
            <div className="space-y-0.5 sm:text-right print:text-right">
              <p>
                <span className="text-muted-foreground">Dates: </span>
                {formatDate(e.open_date)} to {e.close_date ? formatDate(e.close_date) : "—"}
              </p>
              <p>
                <span className="text-muted-foreground">Window: </span>
                {formatDateTime(data.window.from)} to {formatDateTime(data.window.to)}
              </p>
              <p>
                <span className="text-muted-foreground">Printed: </span>
                {formatDateTime(data.printed_at)}
                {data.printed_by ? ` · ${data.printed_by}` : ""}
              </p>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Stock by item and size
              </h2>
              {!data.ledger_ok && (
                <span className="font-semibold text-destructive">Ledger check: stock differs</span>
              )}
            </div>
            <table className="w-full border-collapse text-[10px]">
              <thead>
                <tr className="border-y border-border bg-muted/40 text-left">
                  <th className="px-1.5 py-1.5">Item / size</th>
                  <th className="px-1.5 py-1.5">Unit</th>
                  <th className="px-1.5 py-1.5 text-right">Opening</th>
                  <th className="px-1.5 py-1.5 text-right">Sent</th>
                  <th className="px-1.5 py-1.5 text-right">Sold</th>
                  <th className="px-1.5 py-1.5 text-right">Returned</th>
                  <th className="px-1.5 py-1.5 text-right">Cut out</th>
                  <th className="px-1.5 py-1.5 text-right">Cut in</th>
                  <th className="px-1.5 py-1.5 text-right">Trial</th>
                  <th className="px-1.5 py-1.5 text-right">Damaged</th>
                  <th className="px-1.5 py-1.5 text-right">Sent back</th>
                  <th className="px-1.5 py-1.5 text-right">Other adj</th>
                  <th className="px-1.5 py-1.5 text-right">Should be there</th>
                  <th className="px-1.5 py-1.5 text-right">Counted</th>
                  <th className="px-1.5 py-1.5 text-right">Difference</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.length === 0 ? (
                  <tr>
                    <td colSpan={15} className="border-b border-border px-2 py-4 text-center text-muted-foreground">
                      No stock movements at this stall.
                    </td>
                  </tr>
                ) : (
                  data.rows.map((r) => (
                    <tr key={r.variant_id} className="border-b border-border">
                      <td className="px-1.5 py-1">
                        <span className="font-medium">{r.label}</span>
                        <span className="block font-mono text-[9px] text-muted-foreground">{r.variant_sku}</span>
                      </td>
                      <td className="px-1.5 py-1 text-muted-foreground">{UOM_LONG[r.uom] ?? r.uom}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{fmtCell(r.opening, r.uom)}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{fmtCell(r.sent_in, r.uom)}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{fmtCell(r.sold, r.uom)}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{fmtCell(r.returned, r.uom)}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{fmtCell(r.cut_out, r.uom)}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{fmtCell(r.cut_in, r.uom)}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{fmtCell(r.trial, r.uom)}</td>
                      <td className={`px-1.5 py-1 text-right tabular-nums ${r.damaged > 0 ? "font-semibold text-warning" : ""}`}>
                        {fmtCell(r.damaged, r.uom)}
                      </td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{fmtCell(r.sent_back, r.uom)}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{fmtDiff(r.other_adj, r.uom)}</td>
                      <td className="px-1.5 py-1 text-right font-medium tabular-nums">{fmtCell(r.should_be_there, r.uom)}</td>
                      <td className="px-1.5 py-1 text-right font-medium tabular-nums">{fmtCell(r.counted, r.uom)}</td>
                      <td
                        className={`px-1.5 py-1 text-right font-semibold tabular-nums ${
                          r.difference !== null && r.difference < -0.0005
                            ? "text-destructive"
                            : r.difference !== null && r.difference > 0.0005
                              ? "text-warning"
                              : ""
                        }`}
                      >
                        {fmtDiff(r.difference, r.uom)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {data.totals.length > 0 && (
                <tfoot>
                  {data.totals.map((t) => (
                    <tr key={t.uom} className="border-b border-foreground/30 bg-muted/30 font-semibold">
                      <td className="px-1.5 py-1.5">Total ({UOM_LONG[t.uom] ?? t.uom})</td>
                      <td className="px-1.5 py-1.5">{t.uom}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtCell(t.opening, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtCell(t.sent_in, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtCell(t.sold, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtCell(t.returned, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtCell(t.cut_out, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtCell(t.cut_in, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtCell(t.trial, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtCell(t.damaged, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtCell(t.sent_back, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtDiff(t.other_adj, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtCell(t.should_be_there, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtCell(t.counted, t.uom)}</td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums">{fmtDiff(t.difference, t.uom)}</td>
                    </tr>
                  ))}
                </tfoot>
              )}
            </table>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 print:grid-cols-2">
            <div className="space-y-1">
              <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Money by mode ({data.sales.totals.bills} bill{data.sales.totals.bills === 1 ? "" : "s"})
              </h2>
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr className="border-y border-border bg-muted/40 text-left">
                    <th className="px-2 py-1">Mode</th>
                    <th className="px-2 py-1 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sales.modes.map((m) => (
                    <tr key={m.key} className="border-b border-border">
                      <td className="px-2 py-1">{m.label}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{inr(m.amount)}</td>
                    </tr>
                  ))}
                  <tr className="border-b border-border font-semibold">
                    <td className="px-2 py-1">Bill total</td>
                    <td className="px-2 py-1 text-right tabular-nums">{inr(data.sales.totals.net)}</td>
                  </tr>
                  <tr className="border-b border-border">
                    <td className="px-2 py-1">
                      Returns
                      {data.sales.totals.return_docs > 0
                        ? ` (${data.sales.totals.return_docs})`
                        : ""}
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {data.sales.totals.returns > 0 ? `−${inr(data.sales.totals.returns)}` : inr(0)}
                    </td>
                  </tr>
                  <tr className="border-b border-foreground/30 bg-muted/30 font-bold">
                    <td className="px-2 py-1.5">Net after returns</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{inr(data.sales.totals.net_after_returns)}</td>
                  </tr>
                  {Math.abs(data.sales.totals.tender_diff) > 0.005 && (
                    <tr className="border-b border-border text-warning">
                      <td className="px-2 py-1">Tender difference</td>
                      <td className="px-2 py-1 text-right tabular-nums">{inr(data.sales.totals.tender_diff)}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="space-y-1">
              <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Cash handed over
              </h2>
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr className="border-y border-border bg-muted/40 text-left">
                    <th className="px-2 py-1">Item</th>
                    <th className="px-2 py-1 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-border">
                    <td className="px-2 py-1">Opening float</td>
                    <td className="px-2 py-1 text-right tabular-nums">{inr(data.cash.opening_float)}</td>
                  </tr>
                  <tr className="border-b border-border">
                    <td className="px-2 py-1">Expected cash</td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {data.cash.expected_cash !== null ? inr(data.cash.expected_cash) : "—"}
                    </td>
                  </tr>
                  <tr className="border-b border-border">
                    <td className="px-2 py-1">Cash counted at shift close</td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {data.cash.counted_cash !== null ? inr(data.cash.counted_cash) : "—"}
                    </td>
                  </tr>
                  <tr className="border-b border-border">
                    <td className="px-2 py-1">Cash drops</td>
                    <td className="px-2 py-1 text-right tabular-nums">{inr(data.cash.drops)}</td>
                  </tr>
                  <tr className="border-b border-foreground/30 bg-muted/30 font-bold">
                    <td className="px-2 py-1.5">Cash handed over</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {data.cash.cash_handed_over !== null ? inr(data.cash.cash_handed_over) : "—"}
                    </td>
                  </tr>
                  <tr className="border-b border-border">
                    <td className="px-2 py-1">Cash variance</td>
                    <td
                      className={`px-2 py-1 text-right tabular-nums ${
                        data.cash.variance !== null && Math.abs(data.cash.variance) > 0.004
                          ? "font-semibold text-destructive"
                          : ""
                      }`}
                    >
                      {data.cash.variance !== null ? inr(data.cash.variance) : "—"}
                    </td>
                  </tr>
                </tbody>
              </table>
              {data.cash.shifts_count === 0 && (
                <p className="text-[10px] text-muted-foreground">No shifts opened at this stall.</p>
              )}
            </div>
          </div>

          {data.cash.shifts.length > 0 && (
            <div className="space-y-1">
              <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Shifts
              </h2>
              <table className="w-full border-collapse text-[10px]">
                <thead>
                  <tr className="border-y border-border bg-muted/40 text-left">
                    <th className="px-1.5 py-1">Shift</th>
                    <th className="px-1.5 py-1">Cashier</th>
                    <th className="px-1.5 py-1">Closed by</th>
                    <th className="px-1.5 py-1">Approved by</th>
                    <th className="px-1.5 py-1 text-right">Float</th>
                    <th className="px-1.5 py-1 text-right">Expected</th>
                    <th className="px-1.5 py-1 text-right">Counted</th>
                    <th className="px-1.5 py-1 text-right">Drops</th>
                    <th className="px-1.5 py-1 text-right">Variance</th>
                  </tr>
                </thead>
                <tbody>
                  {data.cash.shifts.map((s) => (
                    <tr key={s.id} className="border-b border-border">
                      <td className="px-1.5 py-1 font-mono">{s.shift_no}</td>
                      <td className="px-1.5 py-1">{s.cashier_name}</td>
                      <td className="px-1.5 py-1">{s.closed_by_name ?? "—"}</td>
                      <td className="px-1.5 py-1">{s.approved_by_name ?? "—"}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{inr(s.opening_float)}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{s.expected_cash !== null ? inr(s.expected_cash) : "—"}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{s.counted_cash !== null ? inr(s.counted_cash) : "—"}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{inr(s.drops)}</td>
                      <td className="px-1.5 py-1 text-right tabular-nums">{s.variance !== null ? inr(s.variance) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {e.close_note && (
            <p className="rounded border border-border bg-muted/20 px-2.5 py-1.5 text-[11px]">
              <span className="font-semibold">Close note: </span>
              {e.close_note}
            </p>
          )}

          <div className="grid grid-cols-3 gap-8 pt-8 text-[11px]">
            <div>
              <p className="text-muted-foreground">Counted by</p>
              <p className="font-semibold">{data.people.counted_by_name ?? "—"}</p>
              <div className="h-8" />
              <p className="border-t border-foreground/40 pt-1 text-muted-foreground">Signature &amp; date</p>
            </div>
            <div>
              <p className="text-muted-foreground">Checked by</p>
              <p className="font-semibold">
                {data.people.checked_by_name ?? "—"}
                {data.people.approval_request_no ? (
                  <span className="ml-1 font-mono text-[10px] font-normal text-muted-foreground">
                    ({data.people.approval_request_no})
                  </span>
                ) : null}
              </p>
              <div className="h-8" />
              <p className="border-t border-foreground/40 pt-1 text-muted-foreground">Signature &amp; date</p>
            </div>
            <div className="text-right">
              <p className="text-muted-foreground">Opened by</p>
              <p className="font-semibold">{data.people.opened_by_name ?? "—"}</p>
              <div className="h-8" />
              <p className="border-t border-foreground/40 pt-1 text-muted-foreground">School representative signature</p>
            </div>
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
