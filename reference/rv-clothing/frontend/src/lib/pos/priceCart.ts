/**
 * Changing and pricing the items of a bill — plain functions, the same rules for every counter screen.
 * Every change gives a new draft; `priceCart` then settles prices, offers, loyalty and set prices.
 */
import { inr, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import type { DraftSet, PosDraft } from "./draft";
import { applyOffers, offersFor } from "./promotions";
import {
  billTotals, bundleLines, bundleWithSizes, computeLineDiscounts, itemDisplayLabel, posBundleEligible, posPrice, posStore, priceQty,
  type BillLine, type PosBundle, type PosCatalog, type PosDevice, type PosItem, type PosRoll,
} from "./store";

/** The item list as one school sees it: its own prices, and the sets it may buy. */
export interface CartView { catalog: PosCatalog; school: number | null; group: number | null; items: PosItem[]; bundles: PosBundle[] }

export const cartSchool = (d: Pick<PosDraft, "student" | "school">, catalog: PosCatalog): number | null => d.student?.school_id ?? d.school ?? catalog.stall_school_id ?? null;
export const cartCard = (d: Pick<PosDraft, "loyaltyCard" | "student">): string => d.loyaltyCard.trim() || d.student?.loyalty_card_no?.trim() || "";
export function cartView(catalog: PosCatalog, school: number | null): CartView {
  const group = catalog.schools.find((x) => x.id === school)?.group_id ?? null;
  const items = catalog.items.map((item) => {
    const price = posPrice(item, school, 1);
    return { ...item, ...price, rate: price?.rate ?? 0 };
  });
  return { catalog, school, group, items, bundles: (catalog.bundles ?? []).filter((b) => posBundleEligible(b, school, group)) };
}

// ── Prices ──

const mapLines = (lines: BillLine[], fn: (l: BillLine, i: number) => BillLine): BillLine[] => {
  const next = lines.map(fn);
  return next.some((l, i) => l !== lines[i]) ? next : lines;
};

/** Today's price for each line's quantity. A sticker price, a price changed by hand and the parts of a set keep theirs. */
const rates = (lines: BillLine[], view: CartView, card: boolean) => mapLines(lines, (line) => {
  if (line.bundle_ref || line.piece_code && (line.sticker_rate ?? 0) > 0 || line.original_rate != null) return line;
  const item = view.items.find((it) => it.id === line.variant_id);
  const price = item && posPrice(item, view.school, priceQty(line, lines, view.items));
  if (!price || price.rate === line.rate && price.tax_included === line.tax_included) return line;
  return computeLineDiscounts({ ...line, rate: price.rate, tax_included: price.tax_included }, item, card);
});

/** Offers (brief v2 S1): the same engine the server runs on sync. */
function offers(lines: BillLine[], view: CartView, today: string) {
  const open = offersFor(view.catalog.promotions ?? [], view.school, view.group, today);
  if (!open.length && !lines.some((l) => l.promo_discount)) return lines;
  const byId = new Map(view.items.map((i) => [i.id, i]));
  const res = applyOffers(lines.map((l) => ({ variant_id: l.variant_id, item_id: byId.get(l.variant_id)?.item_id ?? 0, category: byId.get(l.variant_id)?.category ?? null,
    qty: l.qty, rate: l.rate, manual: (l.discount - (l.loyalty_discount ?? 0)) > 0.004 || l.original_rate != null, bundle: !!l.bundle_ref })), open);
  return mapLines(lines, (l, i) => {
    const r = res.lines[i];
    if ((l.promotion_id ?? null) === r.promotion_id && Math.abs((l.promo_discount ?? 0) - r.promo_discount) < 0.005) return l;
    return { ...l, promotion_id: r.promotion_id, promo_discount: r.promo_discount, promotion_name: r.promotion_id ? open.find((o) => o.id === r.promotion_id)?.name ?? null : null };
  });
}

const loyalty = (lines: BillLine[], view: CartView, card: boolean) => mapLines(lines, (l) => {
  const next = computeLineDiscounts(l, view.items.find((i) => i.id === l.variant_id), card);
  return Math.abs(next.discount - l.discount) > 0.004 || Math.abs((next.loyalty_discount ?? 0) - (l.loyalty_discount ?? 0)) > 0.004 || Boolean(next.lock_discount) !== Boolean(l.lock_discount) ? next : l;
});

/** Each set keeps the price it was added at, shared over its parts by today's prices. */
function setPrices(lines: BillLine[], sets: DraftSet[], view: CartView) {
  const parts = new Map(sets.flatMap((s) => {
    const bundle = view.bundles.find((b) => b.id === s.bundle_id);
    return bundle ? [[s.ref, bundleLines(bundleWithSizes({ ...bundle, price: s.price }, s.swaps), s.qty, view.items, s.ref, view.school)] as const] : [];
  }));
  return mapLines(lines, (line) => {
    const p = line.bundle_ref && parts.get(line.bundle_ref)?.find((x) => x.variant_id === line.variant_id);
    if (!p || p.rate === line.rate && p.discount === line.discount && p.tax_included === line.tax_included) return line;
    return { ...line, rate: p.rate, discount: p.discount, tax_included: p.tax_included };
  });
}

/** Settle the prices of an open bill; the same object comes back when nothing changes. A bill that waits or is being sent is left alone. */
export function priceCart(draft: PosDraft, view: CartView, today = todayIso()): PosDraft {
  if (draft.status !== "open") return draft;
  const card = Boolean(cartCard(draft));
  let lines = draft.lines;
  for (let round = 0; round < 10; round++) {
    const next = setPrices(loyalty(offers(rates(lines, view, card), view, today), view, card), draft.sets, view);
    if (next === lines) break;
    lines = next;
  }
  const { discountable } = billTotals(lines, draft.discount);
  const discount = draft.discount > discountable + 0.004 ? discountable : draft.discount;
  return lines === draft.lines && discount === draft.discount ? draft : { ...draft, lines, discount };
}

// ── The items ──

/** A change that may be refused (`error`, nothing changed) or worth a warning. `row` is the row to select. */
export interface CartEdit { draft: PosDraft; warnings: string[]; error?: string; row?: number }
const refuse = (draft: PosDraft, error: string): CartEdit => ({ draft, warnings: [], error });

/** What the cashier sees as one row: a plain line, or a whole set. */
export type CartRow = { kind: "line"; index: number } | { kind: "set"; ref: string };
export function cartRows(lines: BillLine[]): CartRow[] {
  const seen = new Set<string>();
  return lines.flatMap<CartRow>((l, index) => {
    if (!l.bundle_ref) return [{ kind: "line", index }];
    if (seen.has(l.bundle_ref)) return [];
    seen.add(l.bundle_ref);
    return [{ kind: "set", ref: l.bundle_ref }];
  });
}
const rowOfLine = (lines: BillLine[], index: number) => cartRows(lines.slice(0, index + 1)).length - 1;
export const inCart = (lines: BillLine[], variantId: number): number => lines.filter((l) => l.variant_id === variantId).reduce((s, l) => s + l.qty, 0);
/** How many sizes, qualities or colours an item comes in. */
export const sizeCount = (view: CartView, item: Pick<PosItem, "item_id">): number => view.items.reduce((n, i) => n + Number(i.item_id === item.item_id), 0);
const taken = (code: string, lines: BillLine[]) => lines.some((l) => l.piece_code?.toUpperCase() === code.toUpperCase());

export interface AddOptions { note?: string | null; roll?: PosRoll | null; pieceCode?: string | null; pieceRate?: number | null }
/** Add an item; the same item again raises its quantity. More than the stock is only warned about: the server decides. */
export function addItem(draft: PosDraft, view: CartView, item: PosItem, n: number, at: { online: boolean; device: PosDevice }, { note = null, roll = null, pieceCode = null, pieceRate = null }: AddOptions = {}): CartEdit {
  const { lines, student } = draft;
  const card = Boolean(cartCard(draft));
  const add = pieceCode ? 1 : n;
  const lot = roll?.lot_no ?? null;
  if (pieceCode && taken(pieceCode, lines)) return refuse(draft, `Piece ${pieceCode} is already on this bill`);
  const same = pieceCode ? -1 : lines.findIndex((l) => !l.piece_code && !l.student_id && l.variant_id === item.id && !l.bundle_ref && (l.note ?? null) === note && (l.lot_no ?? null) === lot);
  const before = item.pool_sizes ? lines.filter((l) => !l.bundle_ref && view.items.some((x) => x.id === l.variant_id && x.item_id === item.item_id)).reduce((s, l) => s + l.qty, 0) : same >= 0 ? lines[same].qty : 0;
  const price = posPrice(item, view.school, before + add);
  const sticker = pieceCode && pieceRate && pieceRate > 0 ? pieceRate : null;
  if (view.school && item.school_id && item.school_id !== view.school) return refuse(draft, `${item.label} belongs to another school.`);
  if (!price && !sticker) return refuse(draft, `${item.label} has no price for this school and quantity.`);
  const warnings: string[] = [];
  if (inCart(lines, item.id) + add > item.available) {
    const message = at.online ? "the server will check stock" : at.device.offline_policy === "block" ? "connect to complete the sale" : "it will be flagged for review";
    warnings.push(`${item.label}: only ${qty(item.available, item.uom)} here — ${message}`);
  }
  if (roll) {
    const onRoll = lines.filter((l) => l.lot_no === lot && l.variant_id === item.id).reduce((s, l) => s + l.qty, 0) + add;
    if (onRoll > roll.metres + 0.0005) warnings.push(`${roll.roll_no} has only ${qty(roll.metres, "m")}${at.online ? " — the sale will be refused; choose another roll" : " — the rest comes from the next roll and the bill is flagged"}`);
  }
  const madeFor = item.wearer === "boys" || item.wearer === "men" ? "male" : item.wearer === "girls" || item.wearer === "women" ? "female" : null;
  if (madeFor && student?.gender && student.gender !== "other" && student.gender !== madeFor) warnings.push(`${item.name} is a ${madeFor === "male" ? "boys'" : "girls'"} garment and ${student.name} is a ${student.gender === "male" ? "boy" : "girl"}. Please check.`);
  if (same >= 0) {
    const next = lines.map((l, j) => (j === same ? computeLineDiscounts({ ...l, qty: +(l.qty + add).toFixed(3) }, item, card) : l));
    return { draft: { ...draft, lines: next }, warnings, row: rowOfLine(next, same) };
  }
  const startPct = !item.lock_discount && (item.sales_discount_pct ?? 0) > 0 ? Number(item.sales_discount_pct) : null;
  const next = [...lines, computeLineDiscounts({
    variant_id: item.id, label: item.label, print_name: item.print_name?.trim() ? itemDisplayLabel(item) : null, uom: item.uom, qty: add,
    // A piece sells at the price on its own sticker (SSRETAIL's way); other lines at today's price.
    rate: sticker ?? price?.rate ?? item.rate, discount: 0, discount_pct: startPct, lock_discount: Boolean(item.lock_discount),
    tax_rate: item.tax_rate ?? 0, tax_limit: item.tax_limit, tax_above: item.tax_above, tax_included: sticker ? true : price?.tax_included ?? item.tax_included,
    note, lot_no: lot, roll_no: roll?.roll_no ?? null, piece_code: pieceCode, sticker_rate: sticker,
  }, item, card)];
  return { draft: { ...draft, lines: next }, warnings, row: rowOfLine(next, next.length - 1) };
}

export function addSet(draft: PosDraft, view: CartView, bundle: PosBundle, n: number, at: { online: boolean; device: PosDevice }): CartEdit {
  if (!posBundleEligible(bundle, view.school, view.group)) return refuse(draft, view.school ? `${bundle.name} is for another school.` : `Choose a school for ${bundle.name}.`);
  // A stocked package is sold as itself; the server keeps its contents on the bill.
  const own = bundle.stocked && bundle.variant_id ? view.items.find((i) => i.id === bundle.variant_id) : undefined;
  if (own) return addItem(draft, view, own, n, at);
  const existing = draft.sets.find((s) => s.bundle_id === bundle.id && !Object.keys(s.swaps ?? {}).length);
  if (existing) return changeSet(draft, view, existing.ref, existing.qty + n);
  const ref = posStore.newLocalId();
  const parts = bundleLines(bundle, n, view.items, ref, view.school);
  if (!parts.length) return refuse(draft, `${bundle.name} has a part with no price for this school and quantity.`);
  return {
    draft: { ...draft, sets: [...draft.sets, { ref, bundle_id: bundle.id, qty: n, name: bundle.name, price: bundle.price }], lines: [...draft.lines, ...parts] },
    warnings: bundle.available < n ? [`${bundle.name}: only ${bundle.available} can be made from the stock here`] : [], row: cartRows(draft.lines).length,
  };
}

/** Another number of a set (0 takes it off), or other sizes of its garments. */
export function changeSet(draft: PosDraft, view: CartView, ref: string, n: number, swaps = draft.sets.find((s) => s.ref === ref)?.swaps): CartEdit {
  const set = draft.sets.find((s) => s.ref === ref);
  if (!set) return { draft, warnings: [] };
  if (n <= 0) return { draft: { ...draft, sets: draft.sets.filter((s) => s.ref !== ref), lines: draft.lines.filter((l) => l.bundle_ref !== ref) }, warnings: [] };
  const bundle = view.bundles.find((b) => b.id === set.bundle_id);
  if (!bundle) return refuse(draft, `${set.name} is unavailable for this school.`);
  const parts = bundleLines(bundleWithSizes(bundle, swaps), n, view.items, ref, view.school);
  if (!parts.length) return refuse(draft, `${bundle.name} has a part with no price for this school and quantity.`);
  const at = draft.lines.findIndex((l) => l.bundle_ref === ref);
  const old = at >= 0 ? draft.lines[at] : null;
  const lines = draft.lines.filter((l) => l.bundle_ref !== ref);
  lines.splice(Math.max(0, at), 0, ...(old?.salesperson_id != null ? parts.map((p) => ({ ...p, salesperson_id: old.salesperson_id, salesperson_name: old.salesperson_name ?? null })) : parts));
  return { draft: { ...draft, lines, sets: draft.sets.map((s) => (s.ref === ref ? { ...s, qty: n, swaps } : s)) }, warnings: [] };
}

export function removeRow(draft: PosDraft, view: CartView, row: CartRow): CartEdit {
  return row.kind === "set" ? changeSet(draft, view, row.ref, 0) : { draft: { ...draft, lines: draft.lines.filter((_, j) => j !== row.index) }, warnings: [] };
}

/** One more or one less (half a metre for cloth); below one takes the row off. */
export function bumpRow(draft: PosDraft, view: CartView, row: CartRow, dir: 1 | -1): CartEdit {
  if (row.kind === "set") {
    const set = draft.sets.find((s) => s.ref === row.ref);
    return set ? changeSet(draft, view, row.ref, set.qty + dir) : { draft, warnings: [] };
  }
  const line = draft.lines[row.index];
  if (!line) return { draft, warnings: [] };
  if (line.piece_code) return dir > 0 ? refuse(draft, `Piece ${line.piece_code} is a single piece — quantity stays 1`) : removeRow(draft, view, row);
  const step = line.uom === "m" ? 0.5 : 1;
  const next = +(line.qty + dir * step).toFixed(3);
  if (next <= 0) return removeRow(draft, view, row);
  const item = view.items.find((x) => x.id === line.variant_id);
  return {
    draft: { ...draft, lines: draft.lines.map((l, j) => (j === row.index ? computeLineDiscounts({ ...l, qty: next }, item, Boolean(cartCard(draft))) : l)) },
    warnings: dir > 0 && item && inCart(draft.lines, item.id) + step > item.available ? [`${item.label}: only ${qty(item.available, item.uom)} here`] : [],
  };
}

// ── Changes typed straight into a row ──

const NOT_LINE = "A set has one price — change the set, not its parts";
const setLine = (draft: PosDraft, view: CartView, index: number, fn: (l: BillLine, item: PosItem | undefined) => BillLine): PosDraft => ({
  ...draft, lines: draft.lines.map((l, j) => { const item = view.items.find((x) => x.id === l.variant_id); return j === index ? computeLineDiscounts(fn(l, item), item, Boolean(cartCard(draft))) : l; }),
});

/** This quantity on a row: metres for cloth, whole pieces for the rest. */
export function setQty(draft: PosDraft, view: CartView, row: CartRow, n: number): CartEdit {
  if (!(n > 0)) return refuse(draft, "Enter the quantity");
  if (row.kind === "set") return Number.isInteger(n) ? changeSet(draft, view, row.ref, n) : refuse(draft, "Sets are sold whole");
  const line = draft.lines[row.index];
  if (!line) return { draft, warnings: [] };
  if (line.piece_code && n !== 1) return refuse(draft, `Piece ${line.piece_code} is a single piece — quantity stays 1`);
  if (line.uom !== "m" && !Number.isInteger(n)) return refuse(draft, "Whole pieces only. Cloth is sold in part metres.");
  const next = +n.toFixed(3);
  if (next === line.qty) return { draft, warnings: [] };
  const item = view.items.find((x) => x.id === line.variant_id);
  const changed = setLine(draft, view, row.index, (l) => ({ ...l, qty: next }));
  return { draft: changed, warnings: item && next > line.qty && inCart(changed.lines, item.id) > item.available ? [`${item.label}: only ${qty(item.available, item.uom)} here`] : [] };
}

/** Another size (or another item) in a row's place: today's price, the same quantity, discount, sales person and child. */
export function changeVariant(draft: PosDraft, view: CartView, index: number, item: PosItem): CartEdit {
  const line = draft.lines[index];
  if (!line || line.variant_id === item.id) return { draft, warnings: [] };
  if (line.bundle_ref) return refuse(draft, NOT_LINE);
  if (line.piece_code) return refuse(draft, `Piece ${line.piece_code} is one marked piece. Remove it and scan the other one.`);
  if (view.school && item.school_id && item.school_id !== view.school) return refuse(draft, `${item.label} belongs to another school.`);
  const same = draft.lines.findIndex((l, j) => j !== index && !l.piece_code && !l.bundle_ref && !l.lot_no && l.variant_id === item.id && (l.student_id ?? null) === (line.student_id ?? null) && (l.note ?? null) === (line.note ?? null));
  const n = item.uom === "m" ? line.qty : Math.max(1, Math.round(line.qty));
  const moved = same >= 0 ? draft.lines[same].qty + n : n;
  const price = posPrice(item, view.school, moved);
  if (!price) return refuse(draft, `${item.label} has no price for this school and quantity.`);
  const warnings = inCart(draft.lines, item.id) + n > item.available ? [`${item.label}: only ${qty(item.available, item.uom)} here`] : [];
  if (same >= 0) {
    const merged = setLine(draft, view, same, (l) => ({ ...l, qty: +moved.toFixed(3) }));
    const lines = merged.lines.filter((_, j) => j !== index);
    return { draft: { ...merged, lines }, warnings, row: rowOfLine(lines, same > index ? same - 1 : same) };
  }
  const fixedOff = line.discount_pct == null && line.discount - (line.loyalty_discount ?? 0) > 0.004;
  const next = setLine(draft, view, index, (l) => ({
    ...l, variant_id: item.id, label: item.label, print_name: item.print_name?.trim() ? itemDisplayLabel(item) : null, uom: item.uom, qty: n,
    rate: price.rate, tax_rate: item.tax_rate ?? 0, tax_limit: item.tax_limit, tax_above: item.tax_above, tax_included: price.tax_included,
    lock_discount: Boolean(item.lock_discount), lot_no: null, roll_no: null, original_rate: null, price_reason: null, promotion_id: null, promo_discount: 0, promotion_name: null,
    discount: fixedOff ? l.discount - (l.loyalty_discount ?? 0) : 0, loyalty_discount: 0,
  }));
  return { draft: next, warnings, row: rowOfLine(next.lines, index) };
}

/** A discount on one line, in rupees or (`pct`) in per cent, with its reason. */
export const setLineDiscount = (draft: PosDraft, view: CartView, index: number, amount: number, pct: number | null, reason: string): CartEdit => ({
  draft: setLine(draft, view, index, (l) => ({ ...l, discount: amount, discount_pct: pct, discount_reason: reason || null, loyalty_discount: 0 })), warnings: [],
});

/** The price of the list for a line: what "back to the list price" means. */
export function listRate(draft: PosDraft, view: CartView, index: number): number {
  const l = draft.lines[index];
  const item = view.items.find((x) => x.id === l.variant_id);
  return l.sticker_rate ?? l.original_rate ?? (l.piece_code ? l.rate : (item && posPrice(item, view.school, priceQty(l, draft.lines, view.items))?.rate) ?? l.rate);
}
/** A price changed by hand; without a reason the line goes back to the list price. */
export function setLinePrice(draft: PosDraft, view: CartView, index: number, rate: number, reason: string | null): CartEdit {
  const list = listRate(draft, view, index);
  return { draft: setLine(draft, view, index, (l) => ({ ...l, rate, original_rate: reason ? list : null, price_reason: reason })), warnings: [] };
}

/** The most this login may take off a line without a supervisor, in per cent. */
export function lineCap(draft: PosDraft, view: CartView, index: number): number {
  const l = draft.lines[index];
  const item = view.items.find((x) => x.id === l.variant_id);
  return Math.min((item && posPrice(item, view.school, priceQty(l, draft.lines, view.items))?.discount_cap) ?? 100, view.catalog.policy.max_discount_pct ?? 100);
}
/** Per cent of an amount, to the paisa, as every discount box works it out. */
export const pctOf = (total: number, pct: number): number => Math.round(total * pct) / 100;

// ── A bill that was left open ──

/**
 * Bring an open bill up to today's item list and say what changed, for a bill made some time ago (or in another school season).
 * Prices, GST, offers and set prices follow the list; a sticker price and a price changed by hand stay.
 * An item or set that is no longer sold stays on the bill, so the cashier sees it; `checkBill` refuses it.
 */
export function refreshDraft(draft: PosDraft, catalog: PosCatalog, today = todayIso()): { draft: PosDraft; changes: string[] } {
  if (draft.status !== "open" || draft.listAt === catalog.generated_at) return { draft, changes: [] };
  const view = cartView(catalog, cartSchool(draft, catalog));
  const changes: string[] = [];
  const sets = draft.sets.map((s) => {
    const bundle = view.bundles.find((b) => b.id === s.bundle_id);
    if (!bundle) changes.push(`${s.name} is no longer sold here`);
    else if (bundle.price !== s.price) changes.push(`${s.name}: price ${inr(s.price)} is now ${inr(bundle.price)}`);
    return bundle && bundle.price !== s.price ? { ...s, price: bundle.price } : s;
  });
  const lines = mapLines(draft.lines, (l) => {
    const item = view.items.find((i) => i.id === l.variant_id);
    if (!item) { if (!l.bundle_ref) changes.push(`${l.label} is no longer sold here`); return l; }
    const tax = item.tax_rate ?? 0;
    const locked = !l.bundle_ref && Boolean(item.lock_discount) !== Boolean(l.lock_discount);
    if (tax === l.tax_rate && item.tax_limit === l.tax_limit && item.tax_above === l.tax_above && !locked) return l;
    if (tax !== l.tax_rate) changes.push(`${l.label}: GST ${l.tax_rate}% is now ${tax}%`);
    return { ...l, tax_rate: tax, tax_limit: item.tax_limit, tax_above: item.tax_above, ...(locked ? { lock_discount: Boolean(item.lock_discount) } : {}) };
  });
  const setsChanged = sets.some((s, i) => s !== draft.sets[i]);
  const next = priceCart(lines === draft.lines && !setsChanged ? draft : { ...draft, lines, sets: setsChanged ? sets : draft.sets }, view, today);
  next.lines.forEach((l, i) => {
    const old = draft.lines[i];
    if (l.bundle_ref) return;
    if (l.rate !== old.rate) changes.push(`${l.label}: price ${inr(old.rate)} is now ${inr(l.rate)}`);
    else if (l.tax_included !== old.tax_included) changes.push(`${l.label}: the price is now ${l.tax_included ? "with" : "without"} GST`);
    if (Math.abs((l.promo_discount ?? 0) - (old.promo_discount ?? 0)) >= 0.005) {
      changes.push(l.promo_discount ? `${l.label}: offer ${l.promotion_name ?? ""} now takes off ${inr(l.promo_discount)}` : `${l.label}: the offer ${old.promotion_name ?? ""} has ended`);
    }
    if (l.lock_discount && !old.lock_discount && old.discount > (l.discount ?? 0)) changes.push(`${l.label}: no discount is allowed on this item any more`);
  });
  if (next.discount !== draft.discount) changes.push(`Bill discount ${inr(draft.discount)} is now ${inr(next.discount)}`);
  return { draft: { ...next, listAt: catalog.generated_at }, changes: draft.lines.length ? changes : [] };
}
