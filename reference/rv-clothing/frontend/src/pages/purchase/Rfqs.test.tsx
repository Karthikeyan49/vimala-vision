import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { ApiError } from "@/lib/api/errors";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";
import { CompareDialog, QuoteDialog } from "./Rfqs";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock("@/lib/api/admin", () => ({
  api: { get, post },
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

function wrap(ui: React.ReactNode) {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, user: scopeUser, can: () => true }}>
        <ScopeProvider>{ui}</ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const baseRfq = {
  id: 2,
  rfq_no: "RFQ-00002",
  title: "School fabric",
  status: "sent",
  needed_by: null,
  location_id: 1,
  location_name: "Karur WH",
  req_id: null,
  req_no: null,
  samples_needed: false,
  notes: null,
  created_by_name: "Owner",
  created_at: "2026-12-05",
  close_reason: null,
  requisition_id: null,
  version: 1,
  samples: [],
  pos: [],
  lines: [
    { id: 10, variant_id: 1, variant_sku: "FAB-A", label: "Fabric A", uom: "m", qty: 100, notes: null, awarded_supplier_id: null, awarded_supplier_name: null, award_reason: null, po_id: null, po_no: null },
    { id: 11, variant_id: 2, variant_sku: "FAB-B", label: "Fabric B", uom: "m", qty: 50, notes: null, awarded_supplier_id: null, awarded_supplier_name: null, award_reason: null, po_id: null, po_no: null },
  ],
  vendors: [],
};

describe("Rfqs dialogs (QA1-D6, QA1-D7)", () => {
  it("lets the user clear a preselected line in CompareDialog to award only one line (QA1-D6)", async () => {
    get.mockResolvedValue({
      data: {
        rfq_id: 2,
        rfq_no: "RFQ-00002",
        samples_needed: false,
        vendors: [
          { rfq_vendor_id: 1, supplier_id: 10, name: "Sri Murugan", status: "quoted", lead_days: 7, valid_until: "2026-12-30", expired: false, freight: 0, payment_terms: null, lines_quoted: 2, goods: 15000, tax: 750, total: 15750, lowest_lines: 2, covers_all: true },
        ],
        lines: [
          {
            rfq_line_id: 10, variant_id: 1, label: "Fabric A", uom: "m", qty: 100,
            awarded_supplier_id: null, awarded_supplier_name: null, award_reason: null, recommended_supplier_id: 10,
            quotes: [{ supplier_id: 10, supplier_name: "Sri Murugan", rate: 100, discount_pct: 0, net_rate: 100, tax_rate: 5, freight_per_unit: 0, landed_rate: 105, amount: 10000, lead_days: 7, valid_until: "2026-12-30", expired: false, remarks: null, lowest: true, lowest_price: true, fastest: true, recommended: true }],
          },
          {
            rfq_line_id: 11, variant_id: 2, label: "Fabric B", uom: "m", qty: 50,
            awarded_supplier_id: null, awarded_supplier_name: null, award_reason: null, recommended_supplier_id: 10,
            quotes: [{ supplier_id: 10, supplier_name: "Sri Murugan", rate: 100, discount_pct: 0, net_rate: 100, tax_rate: 5, freight_per_unit: 0, landed_rate: 105, amount: 5000, lead_days: 7, valid_until: "2026-12-30", expired: false, remarks: null, lowest: true, lowest_price: true, fastest: true, recommended: true }],
          },
        ],
      },
    });

    wrap(<CompareDialog rfq={baseRfq} onClose={() => {}} onDone={() => {}} />);

    expect(await screen.findByRole("button", { name: "Award 2 items" })).toBeInTheDocument();
    const selectedRadios = screen.getAllByRole("radio", { name: "Selected" });
    expect(selectedRadios).toHaveLength(2);

    // Clicking the Selected radio toggles it off so one line stays open.
    fireEvent.click(selectedRadios[1]);
    expect(screen.getByRole("button", { name: "Award 1 item" })).toBeInTheDocument();

    // Clicking Leave open clears the remaining line too.
    fireEvent.click(screen.getByRole("button", { name: "Leave open" }));
    expect(screen.getByRole("button", { name: "Award 0 items" })).toBeDisabled();
  });

  it("does not silently block past valid-until dates in QuoteDialog and surfaces the server validation error (QA1-D7)", async () => {
    post.mockRejectedValue(
      new ApiError({
        status: 422,
        code: "validation_error",
        message: "The quote is already past its valid-until date",
        errors: { valid_until: "The quote is already past its valid-until date" },
      }),
    );

    const vendor = {
      id: 1, supplier_id: 10, supplier_name: "Sri Murugan", mobile: null, status: "quoted",
      quoted_at: "2026-12-01", valid_until: "2026-12-20", lead_days: 7, freight: 0,
      payment_mode: "credit" as const, credit_days: 30, advance_pct: null, payment_terms: null,
      notes: null, expired: false,
      quotes: [{ id: 1, rfq_line_id: 10, rate: 100, discount_pct: 0, net_rate: 100, tax_rate: 5, remarks: null }],
    };

    wrap(<QuoteDialog rfq={baseRfq} vendor={vendor} onClose={() => {}} onDone={() => {}} />);
    const dateInput = screen.getByLabelText("Rate valid until") as HTMLInputElement;
    expect(dateInput.min).toBe("");
    fireEvent.change(dateInput, { target: { value: "2026-11-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Save quote" }));

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        "/rfqs/2/vendors/1/quote",
        expect.objectContaining({ valid_until: "2026-11-01" }),
      );
    });
    expect((await screen.findAllByText("The quote is already past its valid-until date")).length).toBeGreaterThanOrEqual(1);
  });
});
