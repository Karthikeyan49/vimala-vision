import { Input } from "@/components/ui/input";
import { formatDateTime, inr } from "@/lib/format";
import { denomTotal, NOTES } from "@/lib/pos/tenders";
import { MOVE_LABEL } from "@/lib/pos/cashSync";
import { NumberStepper } from "@/components/forms";

/** Shared by the POS shift controls, the Shifts & Cash screen and the X / Z prints (POS-a). */

export interface ShiftRow {
  id: number; shift_no: string; device_id: number; device_name: string; device_code: string; location_id: number; location_name: string; user_id: number; cashier_name: string;
  opened_at: string; opening_float: number; opening_denoms: Record<string, number> | null; status: "open" | "closed" | "approved"; closed_at: string | null;
  closing_denoms: Record<string, number> | null; counted_cash: number | null; counted_upi: number | null; counted_card: number | null;
  expected_cash: number | null; expected_upi: number | null; expected_card: number | null; variance: number | null; variance_reason: string | null;
  z_no: number | null; z_label: string | null; closed_by_name: string | null; approved_by_name: string | null; approved_at?: string | null; notes?: string | null;
}
export interface ShiftFigures {
  bills: number; items: number; gross: number; line_discounts: number; bill_discounts: number; discounts: number; tax: number; net: number;
  overrides: number; needs_review: number; offline_bills: number; upi_unverified: number;
  returns: { count: number; value: number; cash_refunds: number; vouchers: number; account_offset: number };
  voids: { count: number; value: number };
  tenders: { cash: number; upi: number; card: number; advance: number; exchange: number; voucher: number; on_account: number };
  advances: { cash_in: number; upi_in: number; cash_out: number; upi_out: number };
  movements: { count: number; paid_in: number; paid_out: number; drops: number };
  cash: { opening_float: number; cash_sales: number; cash_refunds: number; advance_in: number; advance_out: number; order_in?: number; paid_in: number; paid_out: number; drops: number; expected: number };
  expected: { cash: number; upi: number; card: number };
  cashiers: { name: string; bills: number; net: number }[];
}
export interface CashMove {
  id: number; entry_no: string; type: "paid_in" | "paid_out" | "drop"; amount: number; category: string | null; reason: string | null; to_account_name?: string | null;
  by_name?: string | null; created_at: string; late?: boolean;
}


/** Note counts typed per denomination, with the running total. Tab moves from note to note. */
export function DenomCounter({ counts, onChange, autoFocus }: { counts: Record<string, string>; onChange: (c: Record<string, string>) => void; autoFocus?: boolean }) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {NOTES.map((n, i) => (
          <div key={n} className="flex items-center justify-between gap-1.5 rounded-md border bg-card px-2 py-1 text-sm">
            <span className="w-12 shrink-0 text-right font-semibold tabular-nums">₹{n} <span className="font-normal text-muted-foreground">×</span></span>
            <NumberStepper autoFocus={autoFocus && i === 0} aria-label={`Number of ₹${n} ${n >= 20 ? "notes" : "coins"}`} min={0} max={99999} value={counts[String(n)] ?? ""}
              onChange={(v) => onChange({ ...counts, [String(n)]: v })} />
          </div>
        ))}
      </div>
      <p className="text-right text-sm">Counted <strong className="text-lg tabular-nums">{inr(denomTotal(counts))}</strong></p>
    </div>
  );
}

/** The figures of a shift as the X / Z report shows them. */
export function FiguresTable({ f, compact = false }: { f: ShiftFigures; compact?: boolean }) {
  const row = (label: string, value: number | string, opts: { bold?: boolean; minus?: boolean; muted?: boolean } = {}) => (
    <div key={label} className={`flex justify-between gap-3 ${opts.bold ? "font-semibold" : ""} ${opts.muted ? "text-muted-foreground" : ""}`}>
      <span>{label}</span><span className="tabular-nums">{typeof value === "number" ? `${opts.minus && value ? "− " : ""}${inr(value)}` : value}</span>
    </div>
  );
  const tenders = Object.entries(f.tenders).filter(([, v]) => v);
  return (
    <div className={`grid gap-4 ${compact ? "" : "sm:grid-cols-2"} text-sm`}>
      <div className="space-y-0.5">
        <p className="text-xs font-semibold uppercase text-muted-foreground">Sales</p>
        {row("Bills", String(f.bills))}{row("Pieces", String(f.items))}
        {row("Gross", f.gross)}{f.discounts ? row("Discounts", f.discounts, { minus: true }) : null}
        {row("Net sales", f.net, { bold: true })}{row("GST included", f.tax, { muted: true })}
        {f.returns.count ? row(`Returns (${f.returns.count})`, f.returns.value, { minus: true }) : null}
        {f.voids.count ? row(`Voided bills (${f.voids.count})`, f.voids.value, { muted: true }) : null}
        {f.overrides ? row("Price changes", String(f.overrides), { muted: true }) : null}
        {f.needs_review ? row("Bills to review", String(f.needs_review), { muted: true }) : null}
        {f.upi_unverified ? row("UPI to verify", String(f.upi_unverified), { muted: true }) : null}
        <p className="pt-2 text-xs font-semibold uppercase text-muted-foreground">Paid by</p>
        {tenders.length ? tenders.map(([k, v]) => row({ cash: "Cash", upi: "UPI", card: "Card", advance: "Student advance", exchange: "Exchange credit", voucher: "Credit vouchers", on_account: "On account" }[k] ?? k, v)) : row("—", 0, { muted: true })}
      </div>
      <div className="space-y-0.5">
        <p className="text-xs font-semibold uppercase text-muted-foreground">Cash drawer</p>
        {row("Opening float", f.cash.opening_float)}{row("Cash sales", f.cash.cash_sales)}
        {f.cash.advance_in ? row("Advances taken in cash", f.cash.advance_in) : null}
        {f.cash.order_in ? row("Order payments in cash", f.cash.order_in) : null}
        {f.cash.paid_in ? row("Cash in", f.cash.paid_in) : null}
        {f.cash.cash_refunds ? row("Cash refunds", f.cash.cash_refunds, { minus: true }) : null}
        {f.cash.advance_out ? row("Advance refunds", f.cash.advance_out, { minus: true }) : null}
        {f.cash.paid_out ? row("Cash out", f.cash.paid_out, { minus: true }) : null}
        {f.cash.drops ? row("Drops", f.cash.drops, { minus: true }) : null}
        {row("Expected in the drawer", f.cash.expected, { bold: true })}
        <p className="pt-2 text-xs font-semibold uppercase text-muted-foreground">Expected other</p>
        {row("UPI", f.expected.upi)}{row("Card", f.expected.card)}
        {f.cashiers.length > 1 && <>
          <p className="pt-2 text-xs font-semibold uppercase text-muted-foreground">By cashier</p>
          {f.cashiers.map((c) => row(`${c.name} (${c.bills})`, c.net))}
        </>}
      </div>
    </div>
  );
}

export function MovesList({ moves }: { moves: CashMove[] }) {
  if (!moves.length) return <p className="text-sm text-muted-foreground">No cash in, out or drops in this shift.</p>;
  return (
    <div className="divide-y rounded-md border text-sm">
      {moves.map((m) => (
        <div key={m.id} className="flex items-center justify-between gap-3 px-3 py-1.5">
          <span className="min-w-0"><span className="font-medium">{MOVE_LABEL[m.type]}</span>{m.category ? ` · ${m.category}` : ""}{m.to_account_name ? ` → ${m.to_account_name}` : ""}
            <span className="block truncate text-[11px] text-muted-foreground" title={`${m.entry_no} · ${formatDateTime(m.created_at)}${m.by_name ? ` · ${m.by_name}` : ""}${m.reason ? ` · ${m.reason}` : ""}${m.late ? " · entered after the close" : ""}`}>{m.entry_no} · {formatDateTime(m.created_at)}{m.by_name ? ` · ${m.by_name}` : ""}{m.reason ? ` · ${m.reason}` : ""}{m.late ? " · entered after the close" : ""}</span></span>
          <span className={`shrink-0 font-semibold tabular-nums ${m.type === "paid_in" ? "text-emerald-700" : ""}`}>{m.type === "paid_in" ? "+" : "−"} {inr(m.amount)}</span>
        </div>
      ))}
    </div>
  );
}
