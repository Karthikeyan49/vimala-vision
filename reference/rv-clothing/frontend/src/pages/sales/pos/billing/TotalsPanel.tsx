import type { BillMoney } from "@/lib/pos/bill";
import type { PosDraft } from "@/lib/pos/draft";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { panelBox } from "./ChoiceBox";
import { EditBox } from "./EditBox";

// eslint-disable-next-line react-refresh/only-export-components
export const DISCOUNT_ID = "bill-discount";
// eslint-disable-next-line react-refresh/only-export-components
export const REASON_ID = "bill-reason";
const n2 = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The money of the bill. The discount is given in per cent or in rupees, with its reason; paise stay as they are. */
export function TotalsPanel({ d, money, canDiscount, onDiscount, onReason, onCode, onDone }: {
  d: PosDraft; money: BillMoney; canDiscount: boolean; onDiscount: (text: string, kind: "pct" | "amount") => boolean; onReason: (v: string) => void; onCode: (code: string) => void; onDone: () => void;
}) {
  const locked = d.status !== "open" || !canDiscount || !d.lines.length;
  const offers = Math.round(d.lines.reduce((s, l) => s + (l.promo_discount ?? 0), 0) * 100) / 100;
  const pct = d.discount && money.discountable ? String(Math.round(d.discount / money.discountable * 10000) / 100) : "";
  // After the discount its reason, after the reason the payment.
  const enter = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || e.repeat) return;
    e.preventDefault();
    window.setTimeout(() => { const why = document.getElementById(REASON_ID) as HTMLInputElement | null; if (why && !why.value.trim() && document.activeElement !== why) why.focus(); else onDone(); }, 0);
  };
  const box = cn(panelBox, "text-right tabular-nums");
  const title = canDiscount ? undefined : "A discount on the bill needs a supervisor";
  const minus = (label: string, n: number) => n > 0.004 && <><dt className="text-muted-foreground">{label}</dt><dd className="text-right tabular-nums">−{n2(n)}</dd></>;
  return (
    <dl role="group" aria-label="Totals" className="grid content-start grid-cols-[minmax(0,1fr)_7rem] items-center gap-x-3 gap-y-1.5 text-sm">
      <dt className="text-muted-foreground">Total amount</dt><dd className="text-right tabular-nums">{n2(money.subtotal)}</dd>
      {offers > 0 && <><dt className="text-success">Offers, already taken off</dt><dd className="text-right tabular-nums text-success">{n2(offers)}</dd></>}
      <dt className="flex items-center gap-2 text-muted-foreground"><span aria-hidden>Discount</span>
        <span className="flex items-center gap-1"><EditBox id={DISCOUNT_ID} aria-label="Discount per cent" inputMode="decimal" placeholder="0" title={title} readOnly={locked} className={cn(box, "w-14")} value={pct} onCommit={(t) => onDiscount(t, "pct")} onCode={onCode} onKey={enter} />%</span></dt>
      <dd><EditBox aria-label="Discount amount" inputMode="decimal" placeholder="0.00" title={title} readOnly={locked} className={box} value={d.discount ? n2(d.discount) : ""} onCommit={(t) => onDiscount(t, "amount")} onCode={onCode} onKey={enter} /></dd>
      {d.discount > 0 && <dd className="col-span-2"><input id={REASON_ID} aria-label="Reason for the discount" placeholder="Reason for the discount" maxLength={120} disabled={d.status !== "open"} className={cn(panelBox, !d.discReason.trim() && "border-destructive")} value={d.discReason} onChange={(e) => onReason(e.target.value)} onKeyDown={enter} /></dd>}
      <dt className="border-t pt-1.5 font-semibold">Bill amount <span className="font-normal text-muted-foreground">(GST {n2(money.tax)} inside)</span></dt>
      <dd data-bill-amount="" className="border-t pt-1.5 text-right text-lg font-semibold tabular-nums text-primary">{n2(money.net)}</dd>
      {minus("From advance", money.advance)}{minus(`Exchange ${d.exchange?.bill_no ?? ""}`, money.creditUsed)}{minus("Credit voucher", money.voucher)}
      {money.rest !== money.net && <><dt className="font-semibold">To pay</dt><dd className="text-right font-semibold tabular-nums">{n2(money.rest)}</dd></>}
      {money.moneyBack > 0.004 && <dd className="col-span-2 rounded-md bg-amber-50 px-2 py-1 font-medium text-amber-800">Give back to the customer {inr(money.moneyBack)}</dd>}
    </dl>
  );
}
