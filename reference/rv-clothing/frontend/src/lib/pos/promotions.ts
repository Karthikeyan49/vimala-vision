/**
 * The offers engine at the counter — the same algorithm as backend/services/Promotions.php, so an offline bill prices
 * exactly as the server works it out again on sync (developer brief v2 S1, D5). Pure and deterministic.
 *
 * Types: qty_price (from N pieces, each costs `price`), fixed_n (N for `price`), bxgy (buy X get Y — the cheapest of the
 * group free, or the "get" items), percent, amount (off each piece), mix_match (X "buy" + Y "get" pieces for `price`).
 * No stacking unless stackable; the offer with the largest benefit goes first; groups take the dearest pieces; the benefit
 * of a group is shared over its pieces by price. Set parts are excluded. Fractional quantities can take percentage or
 * amount discounts. A piece with a cashier discount or a changed price takes an offer only if it combines.
 */

export type OfferType = "qty_price" | "fixed_n" | "bxgy" | "percent" | "amount" | "mix_match";

export interface PosOffer {
  id: number; code: string; name: string; type: OfferType; buy_qty: number; get_qty: number; price: number | null; percent: number | null; amount: number | null;
  priority: number; stackable: boolean; combines: boolean; max_per_bill: number | null;
  channels?: string | null; location_ids?: string | null; school_ids?: string | null; school_group_ids?: string | null;
  starts_on: string; ends_on: string | null;
  items: { role: "buy" | "get"; item_id: number | null; variant_id: number | null; category: string | null }[];
}

export interface OfferLine { variant_id: number; item_id: number; category: string | null; qty: number; rate: number; manual?: boolean; bundle?: boolean }
export interface OfferResult { lines: { promotion_id: number | null; promo_discount: number }[]; applied: { promotion_id: number; name: string; benefit: number; groups: number }[] }

interface Unit { line: number; k: number; qty: number; fractional: boolean; variant_id: number; item_id: number; category: string; price: number; disc: number; manual: boolean; used: number[]; allStackable: boolean }

/** PHP's round() (half away from zero) on 2 decimals, so both engines round the same. */
function round2(n: number): number {
  const s = Math.sign(n) || 1;
  return (s * Math.round(Math.abs(n) * 100 + 1e-9)) / 100;
}
export function applyOffers(lines: OfferLine[], offersIn: PosOffer[]): OfferResult {
  const units: Unit[] = [];
  lines.forEach((l, li) => {
    const q = l.qty;
    if (l.bundle || q <= 0) return;
    const isFractional = Math.abs(q - Math.round(q)) > 0.0001;
    const base = {
      line: li,
      variant_id: l.variant_id,
      item_id: l.item_id,
      category: (l.category ?? "").trim().toLowerCase(),
      disc: 0,
      manual: !!l.manual,
      used: [] as number[],
      allStackable: true,
    };
    if (isFractional) {
      units.push({ ...base, k: 0, qty: Math.round(q * 1000) / 1000, fractional: true, price: round2(q * l.rate) });
    } else {
      for (let k = 0; k < Math.round(q); k++) {
        units.push({ ...base, k, qty: 1, fractional: false, price: round2(l.rate) });
      }
    }
  });
  const offers = [...offersIn].sort((a, b) => a.priority - b.priority || a.id - b.id);
  const done = new Set<number>();
  const applied: OfferResult["applied"] = [];
  const byUnitOffer = new Map<number, Map<number, number>>();
  for (let round = 0; round < offers.length; round++) {
    let best: { o: PosOffer; r: Evaluated } | null = null;
    for (const o of offers) {
      if (done.has(o.id)) continue;
      const r = evaluate(o, units);
      if (r.benefit > 0.004 && (best === null || r.benefit > best.r.benefit + 0.004)) best = { o, r };
    }
    if (!best) break;
    const o = best.o;
    done.add(o.id);
    for (const [ui, d] of best.r.alloc) {
      units[ui].disc = round2(units[ui].disc + d);
      units[ui].used.push(o.id);
      if (!o.stackable) units[ui].allStackable = false;
      const m = byUnitOffer.get(ui) ?? new Map<number, number>();
      m.set(o.id, (m.get(o.id) ?? 0) + d);
      byUnitOffer.set(ui, m);
    }
    applied.push({ promotion_id: o.id, name: o.name, benefit: round2(best.r.benefit), groups: best.r.groups });
  }
  const out = lines.map(() => ({ promotion_id: null as number | null, promo_discount: 0 }));
  const lineOffer = new Map<number, Map<number, number>>();
  units.forEach((u, ui) => {
    if (u.disc <= 0) return;
    out[u.line].promo_discount = round2(out[u.line].promo_discount + u.disc);
    const m = lineOffer.get(u.line) ?? new Map<number, number>();
    for (const [oid, d] of byUnitOffer.get(ui) ?? []) m.set(oid, (m.get(oid) ?? 0) + d);
    lineOffer.set(u.line, m);
  });
  for (const [li, per] of lineOffer) {
    // The offer with the largest share names the line; ties go to the one applied first (PHP arsort keeps order).
    let top: number | null = null;
    let topV = -Infinity;
    for (const [oid, d] of per) if (d > topV + 1e-9) { top = oid; topV = d; }
    out[li].promotion_id = top;
  }
  return { lines: out, applied };
}

interface Evaluated { benefit: number; alloc: Map<number, number>; groups: number }

function matches(items: PosOffer["items"], role: "buy" | "get", u: Unit): boolean {
  for (const i of items) {
    if ((i.role ?? "buy") !== role) continue;
    if (i.variant_id && i.variant_id === u.variant_id) return true;
    if (i.item_id && i.item_id === u.item_id && !i.variant_id) return true;
    if (i.category && !i.item_id && !i.variant_id && i.category.trim().toLowerCase() === u.category) return true;
  }
  return false;
}

function pairDisjointGroups(buyPref: number[], getPref: number[], X: number, Y: number, max: number): [number[], number[]][] {
  const buySet = new Set(buyPref);
  const getSet = new Set(getPref);
  const totalUnique = new Set([...buyPref, ...getPref]).size;
  const maxGroups = Y > 0
    ? Math.min(max, Math.floor(buyPref.length / X), Math.floor(getPref.length / Y), Math.floor(totalUnique / (X + Y)))
    : Math.min(max, Math.floor(buyPref.length / X));
  if (maxGroups <= 0) return [];
  let buyOnly = totalUnique - getSet.size;
  let getOnly = totalUnique - buySet.size;
  let shared = buySet.size - buyOnly;
  const used = new Set<number>();
  const groups: [number[], number[]][] = [];
  for (let g = 0; g < maxGroups; g++) {
    const remainingGroups = maxGroups - g;
    const sharedNeededForGet = Math.max(0, remainingGroups * Y - getOnly);
    const bGrp: number[] = [];
    for (const ui of buyPref) {
      if (bGrp.length >= X) break;
      if (used.has(ui)) continue;
      if (getSet.has(ui)) {
        if (shared <= sharedNeededForGet) continue;
        shared--;
      } else {
        buyOnly--;
      }
      bGrp.push(ui);
      used.add(ui);
    }
    if (bGrp.length < X) break;
    const sharedNeededForBuy = Math.max(0, (remainingGroups - 1) * X - buyOnly);
    const gGrp: number[] = [];
    for (const ui of getPref) {
      if (gGrp.length >= Y) break;
      if (used.has(ui)) continue;
      if (buySet.has(ui)) {
        if (shared <= sharedNeededForBuy) continue;
        shared--;
      } else {
        getOnly--;
      }
      gGrp.push(ui);
      used.add(ui);
    }
    if (gGrp.length < Y) break;
    groups.push([bGrp, gGrp]);
  }
  return groups;
}

function evaluate(o: PosOffer, units: Unit[]): Evaluated {
  const none: Evaluated = { benefit: 0, alloc: new Map(), groups: 0 };
  const items = o.items ?? [];
  const hasGet = items.some((i) => i.role === "get");
  const allowFractional = o.type === "percent" || o.type === "amount";
  let buy: number[] = [];
  let get: number[] = [];
  units.forEach((u, ui) => {
    if (u.used.length && (!o.stackable || !u.allStackable)) return;
    if (u.manual && !o.combines) return;
    if (u.fractional && !allowFractional) return;
    if (matches(items, "buy", u)) buy.push(ui);
    if (hasGet && matches(items, "get", u)) get.push(ui);
  });
  const after = (ui: number) => round2(units[ui].price - units[ui].disc);
  const desc = (pool: number[]) => [...pool].sort((a, b) => after(b) - after(a) || units[a].line - units[b].line || units[a].k - units[b].k);
  buy = desc(buy);
  get = desc(get);
  const max = o.max_per_bill !== null && o.max_per_bill !== undefined ? Math.max(0, o.max_per_bill) : Infinity;
  const X = Math.max(1, o.buy_qty);
  const Y = Math.max(0, o.get_qty);
  const alloc = new Map<number, number>();
  let groups = 0;
  const sum = (g: number[]) => g.reduce((s, ui) => s + after(ui), 0);
  const share = (grp: number[], benefit: number) => {
    const total = sum(grp) || 1;
    let left = benefit;
    grp.forEach((ui, i) => {
      const d = i === grp.length - 1 ? round2(left) : round2((benefit * after(ui)) / total);
      alloc.set(ui, d);
      left = round2(left - d);
    });
  };
  const overlap = hasGet && buy.some((ui) => get.includes(ui));
  switch (o.type) {
    case "percent":
    case "amount":
      for (const ui of buy.slice(0, max === Infinity ? undefined : max)) {
        const p = after(ui);
        const d = o.type === "percent" ? round2((p * (o.percent ?? 0)) / 100) : Math.min(p, round2((o.amount ?? 0) * units[ui].qty));
        if (d > 0) { alloc.set(ui, d); groups++; }
      }
      break;
    case "qty_price":
      if (buy.length < X) return none;
      for (const ui of buy.slice(0, max === Infinity ? undefined : max)) {
        const d = round2(after(ui) - (o.price ?? 0));
        if (d > 0) { alloc.set(ui, d); groups++; }
      }
      break;
    case "fixed_n":
      for (let g = 0; (g + 1) * X <= buy.length && groups < max; g++) {
        const grp = buy.slice(g * X, g * X + X);
        const s = sum(grp);
        if (s - (o.price ?? 0) <= 0.004) continue;
        share(grp, round2(s - (o.price ?? 0)));
        groups++;
      }
      break;
    case "bxgy":
      if (hasGet) {
        const getAsc = [...get].reverse();
        if (!overlap) {
          for (let g = 0; (g + 1) * X <= buy.length && (g + 1) * Y <= getAsc.length && groups < max; g++) {
            const free = getAsc.slice(g * Y, g * Y + Y);
            const grp = [...buy.slice(g * X, g * X + X), ...free];
            const benefit = round2(sum(free));
            if (benefit <= 0.004) continue;
            share(grp, benefit);
            groups++;
          }
        } else {
          for (const [bGrp, gGrp] of pairDisjointGroups(buy, getAsc, X, Y, max)) {
            const grp = [...bGrp, ...gGrp];
            const benefit = round2(sum(gGrp));
            if (benefit <= 0.004) continue;
            share(grp, benefit);
            groups++;
          }
        }
      } else {
        const n = X + Y;
        for (let g = 0; (g + 1) * n <= buy.length && groups < max; g++) {
          const grp = buy.slice(g * n, g * n + n);
          const benefit = round2(sum(grp.slice(X)));
          if (benefit <= 0.004) continue;
          share(grp, benefit);
          groups++;
        }
      }
      break;
    case "mix_match": {
      const need = hasGet ? Y : 0;
      if (!hasGet || !overlap) {
        for (let g = 0; (g + 1) * X <= buy.length && (g + 1) * need <= get.length && groups < max; g++) {
          const grp = [...buy.slice(g * X, g * X + X), ...(need ? get.slice(g * need, g * need + need) : [])];
          const s = sum(grp);
          if (s - (o.price ?? 0) <= 0.004) continue;
          share(grp, round2(s - (o.price ?? 0)));
          groups++;
        }
      } else {
        for (const [bGrp, gGrp] of pairDisjointGroups(buy, get, X, need, max)) {
          const grp = [...bGrp, ...gGrp];
          const s = sum(grp);
          if (s - (o.price ?? 0) <= 0.004) continue;
          share(grp, round2(s - (o.price ?? 0)));
          groups++;
        }
      }
      break;
    }
  }
  let benefit = 0;
  for (const d of alloc.values()) benefit += d;
  return { benefit: round2(benefit), alloc, groups };
}

/** The catalog's offers that apply to this bill: dated today, for the bill's school (or its group) when the offer names schools. */
export function offersFor(offers: PosOffer[], schoolId: number | null, groupId: number | null, today: string): PosOffer[] {
  const inList = (csv: string | null | undefined, id: number | null) => !!id && !!csv && csv.split(",").map(Number).includes(id);
  return offers.filter((o) => o.starts_on <= today && (!o.ends_on || o.ends_on >= today)
    && (!(o.school_ids || o.school_group_ids) || inList(o.school_ids, schoolId) || inList(o.school_group_ids, groupId)));
}
