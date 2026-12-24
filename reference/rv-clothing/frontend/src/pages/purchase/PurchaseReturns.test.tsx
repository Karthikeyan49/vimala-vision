import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FormRoute } from "@/components/erp/formSurface";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { ApiError } from "@/lib/api/errors";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";
import { ReturnDrawer, ReturnForm } from "./PurchaseReturns";

const { get, post, put, confirmActionMock } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), confirmActionMock: vi.fn() }));

vi.mock("@/lib/api/admin", () => ({
  api: { get, post, put },
  listFetcher: () => () => get(),
}));

vi.mock("@/lib/confirm", () => ({
  confirmAction: confirmActionMock,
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
        <ScopeProvider>
          <FormRoute backTo="/purchase/returns" backLabel="Returns" code="PU-05">
            {ui}
          </FormRoute>
        </ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("ReturnForm (QA1-D8, QA1-D9)", () => {
  it("does not silently clamp over-quantity vendor returns and lets the server refuse with available stock (QA1-D8)", async () => {
    get.mockImplementation((path: string) => {
      if (path === "/purchase-returns/candidates") {
        return Promise.resolve({
          data: {
            lines: [
              { variant_id: 24, lot_no: "", label: "Green Park shirt · 24", uom: "pc", on_hand: 10, quarantine: 0, preparation: 0, rate: 250, tax_rate: 5 },
            ],
          },
        });
      }
      return Promise.resolve({ data: [], pagination: { page: 1, per_page: 30, total: 0, total_pages: 0 } });
    });
    confirmActionMock.mockResolvedValue(true);
    post.mockRejectedValue(
      new ApiError({
        status: 422,
        code: "business_rule",
        message: "Only 10 pcs of Green Park shirt · 24 is in usable stock at Karur Warehouse & Office.",
      }),
    );

    wrap(
      <ReturnForm
        init={{ mode: "vendor", supplier_id: 1, supplier_name: "Sri Murugan Textile Mills", location_id: 1 }}
        onClose={() => {}}
        onDone={() => {}}
      />,
    );

    expect(await screen.findByText("Green Park shirt · 24")).toBeInTheDocument();
    const qtyInput = screen.getByRole("textbox", { name: "Return qty" }) as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "11" } });
    fireEvent.blur(qtyInput);

    // Value stays 11 (never silently clamped to 10) and warns inline.
    expect(qtyInput.value).toBe("11");
    expect(screen.getByText("Only 10 pcs available")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Send and raise debit note" }));
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        "/purchase-returns",
        expect.objectContaining({
          lines: [expect.objectContaining({ variant_id: 24, qty: "11", from_bucket: "accepted" })],
        }),
        expect.anything(),
      );
    });
    expect(await screen.findByText(/Only 10 pcs of Green Park shirt/)).toBeInTheDocument();
  });

  it("labels unlabelled receipt stock as Preparation and submits from_bucket=preparation (QA1-D9)", async () => {
    get.mockImplementation((path: string) => {
      if (path === "/purchase-returns/candidates") {
        return Promise.resolve({
          data: {
            grn: { id: 20, grn_no: "GRN-00020", supplier_id: 1, location_id: 1 },
            lines: [
              {
                grn_line_id: 55, variant_id: 77, label: "Navy polo · M", uom: "pc", lot_no: "",
                rate: 190, tax_rate: 5, rejected_left: 0, accepted_left: 20, preparation_left: 20, usable_left: 0,
              },
            ],
          },
        });
      }
      return Promise.resolve({ data: [], pagination: { page: 1, per_page: 30, total: 0, total_pages: 0 } });
    });
    confirmActionMock.mockResolvedValue(true);
    post.mockResolvedValue({ data: { id: 9 }, message: "Return dispatched" });

    wrap(
      <ReturnForm
        init={{ mode: "grn", grn_id: 20, grn_no: "GRN-00020" }}
        onClose={() => {}}
        onDone={() => {}}
      />,
    );

    expect(await screen.findByText("Navy polo · M")).toBeInTheDocument();
    expect(screen.getByText("Preparation")).toBeInTheDocument();
    expect(screen.queryByText("Usable")).toBeNull();

    const qtyInput = screen.getByRole("textbox", { name: "Return qty" }) as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Send and raise debit note" }));

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        "/purchase-returns",
        expect.objectContaining({
          grn_id: 20,
          lines: [expect.objectContaining({ grn_line_id: 55, qty: "2", from_bucket: "preparation" })],
        }),
        expect.anything(),
      );
    });
  });
});

describe("ReturnDrawer debit note progress (QA2-S2)", () => {
  it("shows the debit note's adjusted and total amounts to the paisa", async () => {
    get.mockResolvedValue({ data: {
      id: 3, return_no: "PRN-00003", supplier_id: 4, supplier_name: "Karur Weaves", grn_id: 16, grn_no: "GRN-00016", location_name: "Karur Warehouse",
      return_date: "2026-12-06", reason: "defect", settlement: "credit", status: "credited", notes: null, cancel_reason: null, lines: [],
      taxable: 92, tax_amount: 4.6, total: 96.6, place_of_supply_label: "Tamil Nadu", gst: { cgst: 2.3, sgst: 2.3, igst: 0 }, warnings: [],
      debit_note: { id: 2, dn_no: "DN-00002", total: 96.6, adjusted: 96.6, status: "adjusted" }, replacement_grns: [], money_summary: null,
    } });
    wrap(<ReturnDrawer id={3} onClose={() => {}} />);
    expect(await screen.findByRole("link", { name: /DN-00002/ })).toHaveTextContent("₹96.60 of ₹96.60 adjusted");
  });
});

describe("Editing a draft return", () => {
  const line = { variant_id: 24, label: "Green Park shirt · 24", uom: "pc", lot_no: "L1", qty: 4, rate: 250, tax_rate: 5 };
  const draft = { id: 7, return_no: "PRT-0007", supplier_id: 1, supplier_name: "Sri Murugan Textile Mills", location_id: 1, reason: "defect", return_date: "2026-12-20" };
  const receipt = (lines: object[]) => get.mockImplementation((path: string) => Promise.resolve(path === "/purchase-returns/candidates"
    ? { data: { grn: { grn_no: "GRN-0003" }, lines } }
    : { data: [], pagination: { page: 1, per_page: 30, total: 0, total_pages: 0 } }));

  it("shows its own line when the draft holds everything that could still go back, and saves the change", async () => {
    receipt([]);
    put.mockResolvedValue({ data: { id: 7 }, message: "Saved" });
    const onDone = vi.fn();
    wrap(<ReturnForm init={{ ...draft, mode: "grn", grn_id: 3, grn_no: "GRN-0003", lines: [{ ...line, grn_line_id: 11, from_bucket: "rejected" }] }} onClose={() => {}} onDone={onDone} />);
    expect(await screen.findByText("Green Park shirt · 24")).toBeInTheDocument();
    const box = screen.getByRole("textbox", { name: "Return qty" }) as HTMLInputElement;
    expect(box.value).toBe("4");
    fireEvent.change(box, { target: { value: "3" } });
    fireEvent.blur(box);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(put).toHaveBeenCalledWith("/purchase-returns/7", expect.objectContaining({ grn_id: 3, lines: [expect.objectContaining({ grn_line_id: 11, qty: "3", from_bucket: "rejected" })] }), expect.anything()));
    expect(onDone).toHaveBeenCalledWith(7);
    expect(post).not.toHaveBeenCalled();
  });

  it("adds what the draft holds to what the receipt still has", async () => {
    receipt([{ ...line, grn_line_id: 11, rejected_left: 2, accepted_left: 0 }]);
    wrap(<ReturnForm init={{ ...draft, mode: "grn", grn_id: 3, lines: [{ ...line, grn_line_id: 11, from_bucket: "rejected" }] }} onClose={() => {}} onDone={() => {}} />);
    const box = await screen.findByRole("textbox", { name: "Return qty" }) as HTMLInputElement;
    expect(box.value).toBe("4");
    fireEvent.change(box, { target: { value: "6" } });
    expect(screen.queryByText(/available$/)).not.toBeInTheDocument();
    fireEvent.change(box, { target: { value: "7" } });
    expect(screen.getByText("Only 6 pcs available")).toBeInTheDocument();
  });

  it("keeps a line from stock that has run out in sight", async () => {
    receipt([]);
    wrap(<ReturnForm init={{ ...draft, mode: "vendor", lines: [{ ...line, grn_line_id: null, from_bucket: "accepted" }] }} onClose={() => {}} onDone={() => {}} />);
    expect(await screen.findByText("Green Park shirt · 24")).toBeInTheDocument();
    expect((screen.getByRole("textbox", { name: "Return qty" }) as HTMLInputElement).value).toBe("4");
  });
});
