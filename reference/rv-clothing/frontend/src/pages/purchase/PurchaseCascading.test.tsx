import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { PickPoDialog } from "./GoodsReceipts";

const apiGet = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: { get: (...args: unknown[]) => apiGet(...args), post: vi.fn() },
  listFetcher: (path: string) => (params: Record<string, string>) => apiGet(path, params),
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    locations: [],
    stockLocations: [],
    schools: [],
    options: () => [],
  }),
}));

describe("Purchase cascading controls", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiGet.mockImplementation((path: string, params?: Record<string, unknown>) => {
      if (path === "/parties/search") {
        return Promise.resolve({
          data: [{ id: 88, code: "SUP-88", name: "Erode Mills", mobile: null, city: "Erode", gstin: null, lead_days: 7, credit_days: 30, payment_terms: null }],
          pagination: { total: 1, page: 1, per_page: 30, total_pages: 1 },
        });
      }
      if (path === "/purchase-orders") {
        if (params?.supplier_id === 88) {
          return Promise.resolve({
            data: [{ id: 501, po_no: "PO-00501", supplier_name: "Erode Mills", expected_date: "2026-12-15" }],
            pagination: { total: 1, page: 1, per_page: 50, total_pages: 1 },
          });
        }
        return Promise.resolve({
          data: [
            { id: 501, po_no: "PO-00501", supplier_name: "Erode Mills", expected_date: "2026-12-15" },
            { id: 502, po_no: "PO-00502", supplier_name: "Other Vendor", expected_date: "2026-12-16" },
          ],
          pagination: { total: 2, page: 1, per_page: 50, total_pages: 1 },
        });
      }
      return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 30, total_pages: 1 } });
    });
  });

  it("filters open POs on the server by chosen supplier in PickPoDialog", async () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
          <PickPoDialog onClose={() => {}} onPicked={() => {}} />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    const supplierTrigger = await screen.findByRole("combobox", { name: /Supplier/ });
    fireEvent.click(supplierTrigger);
    fireEvent.click(await screen.findByText("Erode Mills"));

    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith(
        "/purchase-orders",
        expect.objectContaining({ supplier_id: 88, status: "awaiting" }),
      ),
    );
  });
});
