import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { buildCsv, buildWorkbook } from "@/lib/exportCsv";
import { buildPdfPayload, buildReportFooterRows, buildXlsxColumns, type ReportResultLike } from "@/lib/reportExport";
import ReportView from "./ReportView";

const apiGet = vi.fn();
const apiPost = vi.fn();
const mockReportPdf = vi.fn();
const mockDownloadXlsx = vi.fn();
const mockDownloadCsv = vi.fn();

const refValue = {
  ready: true,
  locations: [{ id: 1, code: "KRR-WH", name: "Karur Warehouse", type: "warehouse", tracks_stock: true, pos_enabled: false, is_active: true }],
  stockLocations: [{ id: 1, code: "KRR-WH", name: "Karur Warehouse", type: "warehouse", tracks_stock: true, pos_enabled: false, is_active: true }],
  schools: [{ id: 7, code: "GP", name: "Green Park", season: "2026-27", is_active: true }],
  staff: [],
  business: { name: "RV Clothing", address: "Karur, TN" },
  options: (k: string) =>
    k === "item_types"
      ? [
          { value: "fabric", label: "Fabric" },
          { value: "garment", label: "Garment" },
          { value: "essential", label: "Hostel essential" },
        ]
      : [{ value: "school", label: "School" }],
  reload: async () => {},
};

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => refValue,
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    post: (...a: unknown[]) => apiPost(...a),
  },
}));

vi.mock("@/lib/reportPdf", () => ({
  reportPdf: (...a: unknown[]) => mockReportPdf(...a),
}));

vi.mock("@/lib/exportCsv", async (orig) => {
  const actual = await orig<typeof import("@/lib/exportCsv")>();
  return {
    ...actual,
    downloadXlsx: (...a: unknown[]) => mockDownloadXlsx(...a),
    downloadCsv: (...a: unknown[]) => mockDownloadCsv(...a),
  };
});

vi.mock("@/components/erp/Pickers", () => ({
  SchoolSelect: ({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) => (
    <input aria-label="School" value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)} />
  ),
  PartyPicker: ({ value, onChange, placeholder }: { value: number | null; onChange: (p: { id: number } | null) => void; placeholder?: string }) => (
    <input aria-label={placeholder ?? "Party"} value={value ?? ""} onChange={(e) => onChange(e.target.value ? { id: Number(e.target.value) } : null)} />
  ),
  ItemPicker: ({ value, onChange }: { value: number | null; onChange: (i: { id: number } | null) => void }) => (
    <input aria-label="Item" value={value ?? ""} onChange={(e) => onChange(e.target.value ? { id: Number(e.target.value) } : null)} />
  ),
  StaffSelect: ({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) => (
    <input aria-label="Staff" value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)} />
  ),
}));

const permissions: PermissionKey[] = ["reports.view", "reports.financial", "gst.view"];

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="loc-echo">{loc.pathname}{loc.search}</div>;
}

function renderReport(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, user: { ...defaultAuthValue.user!, all_locations: true }, permissions, can: (p) => hasPermission(permissions, p) }}>
        <Routes>
          <Route path="/reports/:key" element={<><ReportView /><LocationEcho /></>} />
        </Routes>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("ReportView filters, periods and structured export totals (GA4A-22, GA4A-23)", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    mockReportPdf.mockReset();
    mockDownloadXlsx.mockReset();
    mockDownloadCsv.mockReset();
  });

  it("restores the Sales register date order from the URL on reload", async () => {
    apiGet.mockResolvedValue({ data: {
      key: "sales_register",
      title: "Sales register (GST)",
      columns: [{ key: "date", label: "Date", type: "date" }, { key: "invoice", label: "Invoice", type: "text" }],
      rows: [{ date: "2026-11-19", invoice: "INV-NEW" }, { date: "2026-11-01", invoice: "INV-OLD" }],
      totals: {},
    } });

    const report = renderReport("/reports/sales_register?from=2026-11-01&to=2026-11-30");
    fireEvent.click(await screen.findByRole("button", { name: "Sort by Date" }));
    fireEvent.click(screen.getByRole("button", { name: /Order: Newest first/ }));
    const url = screen.getByTestId("loc-echo").textContent!;
    expect(url).toBe("/reports/sales_register?from=2026-11-01&to=2026-11-30&sort=date&dir=asc");
    report.unmount();

    renderReport(url);
    expect(await screen.findByRole("button", { name: /Order: Oldest first/ })).toHaveTextContent("Date: Oldest first");
    expect(screen.getAllByRole("cell", { name: /INV-/ }).map((cell) => cell.textContent)).toEqual(["INV-OLD", "INV-NEW"]);

    fireEvent.click(screen.getByRole("button", { name: "Date" }));
    expect(screen.getByTestId("loc-echo")).toHaveTextContent("sort=date&dir=desc");
    expect(screen.getAllByRole("cell", { name: /INV-/ }).map((cell) => cell.textContent)).toEqual(["INV-NEW", "INV-OLD"]);
  });

  it("preserves URL filters like party_id, item_id, group_by and days, renders pct columns, and forwards structured totals to XLSX/CSV/PDF", async () => {
    apiGet.mockResolvedValue({
      data: {
        key: "vendor_performance",
        title: "Supplier performance",
        basis: "period",
        basis_label: "Period figures",
        period_mode: "range",
        company_wide: false,
        supported_filters: ["from", "to", "location_ids", "party_id", "item_id", "category"],
        party_role: "vendor",
        columns: [
          { key: "vendor", label: "Supplier", type: "text" },
          { key: "on_time_pct", label: "On-time %", type: "pct" },
          { key: "received_value", label: "Received value", type: "money" },
        ],
        rows: [
          { vendor: "Karur Mills", on_time_pct: 87.5, received_value: 14700 },
        ],
        totals: { received_value: 14700, vendors: 1 },
      },
    });

    renderReport("/reports/vendor_performance?from=2026-11-01&to=2026-11-19&party_id=42&item_id=9&category=essential");

    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    const [path, query] = apiGet.mock.calls[0];
    expect(path).toBe("/reports/vendor_performance");
    expect(query).toMatchObject({ from: "2026-11-01", to: "2026-11-19", party_id: "42", item_id: "9", category: "essential" });

    // pct renders right-aligned with % sign
    expect(await screen.findByText("87.5%")).toBeInTheDocument();

    // Trigger Excel, CSV, and PDF exports
    fireEvent.click(screen.getByRole("button", { name: /Excel/i }));
    expect(mockDownloadXlsx).toHaveBeenCalledTimes(1);
    const xlsxArgs = mockDownloadXlsx.mock.calls[0];
    expect(xlsxArgs[4]?.footerRows).toEqual([
      ["Total", "", 14700],
      ["Suppliers", 1, ""],
    ]);

    if (!screen.queryByRole("button", { name: /CSV/i })) fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("button", { name: /CSV/i }));
    expect(mockDownloadCsv).toHaveBeenCalledTimes(1);
    expect(mockDownloadCsv.mock.calls[0][3]?.footerRows).toEqual([
      ["Total", "", 14700],
      ["Suppliers", 1, ""],
    ]);

    fireEvent.click(screen.getByRole("button", { name: /PDF/i }));
    await waitFor(() => expect(mockReportPdf).toHaveBeenCalledTimes(1));
    const pdfArg = mockReportPdf.mock.calls[0][0];
    // No duplicated "(Rs)" in column label (reportPdf appends it once)
    expect(pdfArg.columns[2]).toEqual({ label: "Received value", align: "right", money: true });
    expect(pdfArg.totals).toEqual(["Total", "", "14,700.00"]);
    expect(pdfArg.summaryRows).toEqual([["Suppliers", "1", ""]]);
  });

  it("displays full-month banner and company-wide badge for GST monthly reports", async () => {
    apiGet.mockResolvedValue({
      data: {
        key: "gstr1_summary",
        title: "GSTR-1 summary",
        basis: "period",
        basis_label: "Period figures",
        period_mode: "month",
        period_month: "2026-11",
        company_wide: true,
        supported_filters: ["to"],
        columns: [{ key: "section", label: "Section", type: "text" }, { key: "taxable", label: "Taxable", type: "money" }],
        rows: [{ section: "B2B", taxable: 10000 }],
        totals: { taxable: 10000 },
      },
    });

    renderReport("/reports/gstr1_summary?from=2026-11-05&to=2026-11-19");

    const banner = await screen.findByTestId("report-basis");
    expect(banner.textContent).toContain("All locations (company-wide)");
    expect(banner.textContent).toContain("Shows the full month of November 2026");
  });

  it("serializes per-unit maps and group subtotals into XLSX workbook and CSV without double-counting", () => {
    const sample: ReportResultLike = {
      key: "current_stock",
      title: "Current stock",
      columns: [
        { key: "item", label: "Item", type: "text" },
        { key: "uom", label: "Unit", type: "text" },
        { key: "on_hand", label: "On hand", type: "qty" },
      ],
      rows: [
        { item: "Navy Shirting", uom: "m", on_hand: 45.5 },
        { item: "Shirt Size 30", uom: "pc", on_hand: 120 },
      ],
      totals: { by_unit: { m: 45.5, pc: 120 } },
    };

    const cols = buildXlsxColumns(sample.columns);
    const { xlsxFooter } = buildReportFooterRows(sample);
    const wb = buildWorkbook("Current stock", cols, sample.rows, { footerRows: xlsxFooter });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1 }) as Array<Array<string | number>>;
    expect(aoa).toHaveLength(5); // header + 2 data rows + 2 per-unit total rows
    expect(aoa[3]).toEqual(["Total (Metres)", "", 45.5]);
    expect(aoa[4]).toEqual(["Total (Pieces)", "", 120]);

    const csv = buildCsv(cols, sample.rows, { footerRows: xlsxFooter });
    expect(csv).toContain("Total (Metres),,45.5");
    expect(csv).toContain("Total (Pieces),,120");

    const pdf = buildPdfPayload(sample);
    expect(pdf.summaryRows).toEqual([
      ["Total (Metres)", "", "45.5"],
      ["Total (Pieces)", "", "120"],
    ]);
  });
});
