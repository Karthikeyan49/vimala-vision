import { describe, expect, it } from "vitest";
import { applySizeStep, marginFromSale, netUnitRate, saleFromMargin } from "./receiptHelpers";

describe("receipt pricing helpers", () => {
  it("computes net unit cost after row discount %", () => {
    expect(netUnitRate(500, 10)).toBe(450);
    expect(netUnitRate("250", "12.5")).toBe(218.75);
    expect(netUnitRate(100, "")).toBe(100);
  });

  it("computes selling price from margin and reverse margin from sale", () => {
    expect(saleFromMargin(450, "40")).toBe("630");
    expect(marginFromSale(450, "630")).toBe("40");
  });

  it("cascades size step % from smallest size per item and leaves independent items separate", () => {
    const rows = [
      { item_id: 1, sort_order: 2, cost: 500, sale_rate: "700", margin_pct: "40" },
      { item_id: 1, sort_order: 1, cost: 500, sale_rate: "700", margin_pct: "40" },
      { item_id: 1, sort_order: 3, cost: 500, sale_rate: "700", margin_pct: "40" },
      { item_id: 2, sort_order: 1, cost: 300, sale_rate: "420", margin_pct: "40" },
    ];
    const stepped = applySizeStep(rows, "10");
    // Smallest size of item 1 (idx 1) keeps 700, idx 0 (sort 2) gets 770, idx 2 (sort 3) gets 847.
    expect(stepped[1].sale_rate).toBe("700");
    expect(stepped[0].sale_rate).toBe("770");
    expect(stepped[0].margin_pct).toBe("54");
    expect(stepped[2].sale_rate).toBe("847");
    expect(stepped[2].margin_pct).toBe("69.4");
    // Item 2 has a single size, untouched.
    expect(stepped[3].sale_rate).toBe("420");

    // Editing larger size manually (idx 0) should not trigger overwrite when onlyIfSmallestChangedIdx = 0.
    const manualEdit = stepped.map((r, i) => (i === 0 ? { ...r, sale_rate: "790" } : r));
    const preserved = applySizeStep(manualEdit, "10", 0);
    expect(preserved[0].sale_rate).toBe("790");
    expect(preserved[2].sale_rate).toBe("847");

    // Editing smallest size (idx 1) cascades again to idx 0 and idx 2.
    const smallestEdit = preserved.map((r, i) => (i === 1 ? { ...r, sale_rate: "800" } : r));
    const recascaded = applySizeStep(smallestEdit, "10", 1);
    expect(recascaded[0].sale_rate).toBe("880");
    expect(recascaded[2].sale_rate).toBe("968");
  });
});
