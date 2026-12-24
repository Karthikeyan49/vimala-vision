import { describe, expect, it } from "vitest";
import {
  defaultPoPaymentPurpose,
  poPaymentPurposeLabel,
  unbilledPoReceipts,
  type PoReceiptRow,
} from "./poTypes";

describe("PO payment category helpers", () => {
  it("defaults to advance when advance is still required and nothing is billed", () => {
    expect(
      defaultPoPaymentPurpose({
        payment: { advance_required: 5000, advance_paid: 0, billed: 0 },
        bills: [],
      }),
    ).toBe("advance");
  });

  it("defaults to part once billed or when advance requirement is satisfied or absent", () => {
    expect(
      defaultPoPaymentPurpose({
        payment: { advance_required: 5000, advance_paid: 5000, billed: 0 },
        bills: [],
      }),
    ).toBe("part");
    expect(
      defaultPoPaymentPurpose({
        payment: { advance_required: 5000, advance_paid: 2000, billed: 3000 },
        bills: [{ status: "unpaid" }],
      }),
    ).toBe("part");
    expect(
      defaultPoPaymentPurpose({
        payment: { advance_required: 0, advance_paid: 0, billed: 0 },
        bills: [],
      }),
    ).toBe("part");
  });

  it("formats purpose labels with sensible fallback", () => {
    expect(poPaymentPurposeLabel("freight", null)).toBe("Freight / transport");
    expect(poPaymentPurposeLabel("other", "Custom")).toBe("Custom");
    expect(poPaymentPurposeLabel(null, null)).toBe("Advance");
  });
});

describe("unbilledPoReceipts", () => {
  const rec = (over: Partial<PoReceiptRow>): PoReceiptRow => ({
    id: 1,
    grn_no: "GRN-1",
    receipt_date: "2026-09-10",
    status: "accepted",
    supplier_bill_no: null,
    accepted: 10,
    ...over,
  });

  it("excludes cancelled GRNs and GRNs linked to active supplier bills, and returns oldest first", () => {
    const receipts: PoReceiptRow[] = [
      rec({ id: 3, grn_no: "GRN-3", receipt_date: "2026-09-12" }),
      rec({ id: 2, grn_no: "GRN-2", receipt_date: "2026-09-08" }),
      rec({ id: 4, grn_no: "GRN-4", receipt_date: "2026-09-05", status: "cancelled" }),
      rec({ id: 5, grn_no: "GRN-5", receipt_date: "2026-09-06", bill_id: 99, bill_no: "SB-99" }),
      rec({ id: 6, grn_no: "GRN-6", receipt_date: "2026-09-07" }),
    ];
    const bills = [
      { id: 100, grn_id: 6, status: "unpaid" },
      { id: 101, grn_id: 3, status: "cancelled" },
    ];
    const result = unbilledPoReceipts(receipts, bills);
    expect(result.map((r) => r.grn_no)).toEqual(["GRN-2", "GRN-3"]);
  });
});
