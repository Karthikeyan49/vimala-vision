import { describe, expect, it } from "vitest";
import {
  billLineDisplayLabel,
  billTotals,
  bundleLines,
  computeLineDiscounts,
  formatLoyaltyBanner,
  itemDisplayLabel,
  toSync,
  type BillLine,
  type LocalBill,
  type PosBundle,
  type PosItem,
} from "./store";

const item = (id: number, rate: number): PosItem => ({
  id, variant_sku: `V${id}`, size: "M", colour: null, tier: null, barcode: null, item_id: id, sku: `I${id}`, name: `Item ${id}`, item_type: "garment", uom: "pc",
  category: "x", school_id: null, tax_rate: 5, stock_tracked: true, label: `Item ${id} · M`, available: 10, rate, price_rule_id: null, tax_included: true, discount_cap: null,
});

describe("bundleLines", () => {
  const set: PosBundle = { id: 9, code: "SET-1", name: "Chudidar set M", kind: "set", tier: null, school_id: null, size: "M", barcode: null, price: 800, parts: [{ variant_id: 1, qty: 1 }, { variant_id: 2, qty: 1 }], available: 3 };
  it("shares the set price over the parts and adds up exactly", () => {
    const lines = bundleLines(set, 1, [item(1, 500), item(2, 400)], "r1");
    expect(lines).toHaveLength(2);
    expect(billTotals(lines, 0).net).toBe(800);
    expect(lines.every((l) => l.discount >= 0 && l.bundle_ref === "r1")).toBe(true);
  });
  it("works for packages with several of a part", () => {
    const pkg: PosBundle = { ...set, kind: "package", price: 999, parts: [{ variant_id: 1, qty: 3 }, { variant_id: 2, qty: 2 }] };
    const lines = bundleLines(pkg, 2, [item(1, 120), item(2, 85)], "r2");
    expect(lines.map((l) => l.qty)).toEqual([6, 4]);
    expect(billTotals(lines, 0).net).toBe(1998);
  });
});

describe("toSync", () => {
  it("keeps per-line salesperson overrides and piece codes in sync payloads", () => {
    const bill: LocalBill = {
      local_id: "loc-1", bill_no: "C1-0001", billed_at: "2026-11-14 10:00:00", offline: true,
      school_id: null, customer_name: null, customer_phone: null, salesperson_id: 5, salesperson: "Asha",
      lines: [
        { variant_id: 1, label: "Shirt · M", uom: "pc", qty: 1, rate: 500, discount: 0, tax_rate: 5, tax_included: true, piece_code: "2G00001" },
        { variant_id: 2, label: "Pant · M", uom: "pc", qty: 2, rate: 400, discount: 0, tax_rate: 5, tax_included: true, salesperson_id: 9, salesperson_name: "Bala" },
      ],
      discount: 0, discount_reason: null, payment_type: "cash", cash_amount: 1300, upi_amount: 0, upi_ref: null,
      tendered: 1300, print_count: 1, net: 1300, cashier: "Cashier",
    };
    const payload = toSync(bill);
    expect(payload.salesperson_id).toBe(5);
    expect(payload.lines[0].salesperson_id).toBeNull();
    expect(payload.lines[0].piece_code).toBe("2G00001");
    expect(payload.lines[1].salesperson_id).toBe(9);
    expect(payload.lines[1].piece_code).toBeNull();
  });
});

describe("POS display labels and loyalty banner", () => {
  it("prefers non-blank print_name on catalog items and bill lines", () => {
    expect(
      itemDisplayLabel({
        label: "Boys Blazer Navy",
        print_name: "School Blazer",
        size: "32",
        colour: "Navy",
        tier: "sr",
      }),
    ).toBe("School Blazer · 32 · Navy · sr");

    expect(
      itemDisplayLabel({
        label: "Boys Blazer Navy",
        print_name: "   ",
        size: "",
        colour: "",
        tier: "",
      }),
    ).toBe("Boys Blazer Navy");

    expect(billLineDisplayLabel({ label: "Full Line Label", print_name: "Blazer Print" })).toBe("Blazer Print");
    expect(billLineDisplayLabel({ label: "Full Line Label", print_name: "" })).toBe("Full Line Label");
  });

  it("formats masked loyalty card savings banner only when saving > 0", () => {
    expect(formatLoyaltyBanner("9876543210", 45.5)).toBe("Loyalty card ••3210: saved ₹45.50");
    expect(formatLoyaltyBanner("123", 10)).toBe("Loyalty card ••123: saved ₹10.00");
    expect(formatLoyaltyBanner("", 10)).toBeNull();
    expect(formatLoyaltyBanner("9876543210", 0)).toBeNull();
  });
});

describe("POS line discount, lock_discount, and loyalty math", () => {
  const mkLine = (overrides: Partial<BillLine> = {}): BillLine => ({
    variant_id: 1,
    label: "Shirt · M",
    uom: "pc",
    qty: 2,
    rate: 500,
    tax_rate: 5,
    tax_included: false,
    discount: 0,
    ...overrides,
  });

  it("scales percentage discounts on qty change, honours lock_discount, and stacks loyalty discount", () => {
    const unlockedItem: Pick<PosItem, "lock_discount" | "loyalty_discount_pct"> = {
      lock_discount: false,
      loyalty_discount_pct: 5,
    };
    const updated = computeLineDiscounts(mkLine({ qty: 3, discount_pct: 10 }), unlockedItem, true);
    // gross = 1500, manual 10% = 150, loyalty 5% = 75, total discount = 225
    expect(updated.discount_pct).toBe(10);
    expect(updated.loyalty_discount).toBe(75);
    expect(updated.discount).toBe(225);

    const noCard = computeLineDiscounts(mkLine({ qty: 3, discount_pct: 10 }), unlockedItem, false);
    expect(noCard.loyalty_discount).toBe(0);
    expect(noCard.discount).toBe(150);

    const lockedItem: Pick<PosItem, "lock_discount" | "loyalty_discount_pct"> = {
      lock_discount: true,
      loyalty_discount_pct: 5,
    };
    const locked = computeLineDiscounts(
      mkLine({ qty: 2, discount: 100, discount_pct: 10, discount_reason: "Promo" }),
      lockedItem,
      true,
    );
    expect(locked.lock_discount).toBe(true);
    expect(locked.discount_pct).toBeNull();
    expect(locked.discount_reason).toBeNull();
    expect(locked.loyalty_discount).toBe(50);
    expect(locked.discount).toBe(50);
  });

  it("excludes locked lines from discountable total and bill discount GST pro-ration", () => {
    const locked = mkLine({ variant_id: 1, qty: 1, rate: 1000, tax_rate: 12, tax_included: true, discount: 0, lock_discount: true });
    const unlocked = mkLine({ variant_id: 2, qty: 1, rate: 1000, tax_rate: 5, tax_included: true, discount: 0, lock_discount: false });

    const totals = billTotals([locked, unlocked], 100);
    expect(totals.subtotal).toBe(2000);
    expect(totals.discountable).toBe(1000);
    // Locked line tax stays 1000*12/112; unlocked gets full 100 bill discount -> 900*5/105 -> total 150.00
    expect(totals.tax).toBe(150);
    expect(totals.net).toBe(1900);
  });

  it("includes loyalty_card_no and line discount/loyalty fields in toSync payload", () => {
    const base: LocalBill = {
      local_id: "loc-2",
      bill_no: "C1-0002",
      billed_at: "2026-11-15 01:00:00",
      offline: true,
      school_id: null,
      customer_name: null,
      customer_phone: null,
      loyalty_card_no: "CARD-7788",
      salesperson_id: 5,
      salesperson: "Asha",
      lines: [
        mkLine({
          qty: 2,
          rate: 500,
          discount: 150,
          discount_pct: 10,
          discount_reason: "Minor defect",
          loyalty_discount: 50,
        }),
      ],
      discount: 0,
      discount_reason: null,
      payment_type: "cash",
      cash_amount: 850,
      upi_amount: 0,
      upi_ref: null,
      tendered: 850,
      print_count: 1,
      net: 850,
      cashier: "Cashier",
    };

    const synced = toSync(base);
    expect(synced.loyalty_card_no).toBe("CARD-7788");
    expect(synced.lines[0].discount).toBe(150);
    expect(synced.lines[0].discount_pct).toBe(10);
    expect(synced.lines[0].discount_reason).toBe("Minor defect");
    expect(synced.lines[0].loyalty_discount).toBe(50);
  });
});
