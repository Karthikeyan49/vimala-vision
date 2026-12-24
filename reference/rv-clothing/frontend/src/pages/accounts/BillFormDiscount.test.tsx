import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FormRoute } from "@/components/erp/formSurface";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";
import { BillForm, newSupplierBill } from "./Invoices";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("@/lib/api/admin", () => ({
  api: { get, post: vi.fn() },
  listFetcher: () => () => get(),
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools },
    locations: scopeLocations,
    stockLocations: scopeLocations,
    posLocations: scopeLocations,
    schools: scopeSchools,
    options: () => [],
    label: (_: string, value: string) => value,
  }),
}));

function Harness({ extraReceiptIds = [] }: { extraReceiptIds?: number[] }) {
  const [form, setForm] = useState<Record<string, any> | null>(() =>
    newSupplierBill({
      supplier_id: 1,
      supplier_name: "Sri Murugan Textile Mills",
      po_id: "8",
      grn_id: "8",
      grn_ids: extraReceiptIds,
    }),
  );
  return (
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, user: scopeUser, can: () => true }}>
        <ScopeProvider>
          <FormRoute backTo="/accounts/invoices" backLabel="Bills" code="AC-01">
            {form && <BillForm form={form} setForm={setForm} onDone={() => {}} />}
          </FormRoute>
        </ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("prefills the remaining quantity for each roll and hides fully billed rolls", async () => {
  const line = (id: number, remaining_billable_qty: number) => ({
    id, variant_sku: "FAB-SHRT-WHT", roll_no: `RL-${id}`, uom: "m", rate: 100, tax_rate: 5,
    qty_returned: 0, billable_qty: 50, remaining_billable_qty,
  });
  get.mockImplementation(async (path: string) => {
    if (path === "/goods-receipts/8") return { data: { grn_no: "GRN-00008", lines: [line(101, 0), line(102, 50)] } };
    if (path === "/goods-receipts/9") return { data: { grn_no: "GRN-00009", lines: [line(103, 20), line(104, 50)] } };
    if (path === "/purchase-orders/8") return { data: { id: 8, po_no: "PO-00008", credit_days: 30 } };
    return { data: [] };
  });

  render(<Harness extraReceiptIds={[9]} />);
  const useAmounts = await screen.findByRole("button", { name: /^Use receipt amounts/ });
  expect(screen.queryByText(/RL-101/)).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Bill quantity for RL-102" })).toHaveValue("50");
  const partial = screen.getByRole("row", { name: /GRN-00009.*RL-103/ });
  expect(within(partial).getByRole("textbox", { name: "Bill quantity for RL-103" })).toHaveValue("20");
  expect(within(partial).getByRole("button", { name: "More" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Bill quantity for RL-104" })).toHaveValue("50");
  fireEvent.click(useAmounts);
  expect(screen.getByText("₹12,600.00")).toBeInTheDocument();
});

describe("BillForm receipt matching with discounted lines (QA1-D1)", () => {
  it("does not double-apply discount_pct because receipt line rate is already net", async () => {
    get.mockImplementation((path: string) => {
      if (path === "/goods-receipts") {
        return Promise.resolve({
          data: [{ id: 8, grn_no: "GRN-00008", po_id: 8, po_no: "PO-00008", location_id: 1, status: "accepted", receipt_date: "2026-12-05", accepted: 100 }],
        });
      }
      if (path === "/purchase-orders/8") {
        return Promise.resolve({ data: { id: 8, po_no: "PO-00008", credit_days: 30 } });
      }
      if (path === "/goods-receipts/8") {
        return Promise.resolve({
          data: {
            grn_no: "GRN-00008",
            lines: [
              { id: 12, variant_sku: "FAB-SHRT-WHT", uom: "m", rate: 93.1, discount_pct: 2, tax_rate: 5, remaining_billable_qty: 50 },
              { id: 13, variant_sku: "FAB-SHRT-WHT", uom: "m", rate: 93.1, discount_pct: 2, tax_rate: 5, remaining_billable_qty: 50 },
            ],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    render(<Harness />);
    const useBtn = await screen.findByRole("button", { name: /^Use receipt amounts/ });
    expect(screen.getAllByText("₹4,655.00").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("₹232.75").length).toBeGreaterThanOrEqual(2);

    fireEvent.click(useBtn);
    await waitFor(() => {
      expect(screen.getByText("₹9,775.50")).toBeInTheDocument();
    });
  });
});
