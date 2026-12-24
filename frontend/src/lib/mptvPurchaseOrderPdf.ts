import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { loadCompanyProfile } from "@/lib/companyProfile";
import { rupeesInWords } from "@/lib/mptvInvoicePdf";
import { drawLetterhead, drawTerms, ensureSpace } from "@/lib/pdfLetterhead";
import type { PurchaseRequestDetail } from "@/types/mptv/purchases";

const money = (value: number) => Number(value || 0).toLocaleString("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Build the office purchase order as a stable A4 document. */
export async function buildPurchaseOrderPdf(order: PurchaseRequestDetail): Promise<Blob> {
  const company = await loadCompanyProfile();
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 40;
  const isOrder = !!order.po_number;

  // ── Letterhead: logo and company on the left, title and identity on the right ──
  const head = await drawLetterhead(doc, company, {
    title: isOrder ? "PURCHASE ORDER" : "PURCHASE REQUEST",
    identity: [
      order.po_number || order.pr_number,
      ...(isOrder && order.origin !== "order" ? [`Request: ${order.pr_number}`] : []),
      `Date: ${order.confirmed_at?.slice(0, 10) || order.request_date}`,
      ...(order.needed_by ? [`Needed by: ${order.needed_by}`] : []),
    ],
    showGstin: true,
    margin,
  });
  const right = head.right;
  let y = head.bottom;

  doc.setDrawColor(205).line(margin, y, right, y);
  y += 15;
  doc.setFont("helvetica", "bold").setFontSize(9);
  doc.text("Supplier", margin, y);
  doc.setFont("helvetica", "normal");
  y += 13;
  doc.setFont("helvetica", "bold").setFontSize(10);
  doc.text(order.vendor_name || order.vendor || "—", margin, y);
  doc.setFont("helvetica", "normal").setFontSize(9);
  y += 12;
  for (const line of [
    order.vendor_code || "",
    [order.vendor_address, order.vendor_city, order.vendor_state, order.vendor_pincode].filter(Boolean).join(", "),
    order.vendor_gstin ? `GSTIN: ${order.vendor_gstin}` : "",
    order.bill_no ? `Supplier bill: ${order.bill_no}` : "",
  ]) {
    if (!line) continue;
    for (const wrapped of doc.splitTextToSize(line, pageWidth / 2)) {
      doc.text(wrapped, margin, y);
      y += 11;
    }
  }
  y += 8;

  autoTable(doc, {
    startY: y,
    head: [["#", "Description", "HSN / SKU", "Qty", "Unit", "Rate", "Taxable", "GST %", "Tax", "Total"]],
    body: order.items.map((item, index) => [
      String(index + 1),
      item.product_name || "Item",
      item.sku || "—",
      String(item.quantity),
      item.uom || item.unit || "nos",
      money(item.rate ?? (item.quantity ? item.amount / item.quantity : 0)),
      money(item.amount),
      item.gst_rate == null ? "—" : `${item.gst_rate}%`,
      money((item.cgst || 0) + (item.sgst || 0) + (item.igst || 0)),
      money(item.line_total ?? item.amount + item.cgst + item.sgst + item.igst),
    ]),
    theme: "grid",
    styles: { fontSize: 7.5, cellPadding: 3.5, lineColor: [210, 210, 210] },
    headStyles: { fillColor: [240, 244, 248], textColor: 25, fontStyle: "bold" },
    columnStyles: {
      0: { cellWidth: 20 }, 3: { halign: "right" }, 5: { halign: "right" },
      6: { halign: "right" }, 7: { halign: "right" }, 8: { halign: "right" }, 9: { halign: "right" },
    },
    margin: { left: margin, right: margin },
  });
  // @ts-expect-error jspdf-autotable attaches its final position to the document.
  y = (doc.lastAutoTable?.finalY ?? y) + 16;

  const totals: Array<[string, string]> = [
    ["Taxable value", money(order.taxable_total ?? 0)],
    ["GST", money(order.tax_total ?? 0)],
    ["Total", money(order.estimated_total)],
  ];
  doc.setFontSize(9);
  for (const [label, value] of totals) {
    const total = label === "Total";
    doc.setFont("helvetica", total ? "bold" : "normal");
    if (total) doc.setDrawColor(205).line(pageWidth / 2, y - 9, right, y - 9);
    doc.text(label, pageWidth / 2, y);
    doc.text(`Rs. ${value}`, right, y, { align: "right" });
    y += 14;
  }

  y += 4;
  doc.setFont("helvetica", "normal").setFontSize(8.5);
  for (const wrapped of doc.splitTextToSize(`Amount in words: ${rupeesInWords(order.estimated_total)}`, right - margin)) {
    doc.text(wrapped, margin, y);
    y += 11;
  }
  if (order.notes) {
    y += 7;
    doc.setFont("helvetica", "bold").text("Notes", margin, y);
    doc.setFont("helvetica", "normal");
    y += 11;
    for (const wrapped of doc.splitTextToSize(order.notes, right - margin)) {
      doc.text(wrapped, margin, y);
      y += 11;
    }
  }

  // This order's own terms, else the default from Settings.
  y = drawTerms(doc, order.terms ?? company.purchaseTerms, y, margin);

  y = ensureSpace(doc, y, 70, margin);
  doc.setFont("helvetica", "normal").setFontSize(9);
  doc.text("Supplier acceptance", margin, y + 54);
  doc.text(`For ${company.name}`, right, y + 18, { align: "right" });
  doc.text("Authorised signatory", right, y + 54, { align: "right" });
  return doc.output("blob");
}

export async function downloadPurchaseOrderPdf(order: PurchaseRequestDetail): Promise<void> {
  const blob = await buildPurchaseOrderPdf(order);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${order.po_number || order.internal_bill_number || order.pr_number}-purchase-order.pdf`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
