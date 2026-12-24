import { useParams, useSearchParams } from "react-router-dom";
import { PrintLayout } from "@/components/PrintLayout";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDateTime, inr } from "@/lib/format";
import { MOVE_LABEL } from "@/lib/pos/cashSync";
import type { CashMove, ShiftFigures, ShiftRow } from "./shiftParts";

interface Report { kind: "X" | "Z"; shift: ShiftRow; figures: ShiftFigures; cash: CashMove[]; business: { name: string | null; address: string | null; phone: string | null; gstin: string | null }; printed_at: string }

/** The X (so far) or Z (at the close) report of a shift, at receipt width like the bill print. `?kind=x` for X. */
export default function ShiftReportPrint() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const kind = params.get("kind") === "x" ? "x" : "z";
  const { data: r, loading, error } = useLoad(() => api.get<Report>(kind === "x" ? `/pos/shifts/${id}/x-report` : `/pos/shifts/${id}/z-report`), [id, kind]);
  const f = r?.figures;
  const line = (label: string, v: number | string, bold = false, key?: string | number) => <p key={key ?? label} className={`flex justify-between ${bold ? "font-bold" : ""}`}><span>{label}</span><span>{typeof v === "number" ? inr(v) : v}</span></p>;
  return (
    <PrintLayout title={r ? `${r.kind} report · ${r.shift.shift_no}` : "Shift report"} paper="A5" backTo="/sales/shifts" loading={loading} error={error}>
      {r && f && (
        <div className="mx-auto max-w-[19rem] space-y-2 font-mono text-xs">
          <div className="text-center"><p className="text-base font-bold">{r.business.name}</p><p>{r.business.address}</p>{r.business.gstin && <p>GSTIN {r.business.gstin}</p>}</div>
          <div className="border-y border-dashed py-1 text-center">
            <p className="text-sm font-bold">{r.kind === "Z" ? `Z REPORT ${r.shift.z_label ?? ""}` : "X REPORT (not a close)"}</p>
            <p>{r.shift.device_name} · {r.shift.location_name}</p>
            <p>Shift {r.shift.shift_no} · {r.shift.cashier_name}</p>
            <p>Opened {formatDateTime(r.shift.opened_at)}</p>
            {r.shift.closed_at && <p>Closed {formatDateTime(r.shift.closed_at)}</p>}
          </div>
          <div className="space-y-0.5">
            {line("Bills", String(f.bills))}{line("Pieces", String(f.items))}{line("Gross", f.gross)}
            {f.discounts > 0 && line("Discounts", -f.discounts)}{line("NET SALES", f.net, true)}{line("GST included", f.tax)}
            {f.returns.count > 0 && line(`Returns (${f.returns.count})`, -f.returns.value)}{f.voids.count > 0 && line(`Voids (${f.voids.count})`, f.voids.value)}
          </div>
          <div className="space-y-0.5 border-t border-dashed pt-1">
            <p className="font-bold">TENDERS</p>
            {f.tenders.cash > 0 && line("Cash", f.tenders.cash)}{f.tenders.upi > 0 && line("UPI", f.tenders.upi)}{f.tenders.card > 0 && line("Card", f.tenders.card)}
            {f.tenders.voucher > 0 && line("Vouchers", f.tenders.voucher)}{f.tenders.on_account > 0 && line("On account", f.tenders.on_account)}
            {f.tenders.advance > 0 && line("Student advance", f.tenders.advance)}{f.tenders.exchange > 0 && line("Exchange", f.tenders.exchange)}
          </div>
          <div className="space-y-0.5 border-t border-dashed pt-1">
            <p className="font-bold">CASH DRAWER</p>
            {line("Opening float", f.cash.opening_float)}{line("+ Cash sales", f.cash.cash_sales)}
            {f.cash.advance_in > 0 && line("+ Advances", f.cash.advance_in)}{(f.cash.order_in ?? 0) > 0 && line("+ Order payments", f.cash.order_in ?? 0)}{f.cash.paid_in > 0 && line("+ Cash in", f.cash.paid_in)}
            {f.cash.cash_refunds > 0 && line("− Refunds", f.cash.cash_refunds)}{f.cash.advance_out > 0 && line("− Advance refunds", f.cash.advance_out)}
            {f.cash.paid_out > 0 && line("− Cash out", f.cash.paid_out)}{f.cash.drops > 0 && line("− Drops", f.cash.drops)}
            {line("EXPECTED CASH", f.cash.expected, true)}
            {r.kind === "Z" && r.shift.counted_cash !== null && <>
              {line("Counted cash", r.shift.counted_cash)}
              {r.shift.counted_upi !== null && line(`UPI (expected ${inr(r.shift.expected_upi ?? 0)})`, r.shift.counted_upi)}
              {r.shift.counted_card !== null && line(`Card (expected ${inr(r.shift.expected_card ?? 0)})`, r.shift.counted_card)}
              {line("DIFFERENCE", r.shift.variance ?? 0, true)}
              {r.shift.variance_reason && <p>Reason: {r.shift.variance_reason}</p>}
            </>}
          </div>
          {r.cash.length > 0 && (
            <div className="space-y-0.5 border-t border-dashed pt-1">
              <p className="font-bold">CASH IN / OUT</p>
              {r.cash.map((m) => line(`${MOVE_LABEL[m.type]}${m.category ? ` · ${m.category}` : ""}`, m.type === "paid_in" ? m.amount : -m.amount, false, m.id))}
            </div>
          )}
          {f.cashiers.length > 1 && <div className="space-y-0.5 border-t border-dashed pt-1"><p className="font-bold">BY CASHIER</p>{f.cashiers.map((c, i) => line(`${c.name} (${c.bills})`, c.net, false, i))}</div>}
          <p className="border-t border-dashed pt-1 text-center">Printed {formatDateTime(r.printed_at)}</p>
          {r.kind === "Z" && <p className="pt-6 text-center">Cashier ________ · Supervisor ________</p>}
        </div>
      )}
    </PrintLayout>
  );
}
