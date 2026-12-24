import { describe, expect, it } from "vitest";
import { currentPeriod, humanise, inr, statusClass } from "@/lib/mptv";

describe("the business presentation rules", () => {
  it("formats money with Indian grouping", () => {
    expect(inr(1254000)).toContain("12,54,000");
  });

  it("humanises stored enum values", () => {
    expect(humanise("partially_received")).toBe("partially received");
  });

  it("maps lifecycle states through the semantic colour vocabulary", () => {
    expect(statusClass("resolved")).toContain("status-delivered");
    expect(statusClass("overdue")).toMatch(/destructive|warning/);
  });

  it("uses a YYYY-MM current-period key", () => {
    expect(currentPeriod()).toMatch(/^\d{4}-\d{2}$/);
  });
});
