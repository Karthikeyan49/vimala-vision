import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { scopeLocations } from "@/test/scopeFixtures";
import { FormRoute } from "@/components/erp/formSurface";
import { TransferForm } from "./Transfers";

vi.mock("@/lib/api/admin", () => ({
  api: { get: vi.fn().mockResolvedValue({ data: [], pagination: { total: 0, page: 1, per_page: 30, total_pages: 1 } }), post: vi.fn(), put: vi.fn() },
  listFetcher: () => vi.fn().mockResolvedValue({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } }),
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active),
    schools: [],
    options: () => [],
  }),
}));

function TransferHarness() {
  const [form, setForm] = useState<Record<string, unknown>>({
    from_location_id: null,
    to_location_id: null,
    required_date: "",
    priority: "normal",
    notes: "",
    lines: [{ variant_id: null, lot_no: "", requested_qty: "" }],
  });
  // As the app shows it: /inventory/transfers/new is a page (TransferFormPage), not a pop-up.
  return (
    <FormRoute backTo="/inventory/transfers" backLabel="Stock Transfers" code="IN-02" dirty={false}>
      <TransferForm form={form} setForm={(next) => next && setForm(next)} onDone={() => {}} />
    </FormRoute>
  );
}

describe("TransferForm cascading location filter", () => {
  it("disables To location until From location is chosen, excludes From location, and clears invalid To location", async () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
          <TransferHarness />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    const toBtn = screen.getByRole("combobox", { name: /To location/ });
    expect(toBtn).toBeDisabled();
    expect(toBtn).toHaveTextContent("Choose From location first");

    // Pick From = Karur Warehouse
    fireEvent.click(screen.getByRole("combobox", { name: /^From location/ }));
    fireEvent.click(await screen.findByText("Karur Warehouse"));

    // To location is now enabled and excludes Karur Warehouse
    expect(toBtn).not.toBeDisabled();
    fireEvent.click(toBtn);
    expect(screen.queryByRole("option", { name: /Karur Warehouse/ })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("option", { name: /Karur Shop/ }));
    expect(toBtn).toHaveTextContent("Karur Shop");

    // Changing From location to Karur Shop clears To location
    fireEvent.click(screen.getByRole("combobox", { name: /^From location/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Karur Shop/ }));
    expect(toBtn).toHaveTextContent("Choose destination…");
  });
});
