import { describe, expect, it } from "vitest";
import { findItems, itemIndex, sizesOf, type Hit } from "./find";
import { cartView } from "./priceCart";
import type { PosCatalog, PosItem } from "./store";

const item = (id: number, name: string, size: string | null, more: Partial<PosItem> = {}): PosItem => ({
  id, item_id: more.item_id ?? id, variant_sku: `SKU-${id}`, sku: `S-${id}`, name, size, colour: null, tier: null, barcode: `89${id}`, item_type: "garment", uom: "pc", category: "Garment", school_id: null, tax_rate: 5, stock_tracked: true,
  label: [name, size].filter(Boolean).join(" · "), available: 5, rate: 100, price_rule_id: 1, tax_included: true, discount_cap: null, ...more,
});
const catalog = {
  schools: [{ id: 1, name: "Vidya Vikas" }, { id: 2, name: "Sun Valley" }], generated_at: "x", policy: {}, business: {},
  bundles: [{ id: 9, code: "SET-1", name: "Boys full set", kind: "set", tier: null, school_id: null, size: "30", barcode: null, price: 900, available: 2, parts: [] }],
  items: [item(1, "School shirt", "S", { item_id: 1, colour: "White" }), item(2, "School shirt", "M", { item_id: 1 }), item(3, "School shirt", "L", { item_id: 1, available: 0 }), item(4, "Tie", null, { school_id: 1 }), item(5, "Skirt", "30", { school_id: 2 }), item(6, "Old shirt", "30", { available: 0 })],
} as unknown as PosCatalog;
const names = (hits: Hit[]) => hits.map((h) => (h.kind === "item" ? h.item.label : h.bundle.name));
const find = (typed: string, school: number | null = null) => names(findItems(itemIndex(cartView(catalog, school)), typed));

describe("finding an item", () => {
  it("by letters of its name, sizes in their order, what is not here last", () => {
    expect(find("shi")).toEqual(["School shirt · S", "School shirt · M", "School shirt · L", "Old shirt · 30"]);
  });
  it("by name and size, in any order, and by colour", () => {
    expect(find("m shirt")[0]).toBe("School shirt · M");
    expect(find("shirt white")).toEqual(["School shirt · S"]);
  });
  it("by school; an item of another school is not offered", () => {
    expect(find("vidya")).toEqual(["Tie"]);
    expect(find("skirt", 1)).toEqual([]);
    expect(find("skirt", 2)).toEqual(["Skirt · 30"]);
  });
  it("by SKU or barcode, the exact one first; sets too", () => {
    expect(find("sku-4")[0]).toBe("Tie");
    expect(find("892")[0]).toBe("School shirt · M");
    expect(find("full set")).toEqual(["Boys full set"]);
  });
  it("every word must be found, and one letter is too little", () => {
    expect(find("shirt zebra")).toEqual([]);
    expect(find("s")).toEqual([]);
  });
  it("lists the sizes of an item in order", () => {
    expect(sizesOf(cartView(catalog, null), { item_id: 1 }).map((i) => i.size)).toEqual(["S", "M", "L"]);
  });
});
