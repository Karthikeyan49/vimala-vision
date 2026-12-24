import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecordRoute } from "@/components/erp/recordSurface";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";
import CashBank from "./CashBank";
import { RecurringExpenseForm, newRecurringExpense } from "./Expenses";
import { DocumentDrawer } from "./Invoices";
import Statements, { PartyStatementDrawer, parseCsvRows } from "./Statements";

const { get, post, put, listFiles } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  listFiles: vi.fn(),
}));

vi.mock("@/lib/api/admin", () => ({
  api: { get, post, put },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) => get(path, { ...fixed, ...params }),
}));

vi.mock("@/lib/api/files", () => ({
  filesApi: { list: listFiles },
  preparePhoto: vi.fn(),
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools, staff: [{ id: 7, code: "ST-7", name: "Ramesh" }] },
    locations: scopeLocations,
    stockLocations: scopeLocations,
    posLocations: scopeLocations,
    schools: scopeSchools,
    staff: [{ id: 7, code: "ST-7", name: "Ramesh" }],
    options: () => [],
    label: (_: string, value: string) => value,
  }),
}));

function mount(children: ReactNode, path = "/", route = "*") {
  return render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, user: scopeUser, can: () => true }}>
        <ScopeProvider>
          <Routes>
            <Route path={route} element={children} />
          </Routes>
        </ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("P03 — Party ledgers, notes, expenses and bank reconciliation", () => {
  it("passes role and nonzero filter keys on Statements and displays positive payable magnitude", async () => {
    get.mockResolvedValue({
      data: [
        {
          id: 11,
          code: "SUP-11",
          name: "Karur Mills",
          mobile: "9842011111",
          city: "Karur",
          is_customer: false,
          is_supplier: true,
          is_school: false,
          is_institution: false,
          is_job_worker: false,
          opening_balance: -500,
          opening_as_of: "2026-04-01",
          balance: -1300,
        },
      ],
      pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
      summary: { receivable: 800, payable: -1300, payable_abs: 1300, fy_start: "2026-04-01", balance_basis: "net_party_ledger" },
    });

    mount(<Statements />, "/accounts/statements?role=supplier&only_open=1");

    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(
        "/statements/parties",
        expect.objectContaining({ role: "supplier", only_open: "1" }),
      ),
    );
    expect(await screen.findByText("Karur Mills")).toBeInTheDocument();
    expect(screen.getAllByText("₹1,300.00 Cr").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Net party ledger/)).toBeInTheDocument();
  });

  it("parses quoted CSV party names and comma-grouped opening balance amounts", () => {
    const rows = parseCsvRows(
      'party,amount,dr_cr,as_of\n"Green Park School, Karur","12,500.50",Dr,2026-03-31\n"Lakshmi ""A"" Mills",8000,Cr,31-03-2026',
    );
    expect(rows).toEqual([
      { party: "Green Park School, Karur", amount: "12,500.50", dr_cr: "Dr", as_of: "2026-03-31" },
      { party: 'Lakshmi "A" Mills', amount: "8000", dr_cr: "Cr", as_of: "31-03-2026" },
    ]);
  });

  it("renders vendor DN refund links, unallocated vendor debit notes and gross-to-net ties on PartyStatementDrawer", async () => {
    get.mockResolvedValue({
      data: {
        party: {
          id: 11,
          code: "SUP-11",
          name: "Karur Mills",
          is_supplier: true,
          is_customer: false,
          is_school: false,
          is_institution: false,
          is_job_worker: false,
          mobile: "9842011111",
          email: null,
          gstin: "33ABCDE1234F1Z7",
          address: null,
          city: "Karur",
          pin: null,
          credit_days: 30,
          credit_limit: null,
          opening_balance: 0,
          opening_as_of: null,
          state_code: "33",
          msme_type: null,
          tds_section: null,
          tds_rate: null,
        },
        from: "2026-04-01",
        to: "2026-11-21",
        fy_start: "2026-04-01",
        opening: 0,
        opening_as_of: null,
        lines: [
          {
            date: "2026-11-10",
            kind: "Vendor DN refund",
            doc_type: "debit_note_refund",
            doc_id: 44,
            doc_no: "DN-00044",
            narration: "Refund · BANK · VREF-1",
            debit: 0,
            credit: 250,
            balance: -350,
          },
        ],
        total_debit: 400,
        total_credit: 750,
        closing: -350,
        ageing: {
          receivable: { b0_30: 0, b31_60: 0, b61_90: 0, b90_plus: 0, total: 0, not_due: 0 },
          payable: { b0_30: 500, b31_60: 0, b61_90: 0, b90_plus: 0, total: 500, not_due: 500 },
          items: [],
        },
        unallocated: {
          receipts: 0,
          payments: 0,
          credit_notes: 0,
          debit_notes: 150,
          items: [],
        },
        business: { name: "RV Clothing", address: "Karur", phone: "9842000000", gstin: "33ABCDE1234F1Z7" },
      },
    });

    mount(
      <RecordRoute backTo="/accounts/statements" backLabel="Party Statements" code="AC-05">
        <PartyStatementDrawer id={11} onClose={() => {}} />
      </RecordRoute>,
    );

    expect(await screen.findByText(/Supplier debit notes ₹150\.00/)).toBeInTheDocument();
    expect(screen.getByText("Bills to pay")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "DN-00044" })).toHaveAttribute("href", "/purchase/returns/debit-notes/44");
  });

  it("exposes write-off reversal on the invoice detail page and posts to /settlements/:id/reverse", async () => {
    get.mockResolvedValue({
      data: {
        id: 21,
        invoice_no: "INV-0021",
        doc_type: "sales",
        party_id: 5,
        party_name: "Green Park School",
        party_gstin: null,
        source_type: "dispatch",
        so_no: "SO-10",
        invoice_date: "2026-11-15",
        due_date: "2026-11-30",
        taxable: 1000,
        tax_amount: 50,
        total: 1050,
        paid: 1050,
        status: "paid",
        remarks: null,
        lines: [],
        payments: [{ id: 8, payment_no: "PAY-8", payment_date: "2026-11-16", method: "bank", amount: 1020, status: "posted" }],
        settlements: [{ id: 99, source_type: "write_off", source_no: null, amount: 30, status: "active", note: "Rounding balance" }],
      },
    });
    post.mockResolvedValue({ data: null, message: "Reversed" });

    mount(
      <RecordRoute backTo="/accounts/invoices" backLabel="Invoices" code="AC-01">
        <DocumentDrawer id={21} isBill={false} onClose={() => {}} />
      </RecordRoute>,
    );

    const revBtn = await screen.findByRole("button", { name: /Reverse write-off/i });
    fireEvent.click(revBtn);

    const reasonBox = await screen.findByRole("textbox", { name: /Reason for reversal/i });
    fireEvent.change(reasonBox, { target: { value: "Customer paid remaining Rs 30" } });
    fireEvent.click(screen.getByRole("button", { name: "Reverse settlement" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/settlements/99/reverse", { reason: "Customer paid remaining Rs 30" }),
    );
  });

  it("supports cheque deposit/clear date selection, cheque un-clear and bank statement reconciliation checkpoints", async () => {
    get.mockImplementation((path: string) => {
      if (path === "/money-accounts") {
        return Promise.resolve({
          data: [
            {
              id: 2,
              code: "BANK-MAIN",
              name: "HDFC Current Account",
              type: "bank",
              location_id: null,
              location_name: null,
              bank_name: "HDFC Bank",
              account_no: "502000111",
              ifsc: "HDFC0001234",
              opening_balance: 5000,
              opening_date: "2026-04-01",
              is_active: true,
              balance: 8000,
            },
          ],
        });
      }
      if (path === "/cheques") {
        return Promise.resolve({
          data: [
            {
              id: 31,
              direction: "in",
              cheque_no: "654321",
              bank_name: "ICICI",
              cheque_date: "2026-11-18",
              amount: 3000,
              party_id: 5,
              party_name: "Green Park School",
              payment_id: 41,
              payment_no: "PAY-41",
              account_id: 2,
              account_name: "HDFC Current Account",
              status: "cleared",
              deposited_on: "2026-11-18",
              cleared_on: "2026-11-19",
              bounced_on: null,
              bounce_reason: null,
              bounce_charges: 0,
              bounce_note_id: null,
              bounce_note_no: null,
            },
          ],
          pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
          summary: { counts: { cleared: 1 }, in_open: 0, out_open: 0, post_dated: 0 },
        });
      }
      if (path === "/bank-reconciliation") {
        return Promise.resolve({
          data: {
            account: { id: 2, name: "HDFC Current Account", type: "bank" },
            month: "2026-11",
            from: "2026-11-01",
            to: "2026-11-30",
            book_balance: 8000,
            uncleared_in: 3000,
            uncleared_out: 0,
            bank_balance: 5000,
            expected_bank_balance: 5000,
            statement_balance: 4950,
            discrepancy: -50,
            checkpoint: {
              id: 1,
              month: "2026-11",
              statement_date: "2026-11-30",
              statement_balance: 4950,
              book_balance: 8000,
              adjusted_bank_balance: 5000,
              discrepancy: -50,
              notes: "Bank SMS fee Rs 50",
              reconciled_at: "2026-11-21 10:00:00",
              reconciled_by_name: "Owner",
            },
            checkpoints: [],
            lines: [],
          },
        });
      }
      return Promise.resolve({ data: [], pagination: { page: 1, per_page: 25, total: 0, total_pages: 0 } });
    });
    post.mockResolvedValue({ data: { id: 31, status: "deposited" }, message: "Cheque clearance undone" });

    mount(<CashBank />, "/accounts/cash-bank?tab=cheques");

    fireEvent.keyDown(await screen.findByRole("button", { name: "Actions for cheque 654321" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Undo clearing" }));

    const reasonInput = await screen.findByRole("textbox", { name: /Why undo it/i });
    fireEvent.change(reasonInput, { target: { value: "Cleared wrong cheque row" } });
    fireEvent.click(screen.getByRole("button", { name: "Undo clearing" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/cheques/31/unclear", { reason: "Cleared wrong cheque row" }),
    );
  });

  it("submits full vendor, GSTIN, location, attribution and evidence metadata in RecurringExpenseForm", async () => {
    get.mockResolvedValue({ data: [], pagination: { page: 1, per_page: 30, total: 0, total_pages: 1 } });
    post.mockResolvedValue({ data: null, message: "Saved" });

    const categories = [{ id: 1, name: "Rent", tally_ledger: "Rent", is_active: true, uses: 3 }];
    const accounts = [{ id: 2, code: "BANK-MAIN", name: "HDFC Bank", type: "bank" as const, is_active: true }];
    let form: Record<string, any> = {
      ...newRecurringExpense(categories),
      description: "Showroom Monthly Rent",
      amount: "25000",
      tax_rate: "18",
      vendor_name: "Karur Properties",
      vendor_gstin: "33ABCDE1234F1Z7",
      location_id: 1,
      staff_id: 7,
      require_evidence: true,
      auto_generate: true,
      end_date: "2027-03-31",
    };

    mount(
      <RecurringExpenseForm
        form={form}
        setForm={(next) => {
          if (next) form = next;
        }}
        categories={categories}
        accounts={accounts}
        onDone={() => {}}
      />,
    );

    expect(screen.getByText("Bill photo needed before posting")).toBeInTheDocument();
    expect(screen.getByText("Make the draft by itself when it is due")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/recurring-expenses",
        expect.objectContaining({
          category_id: 1,
          description: "Showroom Monthly Rent",
          amount: 25000,
          tax_rate: 18,
          vendor_name: "Karur Properties",
          vendor_gstin: "33ABCDE1234F1Z7",
          location_id: 1,
          staff_id: 7,
          itc_eligible: true,
          require_evidence: true,
          auto_generate: true,
          end_date: "2027-03-31",
        }),
        expect.anything(),
      ),
    );
  });
});
