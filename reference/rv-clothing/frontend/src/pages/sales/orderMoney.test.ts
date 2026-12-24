import { describe, expect, it } from "vitest";
import { goodsTotal } from "./orderMoney";

const gst = { limit: 2500, above: 18 };
const garment = { item_type: "garment", item_tax_rate: 5, tax_rate: 5 };

// The same figures as ZA2_LastChoicesTest (API).
describe("goodsTotal", () => {
  const a = { ...garment, qty: "3", rate: "2800", discount_pct: "5", tax_included: false };
  const b = { ...garment, qty: "1", rate: "3000", tax_included: true };
  const c = { ...garment, qty: "3", rate: "1050", tax_included: true };

  it("adds 18% to a garment above the limit and none to a price with GST", () => {
    expect(goodsTotal([a], 0, gst)).toBe(9416.4);
    expect(goodsTotal([a, b, c], 0, gst)).toBe(15566.4);
  });
  it("lowers the GST when the order discount brings a piece under the limit", () => {
    expect(goodsTotal([a, b, c], 1000, gst)).toBe(13595.65);
    const one = { ...garment, qty: "1", rate: "2600", tax_included: false };
    expect(goodsTotal([one], 117.99, gst)).toBe(2950.01);
    expect(goodsTotal([one], 118, gst)).toBe(2625);
  });
  it("gives the same for a saved line, which already has 18%", () => {
    expect(goodsTotal([{ ...a, tax_rate: 18 }, { ...b, tax_rate: 18 }, c], 1000, gst)).toBe(13595.65);
  });
  it("leaves fabric, one rate for all and an empty line alone", () => {
    expect(goodsTotal([{ item_type: "fabric", tax_rate: 5, item_tax_rate: 5, qty: 1, rate: 3000, tax_included: false }], 150, gst)).toBe(3000);
    expect(goodsTotal([a], 0, { limit: 0, above: 18 })).toBe(8379);
    expect(goodsTotal([{ qty: "", rate: "" }], 100, gst)).toBe(0);
  });
});
