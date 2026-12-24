import { describe, expect, it } from "vitest";
import { copyFromItemDetail, generateSizeRange, type CopySourceDetail } from "@/pages/catalog/ItemForm";

describe("generateSizeRange", () => {
  it("generates even/custom-step whole-number sizes inclusively", () => {
    expect(generateSizeRange("20", "30", "2")).toEqual({
      sizes: ["20", "22", "24", "26", "28", "30"],
    });
    expect(generateSizeRange("32", "36", "1")).toEqual({
      sizes: ["32", "33", "34", "35", "36"],
    });
    expect(generateSizeRange("28", "28", "2")).toEqual({
      sizes: ["28"],
    });
  });

  it("refuses non-numeric inputs, bad steps, reversed bounds, and ranges above 40 sizes", () => {
    expect(generateSizeRange("S", "XL", "1").error).toBeTruthy();
    expect(generateSizeRange("20", "30", "0").error).toBeTruthy();
    expect(generateSizeRange("30", "20", "2").error).toBeTruthy();
    const tooMany = generateSizeRange("1", "41", "1");
    expect(tooMany.sizes).toEqual([]);
    expect(tooMany.error).toContain("40");
    expect(generateSizeRange("2", "80", "2").sizes).toHaveLength(40);
  });
});

describe("copyFromItemDetail", () => {
  it("copies classification, pricing, incentive and active variants while clearing SKU, short name, and photo", () => {
    const src: CopySourceDetail = {
      item: {
        item_type: "garment",
        sourcing: "purchased",
        name: "Boys Formal Shirt",
        print_name: "Formal Shirt",
        category: "Shirts",
        type_label: "Formal",
        item_group: "School Uniform",
        section_group: "Boys Wear",
        uom: "pc",
        colour: "White",
        section: "School",
        floor: "1st Floor",
        school_id: 7,
        party_id: null,
        client_name: null,
        wearer: "boys",
        class_range: "1-10",
        fabric_width: null,
        gsm: null,
        base_rate: 450,
        tax_rate: 5,
        hsn_code: "62052000",
        default_margin_pct: 35,
        sales_discount_pct: 10,
        lock_discount: false,
        loyalty_discount_pct: 2,
        incentive_type: "per_piece",
        incentive_value: 15,
        stock_tracked: true,
        customizable: false,
        is_active: true,
        brand: "RV",
        manufacturer: "KMR",
        needs_labelling: true,
        barcode_per_piece: true,
        dhobi_mark: "none",
        dhobi_stitch: false,
        kit_fabric_variant_id: null,
        kit_fabric_label: null,
        kit_metres: null,
      },
      variants: [
        { size: "28", tier: null, rate: 450, is_active: true },
        { size: "30", tier: null, rate: 470, is_active: true },
        { size: "32", tier: null, rate: 490, is_active: false },
      ],
    };

    const copied = copyFromItemDetail(src);
    expect(copied.sku).toBe("");
    expect(copied.short_name).toBe("");
    expect(copied.image_path).toBeNull();
    expect(copied.image_file_id).toBeNull();
    expect(copied.name).toBe("Boys Formal Shirt (copy)");
    expect(copied.print_name).toBe("Formal Shirt (copy)");
    expect(copied.type_label).toBe("Formal");
    expect(copied.item_group).toBe("School Uniform");
    expect(copied.section_group).toBe("Boys Wear");
    expect(copied.school_id).toBe(7);
    expect(copied.default_margin_pct).toBe("35");
    expect(copied.sales_discount_pct).toBe("10");
    expect(copied.loyalty_discount_pct).toBe("2");
    expect(copied.incentive_type).toBe("per_piece");
    expect(copied.incentive_value).toBe("15");
    expect(copied.sizes).toEqual(["28", "30"]);
  });

  it("clears sales_discount_pct when lock_discount is truthy (boolean or 1)", () => {
    const src: CopySourceDetail = {
      item: {
        item_type: "essential",
        sourcing: "purchased",
        name: "Steel Box",
        category: "Hostel",
        uom: "pc",
        colour: null,
        section: null,
        floor: null,
        school_id: null,
        fabric_width: null,
        gsm: null,
        base_rate: 1200,
        tax_rate: 12,
        hsn_code: "7323",
        sales_discount_pct: 5,
        lock_discount: 1,
        incentive_type: null,
        stock_tracked: true,
        customizable: false,
        is_active: true,
        kit_fabric_variant_id: null,
        kit_fabric_label: null,
        kit_metres: null,
      },
      variants: [
        { size: null, tier: "basic", rate: 1000, is_active: true },
        { size: null, tier: "premium", rate: 1500, is_active: true },
      ],
    };

    const copied = copyFromItemDetail(src);
    expect(copied.lock_discount).toBe(true);
    expect(copied.sales_discount_pct).toBe("");
    expect(copied.incentive_type).toBe("none");
    expect(copied.incentive_value).toBe("");
    expect(copied.tiers).toEqual({ basic: "1000", premium: "1500" });
  });
});
