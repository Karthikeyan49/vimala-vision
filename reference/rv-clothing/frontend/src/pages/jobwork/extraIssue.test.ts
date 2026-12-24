import { describe, expect, it } from "vitest";
import { extraIssueReason } from "./jobwork";

const card = (over: Partial<Parameters<typeof extraIssueReason>[0]> = {}) => ({
  wo_no: "WO-00012", issue_kind: "fabric", current_stage: "cutting", planned_metres: 30, planned_pcs: 20,
  reconciliation: { issued_metres: 0, issued_sets: 0 }, ...over,
});

describe("extraIssueReason — when more material is an exception (owner, 16 Nov 2026)", () => {
  it("is due while cutting and under the plan", () => {
    expect(extraIssueReason(card())).toBeNull();
    expect(extraIssueReason(card({ reconciliation: { issued_metres: 20, issued_sets: 0 } }))).toBeNull();
  });
  it("is extra once cutting is finished", () => {
    expect(extraIssueReason(card({ current_stage: "stitching", reconciliation: { issued_metres: 10, issued_sets: 0 } }))).toBe("Cutting is already finished on WO-00012.");
  });
  it("is extra once the planned fabric is all out", () => {
    expect(extraIssueReason(card({ reconciliation: { issued_metres: 30, issued_sets: 0 } }))).toBe("The planned 30 m has already been issued.");
  });
  it("cut-piece cards start at stitching, so only their plan counts", () => {
    expect(extraIssueReason(card({ issue_kind: "cut_pieces", current_stage: "stitching", reconciliation: { issued_metres: 0, issued_sets: 5 } }))).toBeNull();
    expect(extraIssueReason(card({ issue_kind: "cut_pieces", current_stage: "stitching", reconciliation: { issued_metres: 0, issued_sets: 20 } }))).toBe("All 20 planned sets have already been issued.");
  });
});
