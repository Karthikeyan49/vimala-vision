import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { buildSerialTemplate, parseSerialSheet } from "./serialSheet";

const xlsxFile = (rows: unknown[][], name = "serials.xlsx", sheet = "Sheet1") => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheet);
  const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new File([bytes], name);
};

describe("parseSerialSheet", () => {
  it("reads 100 serials under a Serial No header", async () => {
    const rows = [["Serial No"], ...Array.from({ length: 100 }, (_, i) => [`STB${String(i + 1).padStart(4, "0")}`])];
    const res = await parseSerialSheet(xlsxFile(rows));
    expect(res.rows).toHaveLength(100);
    expect(res.rows[0].serial_no).toBe("STB0001");
    expect(res.rows[99].serial_no).toBe("STB0100");
    expect(res.duplicates).toEqual([]);
  });

  it("keeps every digit of a long numeric serial and skips blank rows", async () => {
    const res = await parseSerialSheet(xlsxFile([["S/N"], [890123456789012], [""], ["  AB-1  "]]));
    expect(res.rows.map((r) => r.serial_no)).toEqual(["890123456789012", "AB-1"]);
  });

  it("reads a header-less list from the first column", async () => {
    const res = await parseSerialSheet(xlsxFile([["X1"], ["X2"], ["X3"]]));
    expect(res.rows.map((r) => r.serial_no)).toEqual(["X1", "X2", "X3"]);
  });

  it("finds the serial column when it is not first", async () => {
    const res = await parseSerialSheet(xlsxFile([["S.No", "Box", "Serial Number"], [1, "STB", "Q-9"], [2, "STB", "Q-10"]]));
    expect(res.rows.map((r) => r.serial_no)).toEqual(["Q-9", "Q-10"]);
  });

  it("reports duplicates case-insensitively", async () => {
    const res = await parseSerialSheet(xlsxFile([["Serial No"], ["abc"], ["ABC"], ["d"], ["abc"]]));
    expect(res.duplicates).toEqual(["ABC"]);
  });

  it("keeps a CSV's leading zeros", async () => {
    const res = await parseSerialSheet(new File(["Serial No\n000123\n000124\n"], "s.csv"));
    expect(res.rows.map((r) => r.serial_no)).toEqual(["000123", "000124"]);
  });

  it("reads asset columns only when asked, and flags bad values", async () => {
    const rows = [
      ["Serial No", "Make", "Expiry date", "Maintenance frequency", "Last maintenance date"],
      ["U1", "APC", "31-03-2028", "Every 3 months", "2026-09-01"],
      ["U2", "APC", "not a date", "weekly", "2099-01-01"],
    ];
    const plain = await parseSerialSheet(xlsxFile(rows));
    expect(plain.rows[0]).toEqual({ serial_no: "U1" });
    expect(plain.problems).toEqual([]);

    const asset = await parseSerialSheet(xlsxFile(rows), { assetColumns: true });
    expect(asset.rows[0]).toEqual({ serial_no: "U1", make: "APC", expiry: "2028-03-31", frequency: "quarterly", last_maintenance: "2026-09-01" });
    expect(asset.problems).toHaveLength(3);
  });

  it("reads the downloaded template's data sheet, not the instructions", async () => {
    const book = buildSerialTemplate();
    expect(book.SheetNames).toEqual(["Serial numbers", "Instructions"]);
    // Fill two serials the way a user would and read the file back.
    const ws = book.Sheets["Serial numbers"];
    ws.A2 = { t: "s", v: "007-A", z: "@" };
    ws.A3 = { t: "s", v: "007-B", z: "@" };
    const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const res = await parseSerialSheet(new File([bytes], "serial-numbers-template.xlsx"));
    expect(res.rows.map((r) => r.serial_no)).toEqual(["007-A", "007-B"]);
    // The Serial No column is written as text so Excel keeps leading zeros.
    const reread = XLSX.read(bytes, { type: "array", cellNF: true });
    expect(reread.Sheets["Serial numbers"].A10?.z).toBe("@");
  });
});
