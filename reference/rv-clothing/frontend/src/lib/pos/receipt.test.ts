import { describe, expect, it, vi } from "vitest";
import { buildBill } from "./bill";
import { blankDraft } from "./draft";
import { posStore, toSync, type PosCatalog } from "./store";
import fixture from "./golden/fixture.json";
import { billHtml, billMessage, fromCounter, fromServer, paperOf, printHtml, receiptLogo, setPaper, whatsappLink, type Paper, type ServerBillCopy } from "./receipt";

describe("the logo on a bill", () => {
  it("is the uploaded one when it is a base64 PNG, JPEG or WebP", () => {
    for (const mime of ["png", "jpeg", "webp"]) {
      const uri = `data:image/${mime};base64,iVBORw0KGgo+/A==`;
      expect(receiptLogo(uri)).toBe(`<div class="c"><img class="logo" src="${uri}" alt=""></div>`);
    }
  });

  it("is the RV mark without one, and instead of anything that could break out of the page or load from elsewhere", () => {
    const mark = `<div class="c"><img class="logo" src="${window.location.origin}/rv-mark.svg" alt=""></div>`;
    for (const logo of [null, undefined, "", 'data:image/png;base64,AAAA" onerror="alert(1)', "data:image/svg+xml;base64,PHN2Zz4=", "https://example.com/logo.png", "javascript:alert(1)"]) expect(receiptLogo(logo)).toBe(mark);
  });
});

describe("a bill on paper, from this counter", () => {
  const catalog = {
    ...fixture, business: { name: "Test shop", state_code: "33" },
    items: fixture.items.map((item) => ({ ...item, hsn_code: "6205", rack: "A-2", godown_available: 17 })),
  } as unknown as PosCatalog;
  const local = (gstin: string) => {
    posStore.setCatalog(1, catalog);
    const saved = posStore.catalog(1)!;
    expect(saved.items[0]).toMatchObject({ rack: "A-2", godown_available: 17, hsn_code: "6205" });
    const d = { ...blankDraft(), customerGstin: gstin, lines: [
      { variant_id: 101, label: "School shirt", qty: 1, rate: 455, tax_rate: 5, tax_included: true, uom: "pc", discount: 0 },
    ] };
    const bill = buildBill(d, { local_id: "local-123", bill_no: "POS-1" }, { catalog: saved, offline: true, cashier: "Cashier", shiftId: null });
    return { ...bill, billed_at: "2026-01-02 09:08:07" };
  };
  const print = (bill: ReturnType<typeof local>, paper: Paper) => billHtml(fromCounter(bill, null, "Shop"), paper);

  for (const width of ["58", "80", "A5", "A4"] as const) {
    it(`prints the HSN, local GST with the odd paisa in SGST, GSTIN and date on ${width}`, () => {
      const bill = local(" 33abcde1234f1z7 ");
      expect(toSync(bill).customer_gstin).toBe("33ABCDE1234F1Z7");
      const html = print(JSON.parse(JSON.stringify(bill)), width);
      for (const part of [width.startsWith("A") ? `size:${width}` : `size:${width}mm`, ...(width.startsWith("A") ? ["6205", "Bill amount"] : ["HSN 6205", "TOTAL"]), "Customer GSTIN 33ABCDE1234F1Z7", "02-01-2026 09:08:07", "CGST", "SGST", "₹ 10.83", "₹ 10.84", "₹ 455.00"]) expect(html).toContain(part);
      expect(html).not.toContain("IGST");
    });
    it(`prints interstate tax and the HSN of each part of a set on ${width}`, () => {
      const bill = local("27ABCDE1234F1Z0");
      const first = { ...bill.lines[0], bundle_ref: "one" };
      const html = print({ ...bill, net: 910, lines: [first, { ...first, hsn_code: "6103", label: "Pants" }] }, width);
      for (const part of ["HSN 6205", "HSN 6103", "IGST", "₹ 43.34"]) expect(html).toContain(part);
      expect(html).not.toMatch(/CGST|SGST/);
    });
  }
  it("uses the credit customer's state and escapes the HSN", () => {
    const bill = local("");
    bill.lines[0].hsn_code = "<script>";
    const html = print({ ...bill, party_state: "27" }, "58");
    expect(html).toContain("HSN &lt;script&gt;");
    expect(html).not.toContain("<script");
    expect(html).toContain("IGST");
    expect(html).not.toContain("Customer GSTIN");
  });
});

describe("printing", () => {
  it("goes through a hidden frame of the page: no window is opened", async () => {
    const open = vi.spyOn(window, "open");
    const done = printHtml("<!doctype html><title>B</title><p>Bill</p>");
    // The "Next bill" button appears while the page is made ready: Enter must still be its key afterwards.
    const next = document.body.appendChild(document.createElement("button"));
    next.focus();
    const page = (document.getElementById("rv-print") as HTMLIFrameElement).contentWindow!;
    const print = vi.spyOn(page, "print").mockImplementation(() => {});
    expect(await done).toBe(true);
    expect(next).toHaveFocus();
    next.remove();
    expect(print).toHaveBeenCalledTimes(1);
    expect(page.document.body.textContent).toBe("Bill");
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it("the paper is the printer's until another is chosen for this counter", () => {
    expect(paperOf({ id: 4, printer_type: "thermal_58" })).toBe("58");
    expect(paperOf({ id: 4, printer_type: "a_size" })).toBe("80");
    setPaper({ id: 4 }, "A5");
    expect(paperOf({ id: 4, printer_type: "thermal_58" })).toBe("A5");
    expect(paperOf({ id: 5, printer_type: "thermal_58" })).toBe("58");
  });

  it("the server's copy keeps the server's figures, its tax split and the void stamp", () => {
    const copy = { bill_no: "KS1-9", billed_at: "2026-12-24 10:00:00", location_name: "Karur", cashier_name: "Asha", customer_name: "Meena", school_name: null, offline: false, tax_split: { cgst: 10.83, sgst: 10.84, igst: 0 }, subtotal: 455, discount: 0, tax_amount: 21.67, net_amount: 455,
      cash_amount: 455, upi_amount: 0, upi_ref: null, card_amount: 0, card_ref: null, account_amount: 0, advance_amount: 0, tendered: 500, party_name: null, status: "void", void_reason: "Wrong size", business: { name: "RV", gstin: "33AABCR1234A1Z9" },
      lines: [{ item_name: "Shirt", size: "30", tier: "premium", uom: "pc", qty: 1, rate: 455, discount: 0, tax_rate: 5, line_total: 455, hsn_code: "6205" }] } satisfies ServerBillCopy;
    const html = billHtml(fromServer(copy, null), "A4");
    for (const part of ["VOID — Wrong size", "TAX INVOICE", "Shirt · 30 · Premium", "₹ 10.83", "₹ 10.84", "24-12-2026", "Cash received", "500.00", "Change", ">45.00<", "1 pcs"]) expect(html).toContain(part);
  });

  it("WhatsApp: a whole mobile gives a link with the bill, a short one none", () => {
    const text = billMessage({ bill_no: "KS1-9", net: 455, name: "Meena", lines: [{ label: "Shirt", qty: 1, amount: 455 }] }, "RV Clothing");
    expect(text).toBe("RV Clothing — bill KS1-9\n1 × Shirt: ₹455.00\nTotal ₹455.00\nThank you, Meena.");
    expect(whatsappLink("98420 12345", text)).toMatch(/^https:\/\/wa\.me\/919842012345\?text=RV%20Clothing/);
    expect(whatsappLink("12345", text)).toBeNull();
  });
});
