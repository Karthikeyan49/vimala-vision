import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addDaysIso,
  cappedNote,
  daysBetween,
  formatAmount,
  formatDate,
  formatDateTime,
  formatQty,
  inr,
  inrCompact,
  orderQtySummary,
  pieceLabel,
  todayIso,
} from "@/lib/format";
import { qty } from "@/lib/units";

afterEach(() => {
  vi.useRealTimers();
});

describe("inr", () => {
  it("uses Indian digit grouping with two decimals", () => {
    expect(inr(0)).toBe("₹0.00");
    expect(inr(999)).toBe("₹999.00");
    expect(inr(1000)).toBe("₹1,000.00");
    expect(inr(123456.5)).toBe("₹1,23,456.50");
    expect(inr(123456789)).toBe("₹12,34,56,789.00");
  });

  it("reads the decimal strings PHP sends", () => {
    expect(inr("1250.00")).toBe("₹1,250.00");
    expect(inr(" 1,250.5 ")).toBe("₹1,250.50");
  });

  it("rounds half away from zero without binary drift", () => {
    expect(inr(1.005)).toBe("₹1.01");
    expect(inr(2.675)).toBe("₹2.68");
    expect(inr(1234.565)).toBe("₹1,234.57");
  });

  it("puts the sign before the symbol and never prints minus zero", () => {
    expect(inr(-50)).toBe("-₹50.00");
    expect(inr(-1234567.8)).toBe("-₹12,34,567.80");
    expect(inr(-0.001)).toBe("₹0.00");
  });

  it("renders blank or unreadable values as a dash", () => {
    expect(inr(null)).toBe("—");
    expect(inr(undefined)).toBe("—");
    expect(inr("")).toBe("—");
    expect(inr("abc")).toBe("—");
    expect(inr(Number.NaN)).toBe("—");
  });

  it("can drop the decimals", () => {
    expect(inr(1500, 0)).toBe("₹1,500");
    expect(formatAmount(1234567.891)).toBe("12,34,567.89");
  });

  it("has a compact form for dashboard tiles only", () => {
    expect(inrCompact(125000)).toBe("₹1.25L");
    expect(inrCompact(24000000)).toBe("₹2.40Cr");
    expect(inrCompact(45000)).toBe("₹45.0K");
    expect(inrCompact(950)).toBe("₹950");
  });
});

describe("formatDate", () => {
  it("writes day first, dd-MM-yyyy", () => {
    expect(formatDate("2026-09-13")).toBe("13-09-2026");
    expect(formatDate("2026-01-05 14:05:00")).toBe("05-01-2026");
    expect(formatDate(new Date(2026, 11, 31))).toBe("31-12-2026");
  });

  it("reads a date-only value as a local date, never shifted by a timezone", () => {
    expect(formatDate("2026-03-01")).toBe("01-03-2026");
  });

  it("returns a dash for blank and echoes what it cannot read", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate("")).toBe("—");
    expect(formatDate("2026-02-31")).toBe("2026-02-31");
    expect(formatDate("not a date")).toBe("not a date");
  });

  it("adds a 12-hour time in formatDateTime", () => {
    expect(formatDateTime("2026-09-13 14:05:00")).toBe("13-09-2026, 2:05 pm");
    expect(formatDateTime("2026-09-13 00:30")).toBe("13-09-2026, 12:30 am");
    expect(formatDateTime(undefined)).toBe("—");
  });
});

describe("dates", () => {
  it("todayIso is the LOCAL day, even just after midnight", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 13, 0, 20));
    expect(todayIso()).toBe("2026-09-13");
  });

  it("counts whole calendar days between two dates", () => {
    expect(daysBetween("2026-09-10", "2026-09-13")).toBe(3);
    expect(daysBetween("2026-09-13", "2026-09-10")).toBe(-3);
    expect(daysBetween("2026-02-27", "2026-03-02")).toBe(3);
    expect(daysBetween("2026-09-13 23:59:00", "2026-09-13 00:01:00")).toBe(0);
    expect(daysBetween("garbage", "2026-09-13")).toBeNull();
  });

  it("adds days across a year end", () => {
    expect(addDaysIso("2026-12-30", 3)).toBe("2027-01-02");
  });
});

describe("pieceLabel", () => {
  it("names each garment piece the way the shop does", () => {
    expect(pieceLabel("Pant", 1)).toBe("Pant 1");
    expect(pieceLabel("Full Shirt", "2")).toBe("Full Shirt 2");
    expect(pieceLabel("Blazer", null)).toBe("Blazer");
    expect(pieceLabel("  ", 3)).toBe("Item 3");
  });
});

describe("orderQtySummary", () => {
  it("writes the Excel shorthand in first-seen order", () => {
    const items = [{ short_code: "P" }, { short_code: "FS" }, { short_code: "FS" }, { short_code: "HS" }];
    expect(orderQtySummary(items)).toBe("1P+2FS+1HS");
  });

  it("adds up line quantities", () => {
    expect(orderQtySummary([{ short_code: "P", qty: 2 }, { short_code: "FS", quantity: "2" }, { short_code: "P", qty: 1 }])).toBe(
      "3P+2FS",
    );
  });

  it("resolves the code from a product id when the item carries none", () => {
    const products = [
      { id: 1, short_code: "P" },
      { id: 2, short_code: "HS" },
    ];
    expect(orderQtySummary([{ product_id: 2 }, { product_id: 1 }, { product_id: 2 }], products)).toBe("2HS+1P");
  });

  it("is empty for no items and skips cancelled zero-quantity lines", () => {
    expect(orderQtySummary([])).toBe("");
    expect(orderQtySummary(null)).toBe("");
    expect(orderQtySummary([{ short_code: "P", qty: 0 }, { short_code: "S" }])).toBe("1S");
  });
});

describe("cappedNote", () => {
  it("says how many are shown of how many when the list stopped short", () => {
    expect(cappedNote(200, 312, "most urgent", "finish some to see the rest")).toBe(
      "Showing the 200 most urgent of 312 — finish some to see the rest",
    );
    expect(cappedNote(500, 1500, "oldest")).toBe("Showing the 500 oldest of 1,500");
  });

  it("is null when everything is shown or the total is unknown", () => {
    expect(cappedNote(12, 12, "most urgent")).toBeNull();
    expect(cappedNote(0, 0, "most urgent")).toBeNull();
    expect(cappedNote(200, undefined, "most urgent")).toBeNull();
    expect(cappedNote(200, null, "most urgent")).toBeNull();
  });
});

describe("formatQty and qty precision (QA2-D4)", () => {
  it("preserves up to 3 decimals so a 3-decimal PO balance is never rounded up", () => {
    expect(formatQty(499.568)).toBe("499.568");
    expect(qty(499.568, "m")).toBe("499.568 m");
    expect(formatQty(2)).toBe("2");
    expect(formatQty(2.5)).toBe("2.5");
    expect(formatQty(12.25)).toBe("12.25");
  });
});
