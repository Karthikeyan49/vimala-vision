import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { guess, headingRow, headings, readSheets } from "./readFile";

const file = (rows: unknown[][], type: "xlsx" | "csv" = "xlsx") => {
  const ws = XLSX.utils.aoa_to_sheet(rows, { cellDates: true }); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "Report");
  const bytes = XLSX.write(wb, { type: "array", bookType: type }) as ArrayBuffer;
  return { arrayBuffer: async () => bytes } as File;
};

describe("reading a made-up portal file", () => {
  it("keeps a landline and a mobile as they are, and dates as dates", async () => {
    const [s] = await readSheets(file([["User ID", "Mobile", "Expiry"], ["04177200001", 9876543210, new Date(2026, 11, 25)]]));
    expect(s.rows[1]).toEqual(["04177200001", "9876543210", "2026-12-25"]);
  });
  it("finds the headings under a title", () => {
    const rows = [["Subscriber report"], ["From 01-12-2026"], ["User Name", "Customer Name", "Contact", "Expiry Date"], ["abc1", "Kumar", "9876543210", "25-12-2026"]];
    expect(headingRow(rows)).toBe(2);
  });
  it("tells two columns with the same name apart", () => expect(headings(["Name", "Name", ""])).toEqual(["Name", "Name (2)", "Column 3"]));
  it("guesses the usual names and leaves the rest empty", () => {
    const g = guess(["Username", "Customer Name", "Mobile No", "Address", "Package", "Expiry Date", "Zone"]);
    expect(g).toMatchObject({ user_ref: "Username", name: "Customer Name", phone: "Mobile No", address: "Address", plan: "Package", plan_end: "Expiry Date", area: "Zone" });
    expect(g.amount).toBeUndefined();
  });
});
