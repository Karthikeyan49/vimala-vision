/** From an open bill to the finished one: what is due, what is still wrong, and the bill that is printed, queued and sent. */
import { isValidGstin } from "@/lib/gst";
import { inr } from "@/lib/format";
import { posDrafts, type DraftStore, type PosDraft } from "./draft";
import { cartCard, type CartView } from "./priceCart";
import { billTotals, nowLocal, posPrice, posStore, priceQty, type BillLine, type LocalBill, type PosCatalog, type PosDevice } from "./store";
import { planTenders, spendVouchers } from "./tenders";

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Every amount of the bill, as the server works them out again. */
export function billMoney(d: PosDraft) {
  const { pay } = d;
  const totals = billTotals(d.lines, d.discount);
  const balance = d.student ? d.student.available_balance ?? d.student.balance ?? 0 : 0;
  const advance = d.useAdvance && d.student ? Math.min(balance, totals.net) : 0;
  // Same-bill exchange: what came back pays first; anything over the new items is given back.
  const credit = d.exchange?.credit ?? 0;
  const creditUsed = r2(Math.min(credit, Math.max(0, totals.net - advance)));
  const moneyBack = r2(credit - creditUsed);
  const due = Math.max(0, r2(totals.net - advance - creditUsed));
  // Vouchers pay next (POS-e); the rest goes to the payment chosen.
  const vouchers = spendVouchers(pay.vouchers.map((v) => ({ code: v.code, balance: v.balance })), due);
  const voucher = r2(vouchers.reduce((t, v) => t + v.amount, 0));
  const rest = r2(due - voucher);
  const plan = pay.mode === "mixed" ? planTenders(due, "mixed", voucher, { cash: Number(pay.mixed.cash || 0), upi: Number(pay.mixed.upi || 0), card: Number(pay.mixed.card || 0), account: Number(pay.mixed.account || 0) }) : null;
  const cash = plan ? plan.cash : pay.mode === "cash" ? rest : pay.mode === "split" ? Math.min(rest, Number(pay.cashPart || 0)) : 0;
  const upi = plan ? plan.upi : pay.mode === "upi" ? rest : pay.mode === "split" ? Math.max(0, +(rest - cash).toFixed(2)) : 0;
  return {
    ...totals, balance, advance, creditUsed, moneyBack, due, vouchers, voucher, rest, cash, upi,
    card: plan ? plan.card : pay.mode === "card" ? rest : 0, account: plan ? plan.account : pay.mode === "account" ? rest : 0,
    /** Mixed amounts that do not add up: positive is still to pay, negative is too much. */
    short: plan ? plan.short : 0,
    change: cash > 0 && pay.tendered ? r2(Number(pay.tendered) - cash) : 0,
  };
}
export type BillMoney = ReturnType<typeof billMoney>;

export interface BillProblem { message: string; at?: "gstin" | "discount" | "tender" | "card" | "account" }
interface CheckAt { device: PosDevice; network: boolean; needsShift: boolean; canGiveBack: boolean }

/** What stops the bill before anything is paid: its items, its customer and its discount. */
export function checkItems(d: PosDraft, view: CartView, at: Pick<CheckAt, "device" | "network" | "needsShift">): BillProblem | null {
  if (d.customerGstin?.trim() && !isValidGstin(d.customerGstin)) return { message: "Enter a valid customer GSTIN.", at: "gstin" };
  if (at.needsShift) return { message: "Open a shift on this counter before completing the sale." };
  const gone = d.sets.find((s) => !view.bundles.some((b) => b.id === s.bundle_id));
  if (gone) return { message: `${gone.name} is unavailable for this school.` };
  const unpriced = d.lines.find((line) => {
    const item = view.items.find((it) => it.id === line.variant_id);
    if (!item || view.school && item.school_id && view.school !== item.school_id) return true;
    return !(line.piece_code && (line.sticker_rate ?? 0) > 0) && !posPrice(item, view.school, priceQty(line, d.lines, view.items));
  });
  if (unpriced) return { message: `${unpriced.label} has no price for this school and quantity.` };
  if (!at.network && at.device.offline_policy === "block") return { message: "This counter needs the network to complete a sale." };
  if (d.discount > 0 && !d.discReason.trim()) return { message: "Give a reason for the discount (F7)", at: "discount" };
  return null;
}

/** The first thing that stops the bill, and warnings that do not. Stock is not checked here: the server decides. */
export function checkBill(d: PosDraft, money: BillMoney, view: CartView, at: CheckAt): { problem: BillProblem | null; warnings: string[] } {
  const { pay, exchange } = d;
  const warnings: string[] = [];
  const problem = checkItems(d, view, at) ?? ((): BillProblem | null => {
    if (pay.mode !== "upi" && pay.tendered && Number(pay.tendered) < money.cash) return { message: "Tendered cash is less than the cash due", at: "tender" };
    if (exchange && !at.network) return { message: "An exchange needs the network — the first bill is checked as it is now." };
    if (money.moneyBack > 0.004 && !at.canGiveBack) return { message: `The return is worth ${inr(money.moneyBack)} more than the new items — a supervisor gives money back.` };
    if (money.voucher > 0 && !at.network) return { message: "Credit vouchers need the network — remove them (Alt+V) or wait for the connection." };
    if (money.card > 0 && !pay.cardRef.trim() && at.network) return { message: "Enter the last 4 digits or the approval number from the card slip", at: "card" };
    if (money.account > 0 && !pay.account) return { message: "Choose the customer who pays later", at: "account" };
    if (money.account > 0 && pay.account && money.account > pay.account.available + 0.004 && at.network) warnings.push(`${pay.account.name} has only ${inr(pay.account.available)} of credit left — the server decides.`);
    if (Math.abs(money.short) >= 0.01) return { message: money.short > 0 ? `${inr(money.short)} is still not covered` : `The amounts are ${inr(-money.short)} more than the bill` };
    return null;
  })();
  return { problem, warnings };
}

/** The finished bill, with the id and receipt number it keeps for good. */
export function buildBill(d: PosDraft, attempt: Pick<LocalBill, "local_id" | "bill_no">, at: { catalog: PosCatalog; cashier: string; shiftId: number | null; offline: boolean }): LocalBill {
  const m = billMoney(d);
  const { pay, student } = d;
  return {
    ...attempt, billed_at: nowLocal(), offline: at.offline, shift_id: at.shiftId,
    school_id: student?.school_id ?? d.school, customer_name: student?.name ?? (d.walkIn.name || null), customer_phone: student?.phone ?? (d.walkIn.phone || null),
    loyalty_card_no: cartCard(d) || null,
    ...(d.customerGstin?.trim() ? { customer_gstin: d.customerGstin.trim().toUpperCase() } : {}),
    ...(m.account > 0 && pay.account ? { party_gstin: pay.account.gstin, party_state: pay.account.state_code } : {}),
    business_state: at.catalog.business.state_code,
    lines: d.lines.map((line) => {
      const hsn = at.catalog.items.find((item) => item.id === line.variant_id)?.hsn_code;
      return hsn ? { ...line, hsn_code: hsn } : line;
    }),
    discount: d.discount, discount_reason: d.discReason || null,
    payment_type: m.due === 0 && m.creditUsed > 0 ? "exchange" : m.due === 0 && m.advance > 0 ? "advance" : pay.mode, cash_amount: m.cash, upi_amount: m.upi, upi_ref: pay.upiRef || null, tendered: pay.tendered ? Number(pay.tendered) : null,
    card_amount: m.card, card_ref: m.card > 0 ? pay.cardRef.trim() || null : null, account_amount: m.account, party_id: m.account > 0 ? pay.account?.id ?? null : null, party_name: m.account > 0 ? pay.account?.name ?? null : null,
    vouchers: m.vouchers, voucher_amount: m.voucher,
    print_count: 1, net: m.net, cashier: at.cashier,
    customer_type: student ? student.kind ?? "student" : "walk_in", student, advance_amount: m.advance, salesperson_id: d.salesId, salesperson: (at.catalog.salespeople ?? []).find((p) => p.id === d.salesId)?.name ?? null,
    bundles: d.sets, exchange: d.exchange, exchange_credit: m.creditUsed,
    ...(d.offersOk ? { offers_ok: true } : {}),
  };
}

/** The server may have taken this bill and its answer was lost. The goods are with the customer, so it goes up as an offline sale — except where only the server may say yes. */
export function lostReply(bill: LocalBill, device: PosDevice): { bill: LocalBill; unconfirmed: boolean } {
  const unconfirmed = Boolean(bill.exchange || (bill.voucher_amount ?? 0) > 0 || device.offline_policy === "block");
  return { bill: unconfirmed ? bill : { ...bill, offline: true }, unconfirmed };
}

/** Write something down; when this counter's storage is full, old receipts kept for reprint make room (the server has those bills). */
export function saveOrMakeRoom(deviceId: number, write: () => boolean): boolean {
  if (write()) return true;
  posStore.trimRecent(deviceId, 5);
  return write();
}

/** Put a bill in the queue of this counter, once. False when it could not be written down. */
export function queueBill(deviceId: number, bill: LocalBill): boolean {
  const queue = posStore.queue(deviceId);
  if (queue.some((x) => x.bill.local_id === bill.local_id)) return true;
  if (!saveOrMakeRoom(deviceId, () => posStore.setQueue(deviceId, [...queue, { bill, status: "pending", tries: 0 }]))) return false;
  // This is only the reprint cache. The complete receipt is already durable in the queue.
  saveOrMakeRoom(deviceId, () => posStore.pushRecent(deviceId, { bill, sync: "queued" }));
  return true;
}

/**
 * Bills that were being sent when the page closed. The server may or may not have them, so each goes to the queue with the id,
 * number and items it was sent with: a bill the server already has is answered "duplicate", never made twice.
 * `stuck` could not be written to the queue (storage full): it stays as it is and is tried again when the page opens next.
 */
export function recoverSending(device: PosDevice, store: DraftStore = posDrafts(device.id)): { moved: LocalBill[]; stuck: LocalBill[] } {
  const moved: LocalBill[] = [], stuck: LocalBill[] = [];
  for (const d of store.mine()) {
    if (d.status !== "sending" || !d.frozen || store.inFlight.has(d.id)) continue;
    const bill = d.frozen;
    // Closed between the answer (or the queue) and the clearing of the draft: it is already settled.
    const settled = posStore.recent(device.id).some((r) => r.bill.local_id === bill.local_id && r.sync !== "rejected" && r.sync !== "queued") || posStore.queue(device.id).some((q) => q.bill.local_id === bill.local_id);
    if (!settled) {
      if (!queueBill(device.id, bill)) { stuck.push(bill); continue; }
      moved.push(bill);
    }
    store.drop(d.id);
  }
  return { moved, stuck };
}

/** The item list after a sale, so the next offline bill sees the right stock and a sold piece is not offered again. */
export function catalogAfterSale(catalog: PosCatalog, lines: BillLine[]): PosCatalog {
  const pieces = new Set(lines.map((l) => l.piece_code?.toUpperCase()).filter(Boolean) as string[]);
  return {
    ...catalog,
    items: catalog.items.map((i) => { const sold = lines.filter((l) => l.variant_id === i.id).reduce((s, l) => s + l.qty, 0); return sold ? { ...i, available: +(i.available - sold).toFixed(3) } : i; }),
    ...(catalog.piece_barcodes && pieces.size ? { piece_barcodes: catalog.piece_barcodes.filter((p) => !pieces.has(p.code.toUpperCase())) } : {}),
  };
}
