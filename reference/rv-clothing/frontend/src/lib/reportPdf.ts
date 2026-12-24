/**
 * A report as a PDF (Zoho-style export): the shop's name, the report's title and
 * period, the table with its totals row, and page numbers. Optionally locked with
 * a password (jsPDF's standard PDF encryption) or opened straight into Print.
 *
 * The built-in PDF fonts have no ₹ glyph, so money is written as plain Indian
 * figures and the column heading says "(Rs)".
 */
export interface PdfColumn { label: string; align: "left" | "right"; money?: boolean }

export interface ReportPdfInput {
  shopName: string;
  shopLine?: string | null;
  title: string;
  period: string;
  columns: PdfColumn[];
  rows: string[][];
  totals?: string[] | null;
  /** Additional structured subtotal/unit-breakdown rows rendered below the main totals row (GA4A-23). */
  summaryRows?: string[][] | null;
  filename: string;
  password?: string;
  /** Show it in this tab (opened beforehand, so no popup blocker) with the print dialog, instead of downloading. */
  printTo?: Window | null;
}

export async function reportPdf(input: ReportPdfInput): Promise<void> {
  // Loaded on demand: most people never export a PDF.
  const [{ jsPDF }, at] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  // A CommonJS package: depending on the bundler the function is the named export or sits under `default`.
  type AutoTable = typeof at.default;
  const loose = at as unknown as { autoTable?: AutoTable; default: AutoTable | { autoTable?: AutoTable; default?: AutoTable } };
  const autoTable = (loose.autoTable ?? (typeof loose.default === "function" ? loose.default : loose.default.autoTable ?? loose.default.default)) as AutoTable;
  const wide = input.columns.length > 6;
  const doc = new jsPDF({
    orientation: wide ? "landscape" : "portrait",
    unit: "pt",
    format: "a4",
    ...(input.password ? { encryption: { userPassword: input.password, ownerPassword: input.password, userPermissions: ["print", "copy"] } } : {}),
  });
  const pageWidth = doc.internal.pageSize.getWidth();
  const centre = pageWidth / 2;

  let y = 40;
  doc.setFont("helvetica", "bold").setFontSize(15).text(input.shopName, centre, y, { align: "center" });
  if (input.shopLine) { y += 14; doc.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(90).text(input.shopLine, centre, y, { align: "center", maxWidth: pageWidth - 80 }); }
  y += 22;
  doc.setTextColor(20).setFont("helvetica", "bold").setFontSize(12.5).text(input.title, centre, y, { align: "center" });
  y += 14;
  doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(90).text(input.period, centre, y, { align: "center" });

  const footRows: string[][] = [];
  if (input.totals) footRows.push(input.totals);
  if (input.summaryRows?.length) footRows.push(...input.summaryRows);

  autoTable(doc, {
    startY: y + 14,
    head: [input.columns.map((c) => (c.money && !c.label.includes("(Rs)") ? `${c.label} (Rs)` : c.label))],
    body: input.rows,
    foot: footRows.length ? footRows : undefined,
    showFoot: "lastPage",
    theme: "plain",
    margin: { left: 32, right: 32, bottom: 40 },
    styles: { font: "helvetica", fontSize: wide ? 7.5 : 8.5, cellPadding: { top: 4, bottom: 4, left: 4, right: 4 }, textColor: 30, overflow: "linebreak" },
    headStyles: { fontStyle: "bold", textColor: 70, fillColor: [243, 244, 246], lineWidth: { bottom: 0.6 }, lineColor: 200 },
    footStyles: { fontStyle: "bold", textColor: 20, fillColor: [243, 244, 246], lineWidth: { top: 0.6 }, lineColor: 200 },
    bodyStyles: { lineWidth: { bottom: 0.3 }, lineColor: 225 },
    columnStyles: Object.fromEntries(input.columns.map((c, i) => [i, { halign: c.align }])),
    didParseCell: (data) => {
      if (data.section === "head" || data.section === "foot") data.cell.styles.halign = input.columns[data.column.index]?.align ?? "left";
    },
    didDrawPage: () => {
      const h = doc.internal.pageSize.getHeight();
      const page = doc.getCurrentPageInfo().pageNumber;
      doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(130);
      doc.text(`${input.title} · ${input.period}`, 32, h - 20);
      doc.text(`Page ${page}`, pageWidth - 32, h - 20, { align: "right" });
    },
  });

  if (input.printTo) {
    doc.autoPrint();
    input.printTo.location.href = String(doc.output("bloburl"));
    return;
  }
  doc.save(input.filename.endsWith(".pdf") ? input.filename : `${input.filename}.pdf`);
}
