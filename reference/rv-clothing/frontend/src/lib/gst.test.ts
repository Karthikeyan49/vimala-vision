import { describe, expect, it } from "vitest";
import { amountInWords, numberInWords } from "./amountInWords";
import { isValidGstin, isValidIfsc, isValidPan, placeOfSupply, splitTax, stateLabel, stateOf } from "./gst";

describe("GST place of supply and split", () => {
  it("halves intra-state tax into CGST and SGST, the odd paisa to SGST", () => {
    expect(splitTax(180.25, "33", "33")).toEqual({ cgst: 90.12, sgst: 90.13, igst: 0, intra: true });
  });

  it("charges IGST to another state", () => {
    expect(splitTax(180.25, "29", "33")).toEqual({ cgst: 0, sgst: 0, igst: 180.25, intra: false });
  });

  it("finds the state from the state code, else the GSTIN, else the business", () => {
    expect(stateOf("32", "33AAAAA0000A1Z5")).toBe("32");
    expect(stateOf(null, "29AAAAA0000A1Z5")).toBe("29");
    expect(stateOf(null, null)).toBeNull();
    expect(placeOfSupply(null, null, "33")).toBe("33");
    expect(stateLabel("33")).toBe("33-Tamil Nadu");
  });

  it("checks a GSTIN's check digit, a PAN and an IFSC", () => {
    expect(isValidGstin("27AAPFU0939F1ZV")).toBe(true);
    expect(isValidGstin("27AAPFU0939F1ZX")).toBe(false);
    expect(isValidPan("AAPFU0939F")).toBe(true);
    expect(isValidPan("AAPF0939F")).toBe(false);
    expect(isValidIfsc("SBIN0001234")).toBe(true);
    expect(isValidIfsc("SBIN1001234")).toBe(false);
  });
});

describe("amount in words", () => {
  it("uses lakh and crore", () => {
    expect(numberInWords(125430)).toBe("One Lakh Twenty-Five Thousand Four Hundred Thirty");
    expect(numberInWords(30500000)).toBe("Three Crore Five Lakh");
  });

  it("prints rupees and paise", () => {
    expect(amountInWords(1250.5)).toBe("Rupees One Thousand Two Hundred Fifty and Fifty Paise Only");
    expect(amountInWords(0)).toBe("Rupees Zero Only");
  });
});
