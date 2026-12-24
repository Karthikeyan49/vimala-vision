import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { loadCompanyProfile, type CompanyProfile } from "@/lib/companyProfile";
import { drawLetterhead, drawTerms, ensureSpace } from "@/lib/pdfLetterhead";
import type { Sale, SaleItem } from "@/types/mptv/sales";

/**
 * The two documents that come off a sale.
 *
 *   "invoice"      what the operator was sold and what it came to. No tax
 *                  fields, no HSN, no GSTIN — a counter bill.
 *   "tax-invoice"  the legal document: both GSTINs, HSN per line, taxable
 *                  value, CGST + SGST or IGST, an HSN summary and the amount
 *                  in words.
 *
 * They share a layout on purpose. The desk hands both to the same people, and
 * two documents that look unrelated get filed as two different sales.
 *
 *   "order"        the sales order itself, before it is invoiced — what has
 *                  been agreed, for the operator or customer to check. Same
 *                  letterhead (logo) and terms, no tax fields, no invoice number.
 *
 * ## Inclusive or exclusive, and why it is asked rather than assumed
 *
 * MP TV types the figure the operator actually hands over, so a price is
 * normally GST-inclusive and the tax has to be backed OUT of it:
 *
 *     taxable = amount ÷ (1 + rate/100)
 *
 * Assuming the other way round inflates every invoice by the rate — an 18 %
 * error on a legal document. It is a per-print choice (remembered in the
 * browser) rather than a silent constant, and the document says which way it
 * was worked out.
 *
 * ## CGST + SGST or IGST
 *
 * Decided by comparing state codes — the first two digits of each GSTIN — never
 * typed. Same state is an intra-state supply and splits the rate in two halves;
 * different states is one IGST line at the full rate. An operator with no GSTIN
 * is an unregistered local buyer, which is intra-state.
 */

export type InvoiceKind = "invoice" | "tax-invoice" | "order";

export interface InvoiceOptions {
  kind: InvoiceKind;
  /** Are the prices on the sale already GST-inclusive? Ignored for a plain invoice. */
  pricesIncludeGst: boolean;
}

/** One line, after the tax has been worked out of (or on to) it. */
interface ComputedLine {
  description: string;
  detail: string;
  hsn: string;
  quantity: number;
  unit: string;
  /** Per unit, excluding tax. */
  rate: number;
  taxable: number;
  gstRate: number;
  tax: number;
  total: number;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

const money = (n: number) =>
  n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The state a GSTIN belongs to. Empty for a blank or malformed one. */
function stateOf(gstin: string): string {
  const code = (gstin ?? "").trim().slice(0, 2);
  return /^\d{2}$/.test(code) ? code : "";
}

function describe(item: SaleItem): { description: string; detail: string } {
  if (item.unit_id) {
    return {
      description: [item.item_type, item.model].filter(Boolean).join(" ") || item.machine_id || "Unit",
      detail: [
        item.machine_id,
        item.serial_no && `SN ${item.serial_no}`,
        item.mac_address && `MAC ${item.mac_address}`,
      ].filter(Boolean).join(" · "),
    };
  }
  return {
    description: item.product_name ?? "Item",
    detail: item.sku ?? "",
  };
}

/**
 * Rupees in words, Indian numbering.
 *
 * On the document because a tax invoice carries it, and because it is the line
 * that catches a transposed digit — ₹4,500 written as "Four Thousand Five
 * Hundred" disagrees visibly with a figure that says 45,000.
 */
export function rupeesInWords(amount: number): string {
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen",
    "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  const under100 = (n: number): string =>
    n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ""}`;

  const under1000 = (n: number): string =>
    n < 100
      ? under100(n)
      : `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${under100(n % 100)}` : ""}`;

  const whole = (n: number): string => {
    if (n === 0) return "Zero";
    const parts: string[] = [];
    // Indian grouping: crore, lakh, thousand, then the last three digits.
    const crore = Math.floor(n / 10_000_000);
    if (crore) { parts.push(`${whole(crore)} Crore`); n %= 10_000_000; }
    const lakh = Math.floor(n / 100_000);
    if (lakh) { parts.push(`${under1000(lakh)} Lakh`); n %= 100_000; }
    const thousand = Math.floor(n / 1000);
    if (thousand) { parts.push(`${under1000(thousand)} Thousand`); n %= 1000; }
    if (n) parts.push(under1000(n));
    return parts.join(" ");
  };

  const negative = amount < 0;
  const abs = Math.abs(round2(amount));
  const rupees = Math.floor(abs);
  const paise = Math.round((abs - rupees) * 100);

  let out = `${whole(rupees)} Rupee${rupees === 1 ? "" : "s"}`;
  if (paise) out += ` and ${under100(paise)} Paise`;
  return `${negative ? "Minus " : ""}${out} Only`;
}

/** Work the tax out of (or on to) every line. */
function compute(sale: Sale, options: InvoiceOptions, defaultRate: number): ComputedLine[] {
  const taxed = options.kind === "tax-invoice";
  const grossOrder = sale.items.reduce((sum, item) => sum + item.amount, 0);
  // Allocate an order-level discount by line value. This makes the GST totals
  // add back to the discounted bill at every rate without inventing a separate
  // taxable line that has no HSN.
  const discountFactor = grossOrder > 0
    ? Math.max(0, (grossOrder - (sale.discount_amount ?? 0)) / grossOrder)
    : 1;

  return sale.items.map((item) => {
    const { description, detail } = describe(item);
    const quantity = item.quantity || 1;
    const gross    = round2(item.amount * discountFactor);
    // NULL means nobody has set a rate on this item — the tenant default
    // answers for it. A zero that was actually entered is honoured as nil-rated.
    const gstRate  = taxed ? (item.gst_rate ?? defaultRate) : 0;

    const taxable = !taxed
      ? gross
      : options.pricesIncludeGst
        ? round2(gross / (1 + gstRate / 100))
        : gross;
    const tax = taxed ? round2(taxable * (gstRate / 100)) : 0;

    return {
      description,
      detail,
      hsn: item.hsn_code ?? "",
      quantity,
      unit: item.unit_id ? "no" : "",
      rate: round2(taxable / (quantity || 1)),
      taxable,
      gstRate,
      tax,
      total: round2(taxable + tax),
    };
  });
}

/**
 * Build the document and hand it back as a Blob.
 *
 * Separate from the download so a caller can preview it, attach it, or test it
 * without a file landing in Downloads.
 */
export async function buildSaleInvoicePdf(sale: Sale, options: InvoiceOptions): Promise<Blob> {
  const company: CompanyProfile = await loadCompanyProfile();
  const taxed  = options.kind === "tax-invoice";
  const lines  = compute(sale, options, company.gstRate);

  const sellerState = stateOf(company.gstin) || company.placeOfSupply;
  const buyerState  = stateOf((sale.party_gstin ?? sale.operator_gstin) ?? "");
  // No buyer GSTIN means an unregistered local buyer, which is intra-state.
  const interState  = taxed && buyerState !== "" && buyerState !== sellerState;

  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 40;

  // ── Letterhead: logo and company on the left, title and identity on the right ──
  const isOrder = options.kind === "order";
  const identity = isOrder
    ? [sale.sale_code, `Date: ${sale.sold_on}`, `Status: ${String(sale.status).replace(/_/g, " ")}`]
    : [
        sale.invoice_no || sale.bill_number || sale.sale_code,
        `Order: ${sale.sale_code}`,
        ...(sale.bill_number ? [`Bill: ${sale.bill_number}`] : []),
        `Date: ${sale.sold_on}`,
        ...(taxed ? [`Place of supply: ${buyerState || sellerState}`] : []),
      ];
  const head0 = await drawLetterhead(doc, company, {
    title: taxed ? "TAX INVOICE" : isOrder ? "SALES ORDER" : "INVOICE",
    identity,
    showGstin: taxed,
    margin,
    voidMark: sale.status === "void",
  });
  const right = head0.right;
  let y = head0.bottom;

  // ── Buyer ──────────────────────────────────────────────────────────────
  doc.setDrawColor(200).line(margin, y, right, y);
  y += 14;
  doc.setFont("helvetica", "bold").setFontSize(9);
  doc.text(isOrder ? "Order for" : "Billed to", margin, y);
  doc.setFont("helvetica", "normal");
  y += 12;
  doc.setFontSize(10).setFont("helvetica", "bold");
  doc.text((sale.party_name ?? sale.operator_name) ?? "—", margin, y);
  doc.setFont("helvetica", "normal").setFontSize(9);
  y += 12;
  for (const line of [
    (sale.party_tccl ?? sale.party_code ?? sale.operator_code) ?? "",
    (sale.party_address ?? sale.operator_address) ?? "",
    (sale.party_phone ?? sale.operator_phone) ?? "",
    taxed ? ((sale.party_gstin ?? sale.operator_gstin) ? `GSTIN: ${sale.party_gstin ?? sale.operator_gstin}` : "GSTIN: Unregistered") : "",
  ]) {
    if (!line) continue;
    for (const wrapped of doc.splitTextToSize(line, pageWidth / 2)) {
      doc.text(wrapped, margin, y);
      y += 11;
    }
  }
  y += 8;

  // ── Lines ──────────────────────────────────────────────────────────────
  const head = taxed
    ? [["#", "Description", "HSN", "Qty", "Rate", "Taxable", "GST %", "Tax", "Amount"]]
    : [["#", "Description", "Qty", "Rate", "Amount"]];

  const body = lines.map((l, i) => taxed
    ? [
        String(i + 1),
        l.detail ? `${l.description}\n${l.detail}` : l.description,
        l.hsn || "—",
        String(l.quantity),
        money(l.rate),
        money(l.taxable),
        `${l.gstRate}%`,
        money(l.tax),
        money(l.total),
      ]
    : [
        String(i + 1),
        l.detail ? `${l.description}\n${l.detail}` : l.description,
        String(l.quantity),
        money(l.rate),
        money(l.total),
      ]);

  autoTable(doc, {
    startY: y,
    head,
    body,
    theme: "grid",
    styles: { fontSize: 8, cellPadding: 4, lineColor: [210, 210, 210] },
    headStyles: { fillColor: [240, 240, 240], textColor: 30, fontStyle: "bold" },
    columnStyles: taxed
      ? { 0: { cellWidth: 20 }, 3: { halign: "right" }, 4: { halign: "right" },
          5: { halign: "right" }, 6: { halign: "right" }, 7: { halign: "right" }, 8: { halign: "right" } }
      : { 0: { cellWidth: 20 }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" } },
    margin: { left: margin, right: margin },
  });

  // @ts-expect-error — autotable stashes its finish position on the doc.
  y = (doc.lastAutoTable?.finalY ?? y) + 16;

  // ── Totals ─────────────────────────────────────────────────────────────
  const taxableTotal = round2(lines.reduce((s, l) => s + l.taxable, 0));
  const taxTotal     = round2(lines.reduce((s, l) => s + l.tax, 0));
  const grandTotal   = round2(taxableTotal + taxTotal);

  const rows: Array<[string, string]> = [];
  if ((sale.discount_amount ?? 0) > 0) {
    rows.push(["Gross value", money(sale.gross_amount ?? taxableTotal + sale.discount_amount)]);
    rows.push(["Discount", `- ${money(sale.discount_amount)}`]);
  }
  if (taxed) {
    rows.push(["Taxable value", money(taxableTotal)]);
    if (interState) {
      rows.push([`IGST`, money(taxTotal)]);
    } else {
      // Split, not halved twice: rounding each half independently can leave the
      // pair a paisa off the total, so the second half is the remainder.
      const cgst = round2(taxTotal / 2);
      rows.push(["CGST", money(cgst)]);
      rows.push(["SGST", money(round2(taxTotal - cgst))]);
    }
  } else {
    rows.push(["Subtotal", money(taxableTotal)]);
  }
  rows.push(["Total", money(grandTotal)]);
  if (sale.paid_amount > 0) rows.push(["Paid", money(sale.paid_amount)]);
  if (sale.amount_due > 0)  rows.push(["Balance due", money(sale.amount_due)]);

  const boxLeft = pageWidth / 2;
  doc.setFontSize(9);
  for (const [label, value] of rows) {
    const isTotal = label === "Total";
    doc.setFont("helvetica", isTotal ? "bold" : "normal");
    if (isTotal) {
      doc.setDrawColor(200).line(boxLeft, y - 9, right, y - 9);
    }
    doc.text(label, boxLeft, y);
    doc.text(`Rs. ${value}`, right, y, { align: "right" });
    y += 14;
  }

  y += 4;
  doc.setFont("helvetica", "normal").setFontSize(8.5);
  for (const wrapped of doc.splitTextToSize(`Amount in words: ${rupeesInWords(grandTotal)}`, right - margin)) {
    doc.text(wrapped, margin, y);
    y += 11;
  }

  if (taxed) {
    y += 4;
    doc.setTextColor(110);
    doc.text(
      options.pricesIncludeGst
        ? "Prices as recorded include GST; the taxable value above is net of it."
        : "Prices as recorded exclude GST; the tax above has been added to them.",
      margin, y,
    );
    doc.setTextColor(0);
    y += 12;
  }

  // ── Payments ───────────────────────────────────────────────────────────
  if (sale.payments.length > 0) {
    y += 6;
    doc.setFont("helvetica", "bold").setFontSize(9);
    doc.text("Payments received", margin, y);
    doc.setFont("helvetica", "normal");
    y += 6;
    autoTable(doc, {
      startY: y,
      head: [["Date", "Method", "Reference", "Amount"]],
      body: sale.payments.map((p) => [p.paid_on, p.method, p.reference || "—", money(p.amount)]),
      theme: "plain",
      styles: { fontSize: 8, cellPadding: 3 },
      headStyles: { fontStyle: "bold", textColor: 90 },
      columnStyles: { 3: { halign: "right" } },
      margin: { left: margin, right: margin },
      tableWidth: pageWidth / 2,
    });
    // @ts-expect-error — see above.
    y = (doc.lastAutoTable?.finalY ?? y) + 14;
  }

  // ── Terms: this order's own text, else the default from Settings ──
  y = drawTerms(doc, sale.terms ?? company.salesTerms, y, margin);

  // ── Foot ───────────────────────────────────────────────────────────────
  y = ensureSpace(doc, y, 90, margin);
  if (company.bankName || company.bankAccount) {
    doc.setFontSize(8).setTextColor(110);
    doc.text(
      [company.bankName, company.bankAccount && `A/c ${company.bankAccount}`,
       company.bankIfsc && `IFSC ${company.bankIfsc}`, company.bankBranch]
        .filter(Boolean).join(" · "),
      margin, y,
    );
    doc.setTextColor(0);
    y += 16;
  }

  doc.setFontSize(9).setFont("helvetica", "normal");
  doc.text(`For ${company.name}`, right, y + 20, { align: "right" });
  doc.text("Authorised signatory", right, y + 56, { align: "right" });

  return doc.output("blob");
}

/** Build it and put it in the browser's downloads. */
export async function downloadSaleInvoicePdf(sale: Sale, options: InvoiceOptions): Promise<void> {
  const blob = await buildSaleInvoicePdf(sale, options);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = options.kind === "order"
    ? `${sale.sale_code}-sales-order.pdf`
    : `${sale.invoice_no || sale.bill_number || sale.sale_code}-${options.kind === "tax-invoice" ? "tax-invoice" : "invoice"}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked on the next tick, not immediately: Firefox cancels a download whose
  // object URL is released in the same task as the click.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
