import { describe, expect, it } from "vitest";
import type { FollowUpEntry } from "@/types/mptv/recharges";
import {
  collectionState, collectionTotals, toCollectionRow, toCollectionRows,
} from "./rechargeCollections";

const TODAY = "2026-12-19";

function entry(over: Partial<FollowUpEntry> = {}): FollowUpEntry {
  return {
    id: 1, code: "C-1", customer_code: "CUS-0001", name: "Test Customer", phone: "9000000000",
    area: "Ranipet", hub_name: null, customer_type: "Internet",
    period_start: "2026-12-01", period_due: "2026-12-01",
    expected: 590, recharge_id: null, amount: null, status: null, paid_on: null, method: null,
    unpaid_months: 1, last_paid_period: null, arrears_from: "2026-12",
    covered_from: null, covered_months: null,
    ...over,
  };
}

describe("collectionState", () => {
  it("is paid when nothing is owed", () => {
    expect(collectionState(entry({ unpaid_months: 0, recharge_id: 5, status: "paid" }), TODAY)).toBe("paid");
  });
  it("is pending when a recharge is recorded but not settled", () => {
    expect(collectionState(entry({ recharge_id: 5, status: "pending" }), TODAY)).toBe("pending");
  });
  it("is overdue when nothing is recorded and the due date has passed", () => {
    expect(collectionState(entry({ period_due: "2026-12-01" }), TODAY)).toBe("overdue");
  });
  it("is due when the due date is still ahead", () => {
    expect(collectionState(entry({ period_due: "2026-12-25" }), TODAY)).toBe("due");
  });
  it("does not call a settled-but-behind row pending", () => {
    // paid this cycle, earlier months still owed: must not be offered "Mark paid"
    expect(collectionState(entry({ unpaid_months: 2, recharge_id: 5, status: "paid" }), TODAY)).toBe("overdue");
  });
});

describe("toCollectionRow", () => {
  it("multiplies the monthly amount by the months behind", () => {
    const row = toCollectionRow(entry({ expected: 590, unpaid_months: 4 }), TODAY);
    expect(row.monthly).toBe(590);
    expect(row.owed).toBe(2360);
  });
  it("treats an amount of 0 as not set, not as free", () => {
    const row = toCollectionRow(entry({ expected: 0, unpaid_months: 3 }), TODAY);
    expect(row.monthly).toBeNull();
    expect(row.owed).toBeNull();
  });
  it("falls back to a recorded bill when the customer has no standing amount", () => {
    const row = toCollectionRow(entry({ expected: null, amount: 450, recharge_id: 9, status: "pending", unpaid_months: 2 }), TODAY);
    expect(row.owed).toBe(900);
  });
  it("owes nothing once paid", () => {
    expect(toCollectionRow(entry({ unpaid_months: 0 }), TODAY).owed).toBe(0);
  });
});

describe("collectionTotals", () => {
  const rows = toCollectionRows([
    entry({ id: 1, expected: 590, unpaid_months: 1 }),                                   // overdue, 590
    entry({ id: 2, expected: 590, unpaid_months: 3 }),                                   // overdue, 1770, behind 3
    entry({ id: 3, expected: 0, unpaid_months: 5 }),                                     // no amount, behind 5
    entry({ id: 4, expected: 599, unpaid_months: 1, recharge_id: 8, status: "pending", amount: 599 }), // pending
    entry({ id: 5, expected: 590, unpaid_months: 0, recharge_id: 7, status: "paid", amount: 590 }),    // paid
    entry({ id: 6, expected: null, unpaid_months: 0, recharge_id: 6, status: "paid", amount: 300 }),   // paid, no amount
  ], TODAY);
  const t = collectionTotals(rows);

  it("counts who is where", () => {
    expect(t.customers).toBe(6);
    expect(t.paid).toBe(2);
    expect(t.notPaid).toBe(4);
    expect(t.pending).toBe(1);
    expect(t.overdue).toBe(3);
  });
  it("adds up what is owed and says how many could not be added", () => {
    expect(t.owed).toBe(590 + 1770 + 599);
    expect(t.owedUnknown).toBe(1);
  });
  it("totals this month's cycle for those not paid", () => {
    expect(t.dueThisMonth).toBe(590 + 590 + 599);
  });
  it("finds who needs a call", () => {
    expect(t.behindTwoPlus).toBe(2);
    expect(t.longestBehind).toBe(5);
  });
  it("counts customers with no monthly amount, paid or not", () => {
    expect(t.noAmount).toBe(2);
  });
  it("is all zero for an empty month", () => {
    expect(collectionTotals([])).toMatchObject({ customers: 0, notPaid: 0, owed: 0, longestBehind: 0 });
  });
});
