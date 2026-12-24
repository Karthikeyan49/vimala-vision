import { describe, expect, it } from "vitest";
import { blankDraft, type PosDraft } from "./draft";
import fixture from "./golden/fixture.json";
import { addItem, addSet, cartView, changeVariant, lineCap, listRate, pctOf, priceCart, setLineDiscount, setLinePrice, setQty } from "./priceCart";
import type { PosCatalog, PosDevice } from "./store";

const catalog = { channel: "retail", schools: [], policy: { max_discount_pct: 10 }, business: {}, generated_at: "x", ...fixture } as unknown as PosCatalog;
const view = cartView(catalog, null), at = { online: true, device: fixture.device as PosDevice };
const item = (id: number) => view.items.find((i) => i.id === id)!;
const cart = (...of: [number, number][]) => of.reduce<PosDraft>((d, [id, n]) => priceCart(addItem(d, view, item(id), n, at).draft, view), blankDraft());

describe("changes typed into a row", () => {
  it("quantity: whole pieces, part metres, never nothing", () => {
    const d = cart([101, 1], [106, 1]);
    expect(setQty(d, view, { kind: "line", index: 0 }, 3).draft.lines[0].qty).toBe(3);
    expect(setQty(d, view, { kind: "line", index: 0 }, 1.5).error).toContain("Whole pieces");
    expect(setQty(d, view, { kind: "line", index: 1 }, 2.755).draft.lines[1].qty).toBe(2.755);
    expect(setQty(d, view, { kind: "line", index: 0 }, 0).error).toBe("Enter the quantity");
    const piece = addItem(blankDraft(), view, item(101), 1, at, { pieceCode: "2G1" }).draft;
    expect(setQty(piece, view, { kind: "line", index: 0 }, 2).error).toContain("single piece");
    const set = addSet(blankDraft(), view, view.bundles[0], 1, at).draft;
    expect(setQty(set, view, { kind: "set", ref: set.sets[0].ref }, 2).draft.sets[0].qty).toBe(2);
    expect(setQty(set, view, { kind: "set", ref: set.sets[0].ref }, 1.5).error).toBe("Sets are sold whole");
  });

  it("a quantity above the stock is only warned about", () => {
    const few = cartView({ ...catalog, items: catalog.items.map((i) => ({ ...i, available: 2 })) }, null);
    const r = setQty(cart([101, 1]), few, { kind: "line", index: 0 }, 3);
    expect(r).toMatchObject({ warnings: ["School shirt · 30: only 2 pcs here"], draft: { lines: [{ qty: 3 }] } });
  });

  it("another size keeps quantity, percentage and sales person, takes its own price, and joins its own line", () => {
    const d = setLineDiscount(cart([101, 2], [107, 1]), view, 0, 91, 10, "Sibling").draft;
    const other = changeVariant({ ...d, lines: d.lines.map((l) => ({ ...l, salesperson_id: 5 })) }, view, 0, item(103)).draft.lines[0];
    expect(other).toMatchObject({ variant_id: 103, qty: 2, rate: 617.35, discount_pct: 10, discount: 123.47, discount_reason: "Sibling", salesperson_id: 5, label: "School pant · 30" });
    const joined = changeVariant(cart([101, 2], [102, 1]), view, 1, item(101));
    expect(joined.draft.lines.map((l) => [l.variant_id, l.qty])).toEqual([[101, 3]]);
    expect(joined.row).toBe(0);
    const piece = addItem(blankDraft(), view, item(101), 1, at, { pieceCode: "2G1" }).draft;
    expect(changeVariant(piece, view, 0, item(102)).error).toContain("one marked piece");
  });

  it("a price by hand remembers the list price and goes back to it", () => {
    const d = setLinePrice(cart([103, 1]), view, 0, 600, "Old stock").draft;
    expect(d.lines[0]).toMatchObject({ rate: 600, original_rate: 617.35, price_reason: "Old stock" });
    expect(listRate(d, view, 0)).toBe(617.35);
    expect(setLinePrice(d, view, 0, 617.35, null).draft.lines[0]).toMatchObject({ rate: 617.35, original_rate: null, price_reason: null });
  });

  it("per cent to the paisa, and the most a line may take off", () => {
    expect(pctOf(1365, 7)).toBe(95.55);
    expect(lineCap(cart([101, 1]), view, 0)).toBeLessThanOrEqual(10);
  });
});
