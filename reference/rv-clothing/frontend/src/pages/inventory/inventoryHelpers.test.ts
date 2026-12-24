import { describe, expect, it } from "vitest";
import {
  OPENING_CSV_TEMPLATE,
  parseOpeningStockCsv,
  parseScanInput,
  splitCsvLine,
} from "./inventoryHelpers";

describe("inventoryHelpers", () => {
  describe("parseScanInput", () => {
    it("parses plain barcode as qty 1", () => {
      expect(parseScanInput("8901234567890")).toEqual({
        qty: 1,
        code: "8901234567890",
      });
      expect(parseScanInput("  SHIRT-WHT-32  ")).toEqual({
        qty: 1,
        code: "SHIRT-WHT-32",
      });
    });

    it("parses quantity prefix with asterisk (like POS)", () => {
      expect(parseScanInput("3*8901234567890")).toEqual({
        qty: 3,
        code: "8901234567890",
      });
      expect(parseScanInput("12.5 * ROLL-0091")).toEqual({
        qty: 12.5,
        code: "ROLL-0091",
      });
    });

    it("returns null for blank or invalid inputs", () => {
      expect(parseScanInput("")).toBeNull();
      expect(parseScanInput("   ")).toBeNull();
      expect(parseScanInput("0*BARCODE")).toBeNull();
      expect(parseScanInput("3*   ")).toBeNull();
    });
  });

  describe("splitCsvLine", () => {
    it("splits quoted and unquoted CSV fields", () => {
      expect(splitCsvLine('SHIRT-32,"Karur, Shop",25,185.00,"LOT ""A"""')).toEqual([
        "SHIRT-32",
        "Karur, Shop",
        "25",
        "185.00",
        'LOT "A"',
      ]);
    });
  });

  describe("parseOpeningStockCsv", () => {
    it("parses the template CSV with header row", () => {
      const rows = parseOpeningStockCsv(OPENING_CSV_TEMPLATE);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual({
        sku: "SHIRT-WHT-32",
        barcode: "",
        location_code: "KRR-SHOP",
        qty: "25",
        unit_cost: "185.00",
        lot_no: "",
      });
      expect(rows[1]).toEqual({
        sku: "FAB-SUIT-NVY",
        barcode: "",
        location_code: "KRR-WH",
        qty: "120.5",
        unit_cost: "95.00",
        lot_no: "LOT-2026-01",
      });
    });

    it("parses headerless positional CSV rows and alternate column names", () => {
      const positional = parseOpeningStockCsv("SKU-1,BC-1,WH,10,99.5,LOT-1");
      expect(positional).toEqual([
        {
          sku: "SKU-1",
          barcode: "BC-1",
          location_code: "WH",
          qty: "10",
          unit_cost: "99.5",
          lot_no: "LOT-1",
        },
      ]);

      const altHeader = parseOpeningStockCsv(
        "variant_sku,location,metres,cost,roll_no\nFAB-01,WH-MAIN,42.5,110,ROLL-7",
      );
      expect(altHeader).toEqual([
        {
          sku: "FAB-01",
          barcode: "",
          location_code: "WH-MAIN",
          qty: "42.5",
          unit_cost: "110",
          lot_no: "ROLL-7",
        },
      ]);
    });
  });
});
