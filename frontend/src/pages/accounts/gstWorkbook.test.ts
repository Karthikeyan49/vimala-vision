import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { gstSheets, type GstData, type GstMonth } from "./gstWorkbook";

const row = { src: "collection", record_id: 1, date: "2026-11-20", bill_no: "BILL-0002", party: "Anbu Sample", gstin: "", what: "RailWire recharge", hsn: "9984", qty: 1, rate: 18, taxable: 846.62, cgst: 76.19, sgst: 76.19, igst: 0, total: 999 };
const total = { taxable: 846.62, cgst: 76.19, sgst: 76.19, igst: 0, total: 999, tax: 152.38, count: 1 };
const data: GstData = { month: "2026-11", covers: "full", rate: 18, state: "33", gstin: "", sac: "9984", no_share: 0, online_ours: 0, sales: [row], sales_total: total, hsn: [{ ...row, qty: 1 }], purchases: [], purchases_total: { ...total, taxable: 0, cgst: 0, sgst: 0, total: 0, tax: 0, count: 0 } };
const months: GstMonth[] = [{ month: "2026-11", sales: total, purchases: data.purchases_total, to_pay: 152.38 }];

describe("the auditor's Excel file", () => {
  it("has the four sheets, with amounts as numbers and dates as DD-MM-YYYY", () => {
    const [sales, purchases, hsn, monthly] = gstSheets(data, months);
    expect([sales.name, purchases.name, hsn.name, monthly.name]).toEqual(["Sales register", "Purchase register", "HSN summary", "Monthly totals"]);
    expect(sales.rows[1]).toEqual(["20-11-2026", "BILL-0002", "Anbu Sample", "", "RailWire recharge", "9984", 18, 846.62, 76.19, 76.19, 0, 999]);
    expect(monthly.rows[1]).toEqual(["11-2026", 846.62, 152.38, 0, 0, 152.38]);
  });
  it("every row is as wide as its heading, so no amount slips under another column", () => {
    for (const s of gstSheets(data, months)) for (const r of s.rows) expect(r.length).toBe(s.rows[0].length);
  });
  it("shows no tax while it is not chosen what the bill covers", () => {
    const [sales, , hsn, monthly] = gstSheets({ ...data, covers: "", sales: null, sales_total: null, hsn: null }, [{ ...months[0], sales: null, to_pay: null }]);
    expect(sales.rows).toHaveLength(1); expect(hsn.rows).toHaveLength(1);
    expect(monthly.rows[1]).toEqual(["11-2026", "Not known", "Not known", 0, 0, "Not known"]);
  });
  it("keeps a code with a leading zero, and the amounts can be added in Excel", () => {
    const sheet = XLSX.utils.aoa_to_sheet(gstSheets({ ...data, sales: [{ ...row, hsn: "0099" }] }, months)[0].rows);
    expect(sheet.F2.v).toBe("0099"); expect(sheet.L2.t).toBe("n");
  });
});
