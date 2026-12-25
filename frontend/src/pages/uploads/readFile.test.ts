import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

/** A file as Excel itself saves it: a date is a number of days with a date format. 46381 is 25-12-2026. */
const excel = (bookType: "xlsx" | "xls" | "xlsb", cells: Record<string, XLSX.CellObject>, date1904 = false) => {
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, { "!ref": "A1:D3", ...cells }, "Report"); if (date1904) wb.Workbook = { WBProps: { date1904: true } };
  const bytes = XLSX.write(wb, { type: "array", bookType }) as ArrayBuffer; return { arrayBuffer: async () => bytes } as File;
};
const s = (v: string): XLSX.CellObject => ({ t: "s", v }); const n = (v: number, z: string): XLSX.CellObject => ({ t: "n", v, z });
const written = (t: string) => ({ arrayBuffer: async () => { const b = new TextEncoder().encode(t); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } }) as File;

// The day must be the same on every computer, so all of this runs in Indian time and in UTC.
describe.each([["Asia/Kolkata", -330], ["UTC", 0]] as const)("real dates, on a computer in %s", (zone, minutes) => {
  const before = process.env.TZ;
  beforeAll(() => { process.env.TZ = zone; }); afterAll(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; });
  it("really runs in that time zone", () => expect(new Date(2026, 11, 25).getTimezoneOffset()).toBe(minutes));
  it.each(["xlsx", "xls", "xlsb"] as const)("keeps the day of an Excel date in %s, with and without a time", async (type) => {
    const [r] = await readSheets(excel(type, { A1: s("Expiry"), B1: s("Ends at"), C1: s("Starts at"), D1: s("Amount"), A2: n(46381, "dd-mm-yyyy"), B2: n(46381 + 86_399 / 86_400, "dd-mm-yyyy hh:mm:ss"), C2: n(46381 + 1 / 86_400, "m/d/yy h:mm"), D2: n(46381, "0.00"), A3: n(46082, "dd-mmm-yy"), B3: n(46446, "yyyy-mm-dd"), C3: n(45351, "dd/mm/yyyy"), D3: n(450.5, "0.00") }));
    expect(r.rows[1]).toEqual(["2026-12-25", "2026-12-25", "2026-12-25", "46381"]);
    expect(r.rows[2]).toEqual(["2026-03-01", "2027-02-28", "2024-02-29", "450.5"]);
  });
  it("reads a file made on an old Mac, which counts from 1904", async () => { const [r] = await readSheets(excel("xlsx", { A1: s("Expiry"), A2: n(46381 - 1462, "dd-mm-yyyy") }, true)); expect(r.rows[1][0]).toBe("2026-12-25"); });
  it("reads the dates of a Strict file, which are text inside it", async () => {
    const plain = new Uint8Array(await excel("xlsx", { A1: s("Expiry"), B1: s("Ends at"), C1: s("User"), A2: n(1111, "dd-mm-yyyy"), B2: n(2222, "General"), C2: s("abc"), A3: n(46381, "dd-mm-yyyy") }).arrayBuffer());
    const zip = XLSX.CFB.read(plain, { type: "array" }) as { FullPaths: string[]; FileIndex: { content: Uint8Array; size: number }[] }; const i = zip.FullPaths.findIndex((f) => f.endsWith("sheet1.xml"));
    const xml = new TextDecoder().decode(Uint8Array.from(zip.FileIndex[i].content)); const strict = xml.replace(/<c r="A2"([^>]*?)(?: t="n")?><v>1111/, '<c r="A2"$1 t="d"><v>2026-12-25').replace(/<c r="B2"([^>]*?)(?: t="n")?><v>2222/, '<c r="B2"$1 t="d"><v>2026-12-25T00:00:00.000');
    expect(strict.match(/t="d"/g)).toHaveLength(2); const out = new TextEncoder().encode(strict); zip.FileIndex[i].content = out; zip.FileIndex[i].size = out.length;
    const bytes = Uint8Array.from(XLSX.CFB.write(zip as never, { type: "array", fileType: "zip" } as never) as ArrayLike<number>); const [r] = await readSheets({ arrayBuffer: async () => bytes.buffer } as unknown as File);
    expect([r.rows[1][0].slice(0, 10), r.rows[1][1].slice(0, 10), r.rows[1][2], r.rows[2][0]]).toEqual(["2026-12-25", "2026-12-25", "abc", "2026-12-25"]);
  });
  it("leaves the text of a CSV alone: no American dates, no lost zeros", async () => { const [r] = await readSheets(written("User,Expiry,Landline\nabc,05/12/2026,04177200001\nxyz,25-12-2026,04177200002\n")); expect(r.rows.slice(1)).toEqual([["abc", "05/12/2026", "04177200001"], ["xyz", "25-12-2026", "04177200002"]]); });
  it("the same for a web page saved as .xls", async () => { const [r] = await readSheets(written("<html><body><table><tr><td>User</td><td>Expiry</td></tr><tr><td>04177200001</td><td>05/12/2026</td></tr></table></body></html>")); expect(r.rows[1]).toEqual(["04177200001", "05/12/2026"]); });
  it("skips empty rows and shows an error in a cell as empty", async () => { const [r] = await readSheets(excel("xlsx", { A1: s("User"), B1: s("Plan"), A3: s("abc"), B3: { t: "e", v: 42 } })); expect(r.rows).toEqual([["User", "Plan", "", ""], ["abc", "", "", ""]]); });
});
