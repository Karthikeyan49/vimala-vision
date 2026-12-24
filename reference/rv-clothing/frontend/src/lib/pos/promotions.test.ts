import { describe, expect, it } from "vitest";
import { applyOffers, offersFor, type PosOffer } from "./promotions";

/** The same cases as tests/api/tests/P02_PromotionsTest.php: both engines must give the same answers. */
const base = { code: "OFR", priority: 100, stackable: false, combines: false, max_per_bill: null, price: null, percent: null, amount: null, get_qty: 0, starts_on: "2026-01-01", ends_on: null };
const shirt = (n: number, rate = 420) => ({ variant_id: 1, item_id: 10, category: "Shirt", qty: n, rate });

describe("offers engine (brief v2 S1)", () => {
  const threeFor999: PosOffer = { ...base, id: 1, name: "3 for 999", type: "fixed_n", buy_qty: 3, price: 999, items: [{ role: "buy", item_id: 10, variant_id: null, category: null }] };

  it("3 for ₹999 on eligible shirts only", () => {
    expect(applyOffers([shirt(3)], [threeFor999]).lines[0]).toEqual({ promotion_id: 1, promo_discount: 261 });
    const mixed = applyOffers([shirt(2), { variant_id: 2, item_id: 20, category: "Tee", qty: 1, rate: 420 }], [threeFor999]);
    expect(mixed.lines.map((l) => l.promo_discount)).toEqual([0, 0]);
    expect(applyOffers([shirt(5)], [threeFor999]).applied[0].benefit).toBe(261);
  });

  it("buy 1 get 1: the cheapest is free, shared by price; no stacking with 10 %", () => {
    const b1g1: PosOffer = { ...base, id: 2, name: "B1G1", type: "bxgy", buy_qty: 1, get_qty: 1, items: [{ role: "buy", item_id: null, variant_id: null, category: "polo" }] };
    const pct: PosOffer = { ...base, id: 3, name: "10%", type: "percent", buy_qty: 1, percent: 10, items: [{ role: "buy", item_id: null, variant_id: null, category: "Polo" }] };
    const dear = { variant_id: 5, item_id: 50, category: "Polo", qty: 1, rate: 500 };
    const cheap = { variant_id: 6, item_id: 60, category: "Polo", qty: 1, rate: 300 };
    const r = applyOffers([dear, cheap], [b1g1, pct]);
    expect(r.lines).toEqual([{ promotion_id: 2, promo_discount: 187.5 }, { promotion_id: 2, promo_discount: 112.5 }]);
    expect(applyOffers([dear], [b1g1, pct]).lines[0]).toEqual({ promotion_id: 3, promo_discount: 50 });
    const three = applyOffers([{ ...dear, qty: 2 }, cheap], [b1g1, pct]);
    expect(three.lines.reduce((s, l) => s + l.promo_discount, 0)).toBe(530);
  });

  it("applies capped amount offers to eligible quantities and excludes set parts", () => {
    const amt: PosOffer = { ...base, id: 4, name: "₹40 off", type: "amount", buy_qty: 1, amount: 40, max_per_bill: 2, items: [{ role: "buy", item_id: null, variant_id: 6, category: null }] };
    const cheap = { variant_id: 6, item_id: 60, category: "Polo", qty: 3, rate: 300 };
    expect(applyOffers([cheap], [amt]).lines[0].promo_discount).toBe(80);
    expect(applyOffers([{ ...cheap, manual: true }], [amt]).lines[0].promo_discount).toBe(0);
    expect(applyOffers([{ ...cheap, manual: true }], [{ ...amt, combines: true }]).lines[0].promo_discount).toBe(80);
    expect(applyOffers([{ ...cheap, bundle: true }], [amt]).lines[0].promo_discount).toBe(0);
    const fabric = { ...cheap, category: "Fabric", qty: 2.5 };
    expect(applyOffers([fabric], [amt]).lines[0].promo_discount).toBe(100);
    expect(applyOffers([fabric], [{ ...amt, type: "fixed_n", price: 1 }]).lines[0].promo_discount).toBe(0);
  });

  it("preserves the next buy unit when a cheaper reward matches both roles", () => {
    const offer: PosOffer = { ...base, id: 7, name: "Buy one, get one", type: "bxgy", buy_qty: 1, get_qty: 1, items: [
      { role: "buy", variant_id: 1, item_id: null, category: null },
      { role: "get", variant_id: 1, item_id: null, category: null },
      { role: "get", variant_id: 2, item_id: null, category: null },
    ] };
    const reward = { variant_id: 2, item_id: 20, category: "Tee", qty: 2, rate: 150 };
    expect(applyOffers([shirt(2, 100), reward], [offer]).applied).toEqual([
      { promotion_id: 7, name: "Buy one, get one", benefit: 300, groups: 2 },
    ]);
  });

  it("mix and match, quantity price, and the bill's school", () => {
    const mix: PosOffer = { ...base, id: 5, name: "2 shirts + 1 pant", type: "mix_match", buy_qty: 2, get_qty: 1, price: 1000,
      items: [{ role: "buy", item_id: 10, variant_id: null, category: null }, { role: "get", item_id: 30, variant_id: null, category: null }] };
    const pant = { variant_id: 3, item_id: 30, category: "Pant", qty: 1, rate: 500 };
    expect(applyOffers([shirt(2), pant], [mix]).applied[0].benefit).toBe(340);
    const qp: PosOffer = { ...base, id: 6, name: "From 4, 380 each", type: "qty_price", buy_qty: 4, price: 380, items: [{ role: "buy", item_id: 10, variant_id: null, category: null }] };
    expect(applyOffers([shirt(3)], [qp]).lines[0].promo_discount).toBe(0);
    expect(applyOffers([shirt(4)], [qp]).lines[0].promo_discount).toBe(160);
    const forSchool = { ...qp, school_ids: "7", school_group_ids: "3" };
    expect(offersFor([forSchool], 7, null, "2026-11-12")).toHaveLength(1);
    expect(offersFor([forSchool], 8, 3, "2026-11-12")).toHaveLength(1);
    expect(offersFor([forSchool], 8, null, "2026-11-12")).toHaveLength(0);
    expect(offersFor([{ ...qp, ends_on: "2026-01-31" }], null, null, "2026-11-12")).toHaveLength(0);
  });
});
