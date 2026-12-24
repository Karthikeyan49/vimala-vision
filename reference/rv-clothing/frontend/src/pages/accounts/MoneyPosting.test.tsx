import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { RecordRoute } from "@/components/erp/recordSurface";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { AdvancesScreen } from "@/pages/pos/Advances";
import { ShiftDrawer } from "@/pages/sales/Shifts";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";
import FinanceSummary from "./FinanceSummary";
import InvoicePrint from "./InvoicePrint";
import { DocumentDrawer } from "./Invoices";
import Payments, { PaymentDrawer } from "./Payments";
import CashBank from "./CashBank";

const { get, post, listFiles, workbook } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), listFiles: vi.fn(), workbook: vi.fn() }));

vi.mock("@/lib/exportCsv", async (original) => {
  const exports = await original<typeof import("@/lib/exportCsv")>();
  return {
    ...exports,
    downloadXlsx: (...[, ...args]: Parameters<typeof exports.downloadXlsx>) => workbook(exports.buildWorkbook(...args)),
  };
});

vi.mock("@/lib/api/admin", () => ({
  api: { get, post },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) => get(path, { ...fixed, ...params }),
}));

vi.mock("@/lib/api/files", () => ({ filesApi: { list: listFiles } }));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ data: { locations: scopeLocations, schools: scopeSchools }, locations: scopeLocations, stockLocations: scopeLocations,
    posLocations: scopeLocations, schools: scopeSchools, options: () => [], label: (_: string, value: string) => value }),
}));

function mount(children: ReactNode, path = "/", route = "*", user = scopeUser) {
  return render(<MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <AuthContext.Provider value={{ ...defaultAuthValue, user, role: user.role, can: () => true }}>
      <ScopeProvider><Routes><Route path={route} element={children} /></Routes></ScopeProvider>
    </AuthContext.Provider>
  </MemoryRouter>);
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("Money posting screens", () => {
  it("shows ledger inflows, outflows and transfers in Finance Summary", async () => {
    get.mockResolvedValue({ data: {
      from: "2026-11-01", to: "2026-11-21", month: "2026-11", cash_flow: { money_in: 220, money_out: 120, net: 100, internal_transfers: 70 },
      open: { upi_unverified: 0 }, receivables: { total: 0, overdue: 0, top: [] }, payables: { total: 0, overdue: 0, top: [], msme_over_45: { bills: 0 } },
      accounts: { list: [], cash: 0, bank: 0, upi: 0, total: 0 },
      this_month: { sales: 0, invoiced: 0, counter: 0, collections: 0, credit_notes: 0, purchases: 0, expenses: 0, gst: { output: 0, input: 0, net: 0 } },
      unallocated: { receipts: 0, payments: 0, student_advances: 0, credit_notes: 0 }, trend: [],
    } });
    mount(<FinanceSummary />);
    expect(await screen.findByText(/Money in ₹220.*Money out ₹120.*Net ₹100/)).toBeInTheDocument();
    expect(screen.getByText(/Internal transfers of ₹70/)).toBeInTheDocument();
  });

  it("queries and exports the filtered Payments register", async () => {
    const payment = { payment_date: "2026-11-01", party_name: "School", method: "cash", status: "posted" };
    get.mockImplementation(async (path, params) => {
      if (path !== "/payments") return { data: [] };
      const page = Number(params.page);
      const data = page === 1
        ? [{ ...payment, id: 1, payment_no: "RCT-1", direction: "in", amount: 2490, reference: "Receipt 1" }]
        : [{ ...payment, id: 2, payment_no: "PAY-2", direction: "out", amount: 250 }];
      return { data, pagination: { page, per_page: Number(params.per_page), total: 2, total_pages: 2 }, summary: {} };
    });
    mount(<Payments />, "/accounts/payments?tab=payments&status=posted&from=2026-11-01&location_id=1");
    await screen.findByText("RCT-1");
    fireEvent.keyDown(screen.getByRole("button", { name: "More payments register actions" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Export as Excel" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Select all" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Excel" }));
    await waitFor(() => expect(workbook).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenCalledWith("/payments", expect.objectContaining({ page: "2", per_page: "200", status: "posted", from: "2026-11-01", location_id: "1" }));

    const book = workbook.mock.calls[0][0] as XLSX.WorkBook;
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(book.Sheets[book.SheetNames[0]], { header: 1 });
    expect(rows.map((row) => row[0])).toEqual(["Payment", "RCT-1", "PAY-2", "Total incoming", "Total outgoing"]);
    expect(rows[1][rows[0].indexOf("Reference")]).toBe("Receipt 1");
    expect(rows.slice(3).map((row) => row[rows[0].indexOf("Amount")])).toEqual([2490, 250]);
  });

  it("links an order payment to its original receipt on the order", async () => {
    get.mockResolvedValue({ data: {
      id: 11, payment_no: "RCT-00009", direction: "in", status: "posted", party_id: 3, amount: 110,
      allocations: [], refunds: [], tds: [],
      order_receipt: { id: 7, receipt_no: "ORP-00007", so_id: 16, so_no: "SO-00016", reference: "UPI-11" },
    } });
    mount(<RecordRoute backTo="/accounts/payments" backLabel="Payments" code="AC-02"><PaymentDrawer paymentId={11} onClose={() => {}} /></RecordRoute>);
    expect(await screen.findByRole("link", { name: "ORP-00007" })).toHaveAttribute("href", "/sales/orders/16#order-receipt-7");
    expect(screen.getByText(/SO-00016.*UPI-11/)).toBeInTheDocument();
  });

  it("preserves statement fields after recording a fee and includes it in the save", async () => {
    let feeRecorded = false;
    const account = { id: 1, code: "BANK", name: "Bank", type: "bank", is_active: true, balance: 20125 };
    get.mockImplementation(async (path) => {
      if (path === "/money-accounts") return { data: [account] };
      if (path === "/bank-reconciliation") return { data: {
        account, to: "2026-12-31", book_balance: feeRecorded ? 20115 : 20125,
        lines: feeRecorded ? [{ doc_type: "expense", doc_id: 10, doc_no: "EXP-00010", date: "2026-12-05",
          bank_date: "2026-12-05", direction: "out", amount: 10, cleared: true }] : [],
      } };
      return { data: [], pagination: { total: 0, total_pages: 1 } };
    });
    post.mockImplementation(async (path) => {
      if (path === "/bank-reconciliation/fee") feeRecorded = true;
      return { data: {} };
    });
    mount(<CashBank />, "/accounts/cash-bank?tab=reconciliation");
    fireEvent.change(await screen.findByLabelText("Closing balance on the statement"), { target: { value: "20115" } });
    fireEvent.change(screen.getByLabelText("Statement date"), { target: { value: "2026-12-05" } });
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "December bank statement" } });
    fireEvent.click(screen.getByRole("button", { name: "Record bank fee" }));
    const fee = within(await screen.findByRole("dialog", { name: /Record bank fee/ }));
    fireEvent.change(fee.getByRole("textbox", { name: /Amount/ }), { target: { value: "10" } });
    fireEvent.click(fee.getByRole("button", { name: "Record bank fee" }));
    expect(await screen.findByText("EXP-00010")).toBeInTheDocument();
    expect(screen.getByLabelText("Closing balance on the statement")).toHaveValue("20115");
    expect(screen.getByLabelText("Statement date")).toHaveValue("05-12-2026");
    expect(screen.getByLabelText("Notes")).toHaveValue("December bank statement");
    fireEvent.click(screen.getByRole("button", { name: "Save bank dates" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/bank-reconciliation", expect.objectContaining({
      statement_balance: 20115, statement_date: "2026-12-05", notes: "December bank statement",
      lines: [{ doc_type: "expense", doc_id: 10, bank_date: "2026-12-05" }],
    })));
  });

  it("shows supplier evidence, receipt match and payment actions", async () => {
    get.mockResolvedValue({ data: { id: 14, po_id: 7, po_no: "PO-7", grn_id: 8, grn_no: "GRN-8", bill_no: "B-14", bill_type: "goods",
      supplier_id: 6, supplier_name: "Vendor", bill_date: "2026-11-21", total: 110, taxable: 100, tax_amount: 10, paid: 0, due: 110, status: "unpaid",
      receipts: [], payments: [], settlements: [], receipt_matches: [{ grn_id: 8, grn_line_id: 42, grn_no: "GRN-8", variant_sku: "RV-M", qty: 2, taxable: 100, tax_amount: 10 }] } });
    listFiles.mockResolvedValue([{ id: 1, original_name: "delivery.pdf" }]);
    mount(<RecordRoute backTo="/accounts/invoices" backLabel="Bills" code="AC-01"><DocumentDrawer id={14} isBill onClose={() => {}} /></RecordRoute>);
    expect(await screen.findByText("delivery.pdf")).toBeInTheDocument();
    expect(screen.getByText("RV-M")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Pay supplier" })).toHaveAttribute("href", "/accounts/payments/new?direction=out");
    expect(screen.getByRole("link", { name: "Open source" })).toHaveAttribute("href", "/purchase/receipts/8");
  });

  it("uses the person who closed the shift for approval eligibility (non-owner blocked, owner allowed)", async () => {
    get.mockResolvedValue({ data: { id: 1, shift_no: "SH-1", status: "closed", user_id: scopeUser.user_id + 1, closed_by: scopeUser.user_id,
      device_name: "Counter", location_name: "Shop", cashier_name: "Cashier", figures: null, snapshot: null } });
    mount(<RecordRoute backTo="/sales/shifts" backLabel="Shifts" code="SL-07"><ShiftDrawer id={1} onClose={() => {}} /></RecordRoute>, "/", "*", { ...scopeUser, role: "accounts" });
    expect(await screen.findByRole("heading", { name: "Shift SH-1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve difference" })).toBeNull();

    cleanup();
    mount(<RecordRoute backTo="/sales/shifts" backLabel="Shifts" code="SL-07"><ShiftDrawer id={1} onClose={() => {}} /></RecordRoute>);
    expect(await screen.findByRole("heading", { name: "Shift SH-1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve difference" })).toBeEnabled();
  });

  it("names the actual closer in the shift difference approval", async () => {
    get.mockResolvedValue({ data: { id: 7, shift_no: "SH-00007", status: "closed", user_id: scopeUser.user_id + 1,
      closed_by: scopeUser.user_id + 2, closed_by_name: "QA Owner", cashier_name: "Karur Shop Cashier",
      device_name: "Counter", location_name: "Shop", counted_cash: 7911, expected_cash: 7961, variance: -50,
      variance_reason: "Short at close", figures: null, snapshot: null } });
    mount(<RecordRoute backTo="/sales/shifts" backLabel="Shifts" code="SL-07"><ShiftDrawer id={7} onClose={() => {}} /></RecordRoute>);
    fireEvent.click(await screen.findByRole("button", { name: "Approve difference" }));
    const dialog = within(await screen.findByRole("dialog", { name: /Approve the difference/ }));
    expect(dialog.getByText(/QA Owner closed SH-00007/)).toBeInTheDocument();
  });

  it("shows refund student, school, order and tender reference in Advances", async () => {
    get.mockResolvedValue({ data: [{ id: 1, ref_id: 3, request_no: "APR-1", status: "pending_approval", requested_by_name: "Cashier", amount: 50, reason: "Duplicate",
      can_decide: true, payload: { student_name: "Asha", student_code: "STU-3", school_name: "Green Park", so_no: "SO-4", method: "upi", reference: "UPI-50" } }],
      pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 } });
    mount(<AdvancesScreen />);
    expect(await screen.findByText(/Green Park.*SO-4/)).toBeInTheDocument();
    expect(screen.getByText(/upi.*UPI-50/)).toBeInTheDocument();
    expect(screen.getByText(/Asha/)).toBeInTheDocument();
  });

  it("prints the original invoice and frozen discount and GST on a return credit", async () => {
    get.mockResolvedValue({ data: {
      invoice: { id: 5, invoice_no: "CN-5", doc_type: "credit_note", invoice_date: "2026-11-21", dispatch_no: "DSP-2", so_no: "SO-4",
        original: { id: 2, invoice_no: "INV-2", invoice_date: "2026-11-20" }, place_of_supply: "29", place_of_supply_label: "Karnataka", intra_state: false },
      business: { name: "RV Clothing", bank: {}, copies: 1 }, buyer: { name: "School" }, lines: [], hsn_summary: [], transport: null,
      totals: { gross: 110, discount: 2, order_discount: 3, taxable: 100, tax: 5, igst: 5, adjustment: 0, grand_total: 105, round_off: 0, paid: 0, balance: 105 },
    } });
    mount(<InvoicePrint />, "/print/invoices/5", "/print/invoices/:id");
    expect(await screen.findByText("INV-2")).toBeInTheDocument();
    expect(screen.getByText(/Karnataka \(29\)/)).toBeInTheDocument();
    expect(screen.getByText("Discount")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "IGST" })).toBeInTheDocument();
    expect(screen.getByText("IGST", { selector: "span" }).parentElement).toHaveTextContent("5.00");
    expect(screen.queryByText("Adjustment")).toBeNull();
  });
});
