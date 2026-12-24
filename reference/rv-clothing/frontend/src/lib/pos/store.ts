/**
 * The POS device's own memory (SRS §8, blueprint SL-02 "OFFLINE POS"):
 *
 *   device    which POS device this browser is (location, receipt prefix, policy)
 *   catalog   items, prices and last-known available stock for offline billing
 *   seq       the next local receipt number — prefix-000123, never colliding
 *             with another device because every device has its own prefix
 *   queue     bills made but not yet confirmed by the server, in billing order.
 *             A bill leaves the queue only when the server answers accepted /
 *             needs review / duplicate; a refused one stays, with the reason.
 *   recent    the last bills made here, for reprint without a network
 *   held      carts put aside (Hold bill)
 *
 * Kept in localStorage: it survives restarts and closing the tab. Every bill
 * carries a local_id (UUID), so uploading it twice is harmless (the server
 * answers "duplicate").
 */
import { newIdempotencyKey } from "@/lib/api/client";

import type { PosOffer } from "./promotions";

export interface PosDevice {
  id: number; device_code: string; name: string; location_id: number; location_name: string; location_type: string;
  receipt_prefix: string; printer_type: string; printer_name: string | null; offline_policy: "allow_review" | "block"; last_receipt_no: string | null;
}
export interface PosItem {
  hsn_code?: string | null; rack?: string | null; godown_available?: number;
  id: number; variant_sku: string; size: string | null; colour: string | null; tier: string | null; barcode: string | null; item_id: number; sku: string; name: string;
  print_name?: string | null;
  item_type: string; uom: string; category: string; school_id: number | null; wearer?: string | null; tax_rate: number | null; stock_tracked: boolean; label: string;
  available: number; rate: number; price_rule_id: number | null; tax_included: boolean; discount_cap: number | null;
  sales_discount_pct?: number | null; lock_discount?: boolean; loyalty_discount_pct?: number | null;
  barcode_per_piece?: boolean;
  short_name?: string | null;
  /** A quantity price counts all sizes of the item on the bill. */
  pool_sizes?: boolean;
  /** A garment dearer than tax_limit (before GST, one piece) takes tax_above %. */
  tax_limit?: number; tax_above?: number;
  price_breaks?: PosPrice[];
  school_prices?: Record<number, PosPrice[]>;
}

type PosPrice = Pick<PosItem, "rate" | "price_rule_id" | "tax_included" | "discount_cap"> & { min_qty: number };

export function posPrice(item: PosItem, school: number | null, qty: number): PosPrice | undefined {
  if (school && item.school_id && school !== item.school_id) return undefined;
  const prices = (school ? item.school_prices?.[school] : undefined) ?? item.price_breaks;
  if (!prices) return item.rate > 0 ? { ...item, min_qty: 0 } : undefined;
  for (let i = prices.length - 1; i >= 0; i--) {
    if (prices[i].min_qty <= qty) return prices[i];
  }
}
/** The pieces a quantity price looks at for this line: all sizes of the item together, as the server does (Pricing::quantities). */
export function priceQty(line: { variant_id: number; qty: number }, lines: { variant_id: number; qty: number; bundle_ref?: string | null }[], items: PosItem[]): number {
  const item = items.find((i) => i.id === line.variant_id);
  if (!item?.pool_sizes) return line.qty;
  const sizes = new Set(items.filter((i) => i.item_id === item.item_id).map((i) => i.id));
  return +lines.reduce((s, l) => s + (!l.bundle_ref && sizes.has(l.variant_id) ? l.qty : 0), 0).toFixed(3) || line.qty;
}
/** A set / package (MD-06): one price, its parts leave stock as normal lines. */
export interface PosBundle {
  id: number; code: string; name: string; kind: "set" | "package"; tier: string | null; school_id: number | null; size: string | null; barcode: string | null; price: number;
  /** A package for every branch of a school group (brief v2 I6). */
  school_group_id?: number | null;
  /** A package assembled ahead (brief v2 S3): sold as its own stock item, not as its parts. */
  stocked?: boolean; variant_id?: number | null;
  parts: { variant_id: number; qty: number }[]; available: number;
}
export function posBundleEligible(bundle: PosBundle, schoolId: number | null, groupId: number | null): boolean {
  return (bundle.school_id == null || bundle.school_id === schoolId) &&
    (bundle.school_group_id == null || bundle.school_group_id === groupId);
}
export interface PosSalesperson { id: number; code: string; name: string; commission_pct: number }
/** The device's open shift (kept on the device so the banner and offline cash entries know it). */
export interface PosShift {
  id: number; shift_no: string; device_id: number; location_id: number; user_id: number; cashier_name?: string; opened_at: string; opening_float: number;
  status: "open" | "closed" | "approved"; device_name?: string; z_no?: number | null; z_label?: string | null;
}
export interface DropTarget { id: number; code: string; name: string; type: string }
/** A fabric roll at this counter with its metres left (brief v2 I2): a metre sale names the roll it is cut from. */
export interface PosRoll { roll_id: number; roll_no: string; barcode: string; variant_id: number; lot_no: string; metres: number; shade: string | null; width_in: number | null }
export interface PosCatalog {
  device: PosDevice; channel: string; items: PosItem[]; schools: { id: number; name: string; group_id?: number | null }[];
  stall_school_id?: number | null;
  rolls?: PosRoll[];
  /** Supplier and pack barcodes (brief v2 I8): a scan finds the variant; a pack barcode stands for pack_qty units. */
  alt_barcodes?: { barcode: string; variant_id: number; pack_qty: number }[];
  /** Bundle tags start with this: refused at the counter — the pieces are sold, not the bundle. */
  bundle_tag_prefix?: string;
  /** Per-piece unique barcodes currently in stock at this counter's location. */
  /** A piece's own sticker code; it sells at the price printed on it (sale_rate) when there is one. */
  piece_barcodes?: { code: string; variant_id: number; sale_rate?: number | null }[];
  /** Offers in force here (brief v2 S1); the counter picks those for the bill's school and works them out offline too. */
  promotions?: PosOffer[];
  /** Corporate clients: their staff are billed as "Corporate" customers. */
  clients?: { id: number; name: string }[];
  bundles?: PosBundle[]; salespeople?: PosSalesperson[];
  shift?: PosShift | null; cash_categories?: string[]; drop_targets?: DropTarget[];
  policy: { allow_split_tender: boolean; offline_policy: string; can_discount: boolean; can_collect_advance?: boolean; can_add_student?: boolean;
    can_override_price?: boolean; can_void?: boolean; can_cash_out?: boolean; can_return?: boolean; cash_out_limit?: number; credit_check_mode?: string; require_open_shift?: boolean; max_discount_pct?: number };
  business: { state_code?: string; name: string | null; address: string | null; phone: string | null; gstin: string | null; footer: string | null; logo?: string | null };
  generated_at: string;
}
export interface BillLine {
  hsn_code?: string | null;
  variant_id: number; label: string; print_name?: string | null; uom: string; qty: number; rate: number; discount: number;
  discount_pct?: number | null; discount_reason?: string | null; loyalty_discount?: number; lock_discount?: boolean;
  tax_rate: number; tax_included: boolean;
  tax_limit?: number; tax_above?: number;
  /** Parts of one set sale share a ref; the set's name is printed above them. */
  bundle_ref?: string | null; bundle_id?: number | null; bundle_name?: string | null;
  /** Cut fabric: which school / pattern it is for. */
  note?: string | null;
  /** Cut fabric: the roll (stock lot) it was cut from, chosen at the counter. */
  lot_no?: string | null; roll_no?: string | null;
  /** The offer the line takes and its share of the benefit (lib/pos/promotions.ts). */
  promotion_id?: number | null; promo_discount?: number; promotion_name?: string | null;
  /** The price rule's rate when the cashier changed the price (needs a reason; a supervisor's key). */
  original_rate?: number | null; price_reason?: string | null;
  /** Optional salesperson override for this line (when unset, inherits the bill's salesperson). */
  salesperson_id?: number | null; salesperson_name?: string | null;
  /** For another child than the bill's (one bill for two children, same school). */
  student_id?: number | null; student_name?: string | null;
  /** Unique sticker code when the item carries one barcode per piece. */
  piece_code?: string | null;
  sticker_rate?: number | null;
}
/** The kinds of customer on file: a school's student, a corporate client's staff member, a regular customer. */
export type CustomerKind = "student" | "corporate" | "regular";
/** A customer as typed at the counter (found or added by the server on sync), or picked online. */
export interface PosStudent {
  /** Missing on a bill held before the three kinds: a student. */
  kind?: CustomerKind;
  party_id?: number | null; client_name?: string | null; department?: string | null; designation?: string | null;
  id?: number | null; school_id: number | null; school_name?: string | null; name: string; admission_no?: string | null; dhobi_no?: string | null; loyalty_card_no?: string | null;
  gender?: "male" | "female" | "other" | null; class_name?: string | null; parent_name?: string | null; phone?: string | null; balance?: number | null;
  available_balance?: number | null; pending_refund_amount?: number | null;
  /** A known student's details corrected at the counter (class moved up, parent's name added): saved with the bill. */
  updates?: StudentUpdates | null;
}
export type StudentUpdates = Partial<Pick<PosStudent, "class_name" | "gender" | "parent_name" | "admission_no" | "dhobi_no" | "loyalty_card_no" | "phone" | "department" | "designation">>;
export interface LocalBill {
  customer_gstin?: string; party_gstin?: string | null; party_state?: string | null; business_state?: string;
  /** The customer said yes to offers on this mobile. */
  offers_ok?: boolean;
  local_id: string; bill_no: string; billed_at: string; offline: boolean; school_id: number | null; customer_name: string | null; customer_phone: string | null; loyalty_card_no?: string | null;
  lines: BillLine[]; discount: number; discount_reason: string | null; payment_type: "cash" | "upi" | "split" | "advance" | "exchange" | "card" | "account" | "mixed"; cash_amount: number; upi_amount: number; upi_ref: string | null;
  /** Card (slip reference), credit vouchers and on-account (a customer approved for credit) — see lib/pos/tenders.ts. */
  card_amount?: number; card_ref?: string | null; account_amount?: number; party_id?: number | null; party_name?: string | null;
  vouchers?: { code: string; amount: number }[]; voucher_amount?: number;
  tendered: number | null; print_count: number; net: number; cashier: string;
  customer_type?: "walk_in" | CustomerKind; student?: PosStudent | null; advance_amount?: number;
  salesperson_id?: number | null; salesperson?: string | null;
  bundles?: { ref: string; bundle_id: number; qty: number; name: string; price: number; swaps?: Record<number, number> }[];
  /** Same-bill exchange: what came back from an earlier bill; its value pays this one. Online only. */
  exchange?: PosExchange | null;
  exchange_credit?: number;
  shift_id?: number | null;
}
export interface PosExchange {
  bill_id: number; bill_no: string; reason: string; condition: "to_check" | "resellable" | "damaged";
  lines: { source_line_id: number; qty: number; label: string; uom: string; value: number; piece_codes?: string[] }[];
  credit: number;
  allowed_by?: string; barcode_present?: boolean | null;
}
/** Cash in / out / drop made at the counter, queued with the bills when offline. */
export interface CashEntry {
  local_id: string; shift_id: number; type: "paid_in" | "paid_out" | "drop"; amount: number; category: string | null; reason: string | null; to_account_id: number | null; at: string;
}
export interface QueuedCash { entry: CashEntry; status: "pending" | "rejected"; message?: string; tries: number }
export interface QueuedBill { bill: LocalBill; status: "pending" | "rejected"; message?: string; tries: number; errors?: Record<string, string | string[]> }
export interface RecentBill { bill: LocalBill; server_id?: number; sync: "queued" | "accepted" | "needs_review" | "duplicate" | "rejected"; message?: string }
export interface HeldCart {
  customer_gstin?: string;
  id: string; at: string; school_id: number | null; customer_name: string; customer_phone?: string; loyalty_card_no?: string | null;
  lines: BillLine[]; student?: PosStudent | null; salesperson_id?: number | null; bundles?: LocalBill["bundles"];
  discount?: number; discount_reason?: string; exchange?: PosExchange | null; use_advance?: boolean;
  pending_attempt?: { local_id: string; bill_no: string; approval_id?: number | null } | null;
  tender?: {
    mode: "cash" | "upi" | "split" | "card" | "account" | "mixed"; cashPart: string; tendered: string; upiRef: string; cardRef: string;
    mixed: { cash: string; upi: string; card: string; account: string };
    account: { gstin?: string | null; state_code?: string | null; id: number; name: string; code: string; available: number; exposure: number; credit_limit: number; mobile: string | null } | null;
    vouchers: { id: number; code: string; balance: number; amount: number; status: string; expires_on: string | null; customer_name: string | null }[];
  };
}

const K = { device: "rv_pos_device", catalog: (d: number) => `rv_pos_catalog_${d}`, seq: (d: number) => `rv_pos_seq_${d}`, queue: (d: number) => `rv_pos_queue_${d}`, recent: (d: number) => `rv_pos_recent_${d}`, held: (d: number) => `rv_pos_held_${d}`, shift: (d: number) => `rv_pos_shift_${d}`, cash: (d: number) => `rv_pos_cash_${d}` };

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch { return false; }
}

const billNo = (d: PosDevice, n: number) => `${d.receipt_prefix}-${String(n).padStart(6, "0")}`;

/** Serialize changes to the receipt counter and queue across browser tabs. */
export function withCounterLock<T>(id: number, work: () => T, name = "write"): Promise<T> {
  return navigator.locks ? navigator.locks.request(`rv_pos_${name}_${id}`, work) : Promise.resolve(work());
}

function sequence(d: PosDevice) {
  const last = d.last_receipt_no?.startsWith(d.receipt_prefix + "-") ? Number(d.last_receipt_no.slice(d.receipt_prefix.length + 1)) : 0;
  return Math.max((last || 0) + 1, read<number>(K.seq(d.id), 1));
}

export const posStore = {
  device: (): PosDevice | null => read<PosDevice | null>(K.device, null),
  setDevice: (d: PosDevice | null) => {
    if (!d) { try { localStorage.removeItem(K.device); return true; } catch { return false; } }
    // Only nextBillNo advances the sequence. A late catalogue fetch must never put it back.
    return write(K.device, d);
  },
  catalog: (deviceId: number): PosCatalog | null => read<PosCatalog | null>(K.catalog(deviceId), null),
  setCatalog: (deviceId: number, c: PosCatalog) => write(K.catalog(deviceId), c),
  /** The number the next bill will get, only to show it: `nextBillNo` takes it. */
  peekBillNo: (d: PosDevice): string => billNo(d, sequence(d)),
  /** Takes the next receipt number for this device and moves the counter on; null when that cannot be written down (the number would be used twice). */
  nextBillNo: (d: PosDevice): string | null => {
    const n = sequence(d);
    return write(K.seq(d.id), n + 1) ? billNo(d, n) : null;
  },
  queue: (deviceId: number): QueuedBill[] => read<QueuedBill[]>(K.queue(deviceId), []),
  setQueue: (deviceId: number, q: QueuedBill[]) => write(K.queue(deviceId), q),
  recent: (deviceId: number): RecentBill[] => read<RecentBill[]>(K.recent(deviceId), []),
  pushRecent: (deviceId: number, r: RecentBill) => {
    const list = read<RecentBill[]>(K.recent(deviceId), []).filter((x) => x.bill.local_id !== r.bill.local_id);
    return write(K.recent(deviceId), [r, ...list].slice(0, 60));
  },
  updateRecent: (deviceId: number, localId: string, patch: Partial<RecentBill>) => {
    return write(K.recent(deviceId), read<RecentBill[]>(K.recent(deviceId), []).map((x) => (x.bill.local_id === localId ? { ...x, ...patch } : x)));
  },
  /** Keep only the newest receipts for reprint (those the server does not have yet always stay). */
  trimRecent: (deviceId: number, keep: number) => {
    return write(K.recent(deviceId), read<RecentBill[]>(K.recent(deviceId), []).filter((r, i) => i < keep || r.sync === "queued" || r.sync === "rejected"));
  },
  shift: (deviceId: number): PosShift | null => read<PosShift | null>(K.shift(deviceId), null),
  setShift: (deviceId: number, s: PosShift | null) => { if (!s) { try { localStorage.removeItem(K.shift(deviceId)); } catch { /* ignore */ } } else write(K.shift(deviceId), s); },
  cashQueue: (deviceId: number): QueuedCash[] => read<QueuedCash[]>(K.cash(deviceId), []),
  setCashQueue: (deviceId: number, q: QueuedCash[]) => write(K.cash(deviceId), q),
  held: (deviceId: number): HeldCart[] => read<HeldCart[]>(K.held(deviceId), []),
  setHeld: (deviceId: number, h: HeldCart[]) => write(K.held(deviceId), h),
  newLocalId: (): string => newIdempotencyKey(),
};

/** Display name for cart & bills: items.print_name (with variant attributes) when set, else label/name. */
export function itemDisplayLabel(item: Pick<PosItem, "label" | "print_name" | "size" | "colour" | "tier">): string {
  const pn = item.print_name?.trim();
  if (!pn) return item.label;
  return [pn, item.size, item.colour, item.tier].filter(Boolean).join(" · ");
}

export function billLineDisplayLabel(l: Pick<BillLine, "label" | "print_name">): string {
  return l.print_name?.trim() || l.label;
}

export function formatLoyaltyBanner(cardNo: string | null | undefined, saving: number): string | null {
  const c = cardNo?.trim();
  if (!c || saving <= 0.004) return null;
  const tail = c.length > 4 ? c.slice(-4) : c;
  const fmt = saving.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `Loyalty card ••${tail}: saved ₹${fmt}`;
}

/**
 * Recompute manual + loyalty discounts on a line so `discount = manual + loyalty_discount`.
 * Respects `lock_discount` (zero manual discount), re-scales `%` discounts when quantity changes, and keeps `discount <= gross`.
 */
export function computeLineDiscounts(
  l: BillLine,
  item: Pick<PosItem, "lock_discount" | "loyalty_discount_pct"> | undefined,
  hasLoyaltyCard: boolean,
): BillLine {
  if (l.bundle_ref) return l;
  const locked = Boolean(l.lock_discount ?? item?.lock_discount);
  const gross = Math.round(l.qty * l.rate * 100) / 100;
  let manual = 0;
  let nextPct = l.discount_pct ?? null;
  let nextReason = l.discount_reason ?? null;
  if (locked) {
    manual = 0;
    nextPct = null;
    nextReason = null;
  } else if (nextPct != null && nextPct > 0) {
    manual = Math.round((gross * nextPct / 100) * 100) / 100;
  } else {
    manual = Math.max(0, Math.round((l.discount - (l.loyalty_discount ?? 0)) * 100) / 100);
  }
  manual = Math.min(manual, gross);
  const loyPct = hasLoyaltyCard ? Number(item?.loyalty_discount_pct ?? 0) : 0;
  const loyalty = loyPct > 0 ? Math.min(Math.round((gross * loyPct / 100) * 100) / 100, Math.max(0, Math.round((gross - manual) * 100) / 100)) : 0;
  const discount = Math.round((manual + loyalty) * 100) / 100;
  return {
    ...l,
    lock_discount: locked || undefined,
    discount,
    discount_pct: nextPct,
    discount_reason: nextReason,
    loyalty_discount: loyalty,
  };
}

// PHP rounds the gross amount, then the line and its GST, before sharing a bill discount.
// Work in paise at each boundary so a half paisa such as 1.005 rounds up as on the server.
function rounded(n: number) {
  return Math.round(n + Number.EPSILON * Math.max(1, Math.abs(n)) * 2);
}

function lineMoney(l: BillLine) {
  const gross = l.qty * l.rate;
  const discounts = l.discount + (l.promo_discount ?? 0);
  const rate = lineTaxRate(l, gross - discounts);
  const net = rounded(gross * 100) - rounded(discounts * 100);
  const tax = l.tax_included ? net - rounded(net * 100 / (100 + rate)) : rounded(net * rate / 100);
  return { total: l.tax_included ? net : net + tax, tax, rate, locked: l.lock_discount };
}

export function lineTotal(l: BillLine): number {
  return lineMoney(l).total / 100;
}
/** The GST % of a line at this net amount: a garment above the limit takes the higher rate (Pricing::slab). */
export function lineTaxRate(l: BillLine, net: number): number {
  if (!l.tax_limit || !l.tax_above || !l.tax_rate || l.qty <= 0) return l.tax_rate;
  const each = l.tax_included ? (net / l.qty) * 100 / (100 + l.tax_rate) : net / l.qty;
  return rounded(each * 100) / 100 > l.tax_limit + 0.004 ? l.tax_above : l.tax_rate;
}
export function billTotals(lines: BillLine[], billDiscount: number) {
  const amounts = lines.map(lineMoney);
  const subtotal = amounts.reduce((sum, a) => sum + a.total, 0);
  const discountable = amounts.reduce((sum, a) => sum + (a.locked ? 0 : a.total), 0);
  const discount = rounded(billDiscount * 100);
  const base = discountable && discount <= discountable ? discountable : subtotal;
  let weight = 0, allocated = 0, tax = 0;
  amounts.forEach((a, i) => {
    // PosController::postBill allocates cumulative shares. A leftover paisa belongs to the next line.
    if (base === subtotal || !a.locked) weight += a.total;
    const next = base ? rounded(discount * weight / base) : 0;
    const share = next - allocated;
    allocated = next;
    if (!a.total) return;
    const total = a.total - share;
    const rate = lines[i].tax_included && share ? lineTaxRate(lines[i], total / 100) : a.rate;
    // When a bill discount crosses the garment slab the server backs tax out again at the lower rate.
    tax += rate === a.rate ? a.tax * total / a.total : total * rate / (100 + rate);
  });
  return { subtotal: subtotal / 100, discountable: discountable / 100, tax: rounded(tax) / 100, net: Math.max(0, subtotal - discount) / 100 };
}

/** The server payload for one bill (POST /pos/sync). */
export function toSync(b: LocalBill) {
  const st = b.student ?? null;
  const cardNo = b.loyalty_card_no || st?.loyalty_card_no || null;
  return {
    local_id: b.local_id, bill_no: b.bill_no, billed_at: b.billed_at, offline: b.offline, school_id: b.school_id, customer_name: b.customer_name, customer_phone: b.customer_phone,
    ...(b.customer_gstin ? { customer_gstin: b.customer_gstin } : {}),
    shift_id: b.shift_id,
    loyalty_card_no: cardNo,
    customer_type: b.customer_type ?? "walk_in", student_id: st?.id ?? null,
    // A customer typed at the counter (no id yet): the server finds them (school ID, employee ID, or same name on the same mobile) or adds them.
    student: st && !st.id ? {
      kind: st.kind ?? "student", school_id: (st.kind ?? "student") === "student" ? st.school_id ?? b.school_id : null, party_id: st.kind === "corporate" ? st.party_id ?? null : null,
      name: st.name, admission_no: st.admission_no || null, dhobi_no: st.dhobi_no || null, loyalty_card_no: st.loyalty_card_no || null, gender: st.gender ?? null, class_name: st.class_name || null, parent_name: st.parent_name || null,
      department: st.department || null, designation: st.designation || null, phone: st.phone || null,
    } : null,
    student_updates: st?.id && st.updates && Object.keys(st.updates).length ? st.updates : null,
    salesperson_id: b.salesperson_id ?? null, advance_amount: b.advance_amount ?? 0,
    card_amount: b.card_amount ?? 0, card_ref: b.card_ref ?? null, account_amount: b.account_amount ?? 0, party_id: b.party_id ?? null,
    vouchers: (b.vouchers ?? []).map((v) => ({ code: v.code, amount: v.amount })),
    lines: b.lines.map((l) => ({ variant_id: l.variant_id, qty: l.qty, rate: l.rate, discount: l.discount,
      discount_pct: l.discount_pct ?? null, discount_reason: l.discount_reason || null, loyalty_discount: l.loyalty_discount ?? 0,
      bundle_ref: l.bundle_ref ?? null, note: l.note ?? null, lot_no: l.lot_no ?? null,
      promotion_id: l.promo_discount ? l.promotion_id ?? null : null, promo_discount: l.promo_discount ?? 0,
      original_rate: l.original_rate ?? null, price_reason: l.price_reason ?? null,
      salesperson_id: l.salesperson_id ?? null, piece_code: l.piece_code ?? null, ...(l.student_id ? { student_id: l.student_id } : {}) })),
    ...(b.offers_ok ? { offers_ok: true } : {}),
    bundles: (b.bundles ?? []).map((x) => ({ ref: x.ref, bundle_id: x.bundle_id, qty: x.qty })),
    exchange: b.exchange ? { bill_id: b.exchange.bill_id, reason: b.exchange.reason, condition: b.exchange.condition, expected_credit: b.exchange.credit, allowed_by: b.exchange.allowed_by || null, barcode_present: b.exchange.barcode_present ?? null, lines: b.exchange.lines.map(({ source_line_id, qty, piece_codes }) => ({ source_line_id, qty, piece_codes })) } : null,
    discount: b.discount, discount_reason: b.discount_reason, payment_type: b.payment_type, cash_amount: b.cash_amount, upi_amount: b.upi_amount, upi_ref: b.upi_ref,
    tendered: b.tendered, print_count: b.print_count,
  };
}

/** Local "YYYY-MM-DD HH:MM:SS" — the business's clock, as the server stores it. */
export function nowLocal(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** A set with other sizes of its garments (shirt 30 with pant 28): `swaps` maps a part of the set to the size taken. */
export function bundleWithSizes(bundle: PosBundle, swaps?: Record<number, number>): PosBundle {
  if (!swaps || !Object.keys(swaps).length) return bundle;
  const parts = new Map<number, number>();
  for (const p of bundle.parts) { const id = swaps[p.variant_id] ?? p.variant_id; parts.set(id, (parts.get(id) ?? 0) + p.qty); }
  return { ...bundle, parts: [...parts].map(([variant_id, qty]) => ({ variant_id, qty })) };
}

/**
 * A set's price shared out over its parts by their own prices, so every part is a normal bill line
 * and the parts add up to exactly the set price (the last part takes the rounding).
 */
export function bundleLines(bundle: PosBundle, qty: number, items: PosItem[], ref: string, schoolId: number | null = null): BillLine[] {
  const parts = [];
  for (const p of bundle.parts) {
    const item = items.find((i) => i.id === p.variant_id);
    const price = item && posPrice(item, schoolId, p.qty * qty);
    if (!item || !price) return [];
    const taxMultiplier = price.tax_included ? 1 : 1 + (item.tax_rate ?? 0) / 100;
    parts.push({ item, qty: p.qty * qty, weight: price.rate * taxMultiplier * p.qty });
  }
  const base = parts.reduce((s, x) => s + x.weight, 0) || 1;
  const total = Math.round(bundle.price * qty * 100) / 100;
  let left = total;
  return parts.map((x, i) => {
    const n = x.qty;
    const share = i === parts.length - 1 ? left : Math.round((total * x.weight / base) * 100) / 100;
    left = Math.round((left - share) * 100) / 100;
    const rate = Math.ceil(Math.round((share / n) * 1e6) / 1e4) / 100;
    // What whole-paise rate × qty overshoots goes in as a small discount, so the line is exactly its share.
    const discount = Math.round((rate * n - share) * 100) / 100;
    return { variant_id: x.item.id, label: x.item.label, print_name: x.item.print_name?.trim() ? itemDisplayLabel(x.item) : null, uom: x.item.uom, qty: n, rate, discount, tax_rate: x.item.tax_rate ?? 0, tax_limit: x.item.tax_limit, tax_above: x.item.tax_above, tax_included: true,
      bundle_ref: ref, bundle_id: bundle.id, bundle_name: bundle.name };
  });
}
