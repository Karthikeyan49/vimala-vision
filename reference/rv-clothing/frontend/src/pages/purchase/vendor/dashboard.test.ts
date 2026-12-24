import { describe, expect, it } from "vitest";
import { cycleCells, vendorTabs } from "./dashboard";

describe("vendor dashboard navigation", () => {
  it("shows job work only for a job worker and all six purchase stages lead to an available tab", () => {
    expect(vendorTabs(false).map((t) => t.value)).not.toContain("job-work");
    expect(vendorTabs(true).map((t) => t.value)).toContain("job-work");
    expect(cycleCells.map((c) => c.label)).toEqual(["RFQs", "Orders", "Goods received", "Bills", "Paid", "Returned"]);
    for (const cell of cycleCells) expect(vendorTabs(false).some((t) => t.value === cell.tab)).toBe(true);
    expect(new Set(vendorTabs(true).map((t) => t.value)).size).toBe(vendorTabs(true).length);
  });
  it("keeps contact management usable without making forbidden money requests", () => {
    expect(vendorTabs(true, false, false).map((t) => t.value)).toEqual(["overview", "items", "notes"]);
    expect(vendorTabs(true, true, false).some((t) => t.value === "statement")).toBe(true);
    expect(vendorTabs(true, true, false).some((t) => t.value === "rfqs")).toBe(false);
  });
});
