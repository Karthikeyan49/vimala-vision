/**
 * How one counter bill is paid (docs/ERP-GAP-ANALYSIS.md POS-b / POS-e) — pure maths, shared by the sale
 * screen and tested without it. The server does the same sums (PosController::postBill), so what the
 * cashier sees is what is stored:
 *
 *   due        = net − student advance − exchange credit
 *   vouchers   are spent first, each limited to its balance and to what is still due
 *   the rest   goes to the chosen payment: cash, UPI, card or on account — or, in "mixed", to the amounts typed
 */
export type PayMode = "cash" | "upi" | "card" | "account" | "mixed";

export const NOTES = [500, 200, 100, 50, 20, 10, 5, 2, 1] as const;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** { "500": 3, "100": 2 } → 1700. Blank / invalid counts are zero. */
export function denomTotal(counts: Record<string, string | number | undefined>): number {
  return r2(NOTES.reduce((s, d) => s + d * Math.max(0, Math.floor(Number(counts[String(d)] ?? 0)) || 0), 0));
}

/** The counts as the server wants them: only the notes that were counted, as whole numbers. */
export function denomPayload(counts: Record<string, string | number | undefined>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of NOTES) {
    const n = Math.max(0, Math.floor(Number(counts[String(d)] ?? 0)) || 0);
    if (n > 0) out[String(d)] = n;
  }
  return out;
}

export interface VoucherUse { code: string; balance: number }

/** Spend vouchers in the order given against `due`; each takes min(its balance, what is left). */
export function spendVouchers(vouchers: VoucherUse[], due: number): { code: string; amount: number }[] {
  let left = Math.max(0, r2(due));
  const out: { code: string; amount: number }[] = [];
  for (const v of vouchers) {
    const use = r2(Math.min(v.balance, left));
    if (use <= 0) continue;
    out.push({ code: v.code, amount: use });
    left = r2(left - use);
  }
  return out;
}

export interface TenderPlan {
  cash: number; upi: number; card: number; account: number; voucher: number;
  /** Money still not covered (mixed amounts that do not add up) — positive = short, negative = over. */
  short: number;
}

/**
 * Split what is due over the tenders. `mixed` carries the typed cash / UPI / card / account amounts;
 * the other modes put everything not covered by vouchers on their one tender.
 */
export function planTenders(due: number, mode: PayMode, vouchers: number, mixed: { cash: number; upi: number; card: number; account: number } = { cash: 0, upi: 0, card: 0, account: 0 }): TenderPlan {
  const voucher = r2(Math.min(Math.max(0, vouchers), Math.max(0, due)));
  const rest = Math.max(0, r2(due - voucher));
  const none = { cash: 0, upi: 0, card: 0, account: 0 };
  if (mode === "mixed") {
    const t = { cash: r2(mixed.cash), upi: r2(mixed.upi), card: r2(mixed.card), account: r2(mixed.account) };
    return { ...t, voucher, short: r2(rest - t.cash - t.upi - t.card - t.account) };
  }
  return { ...none, [mode]: rest, voucher, short: 0 } as TenderPlan;
}

/**
 * The payment_type and amounts to send. Old shapes stay as they were: plain cash / UPI / cash + UPI
 * (`split`) bills look exactly like before; anything with card, account or vouchers is the new `mixed` or its own type.
 */
export function paymentFor(mode: PayMode, p: TenderPlan, hasVouchers: boolean): "cash" | "upi" | "split" | "card" | "account" | "mixed" {
  if (mode === "mixed") return !hasVouchers && p.card <= 0 && p.account <= 0 && p.cash > 0 && p.upi > 0 ? "split" : "mixed";
  return mode;
}

/** The credit left to a customer on the counter's list. */
export function creditLeft(limit: number, owes: number): number {
  return r2(limit - owes);
}
