import { describe, expect, it } from "vitest";
import { creditLeft, denomPayload, denomTotal, paymentFor, planTenders, spendVouchers } from "./tenders";

describe("denominations", () => {
  it("adds notes and coins", () => {
    expect(denomTotal({ "500": 2, "100": "3", "10": 5, "1": 4 })).toBe(1354);
  });
  it("treats blanks and junk as zero", () => {
    expect(denomTotal({ "500": "", "200": "abc", "50": -2, "20": 1.9 })).toBe(20);
  });
  it("sends only what was counted, as whole numbers", () => {
    expect(denomPayload({ "500": "2", "200": "", "100": 0, "50": "1.7" })).toEqual({ "500": 2, "50": 1 });
  });
});

describe("spendVouchers", () => {
  it("takes each voucher up to its balance and the amount still due", () => {
    expect(spendVouchers([{ code: "CV-AAAA", balance: 300 }, { code: "CV-BBBB", balance: 900 }], 1000)).toEqual([{ code: "CV-AAAA", amount: 300 }, { code: "CV-BBBB", amount: 700 }]);
  });
  it("leaves a voucher alone once the bill is covered", () => {
    expect(spendVouchers([{ code: "CV-AAAA", balance: 1200 }, { code: "CV-BBBB", balance: 50 }], 500)).toEqual([{ code: "CV-AAAA", amount: 500 }]);
  });
  it("uses nothing on a bill of zero", () => {
    expect(spendVouchers([{ code: "CV-AAAA", balance: 100 }], 0)).toEqual([]);
  });
});

describe("planTenders", () => {
  it("puts everything not paid by voucher on the chosen tender", () => {
    expect(planTenders(1500, "cash", 600)).toMatchObject({ cash: 900, voucher: 600, short: 0 });
    expect(planTenders(1500, "card", 0)).toMatchObject({ card: 1500, cash: 0 });
    expect(planTenders(1500, "account", 500)).toMatchObject({ account: 1000, voucher: 500 });
  });
  it("never lets vouchers exceed the bill", () => {
    expect(planTenders(400, "upi", 1000)).toMatchObject({ voucher: 400, upi: 0 });
  });
  it("reports what mixed amounts leave uncovered", () => {
    expect(planTenders(2000, "mixed", 0, { cash: 500, upi: 300, card: 1000, account: 0 }).short).toBe(200);
    expect(planTenders(2000, "mixed", 0, { cash: 500, upi: 300, card: 1200, account: 0 }).short).toBe(0);
    expect(planTenders(2000, "mixed", 500, { cash: 1000, upi: 0, card: 0, account: 500 }).short).toBe(0);
    expect(planTenders(1000, "mixed", 0, { cash: 800, upi: 400, card: 0, account: 0 }).short).toBe(-200);
  });
});

describe("paymentFor", () => {
  it("keeps the old shapes for old tenders", () => {
    const p = planTenders(1000, "mixed", 0, { cash: 400, upi: 600, card: 0, account: 0 });
    expect(paymentFor("mixed", p, false)).toBe("split");
    expect(paymentFor("cash", planTenders(1000, "cash", 0), false)).toBe("cash");
    expect(paymentFor("upi", planTenders(1000, "upi", 0), false)).toBe("upi");
  });
  it("is mixed when card, account or a voucher joins in", () => {
    expect(paymentFor("mixed", planTenders(1000, "mixed", 0, { cash: 400, upi: 0, card: 600, account: 0 }), false)).toBe("mixed");
    expect(paymentFor("mixed", planTenders(1000, "mixed", 200, { cash: 400, upi: 400, card: 0, account: 0 }), true)).toBe("mixed");
  });
});

describe("creditLeft", () => {
  it("is the limit less what is owed", () => {
    expect(creditLeft(5000, 1250.5)).toBe(3749.5);
    expect(creditLeft(1000, 1200)).toBe(-200);
  });
});
