import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { scopeLocations, scopeSchools } from "@/test/scopeFixtures";
import { NewPlanForm, type ProductionPlanFormState } from "./ProductionPlans";

const apiGet = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: { get: (...args: unknown[]) => apiGet(...args), post: vi.fn(), put: vi.fn() },
  listFetcher: () => vi.fn().mockResolvedValue({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } }),
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active),
    schools: scopeSchools,
    options: () => [],
  }),
}));

function PlanHarness() {
  const [form, setForm] = useState<ProductionPlanFormState>({
    school: null,
    season: "2027-28",
    agreement_id: "",
    formula: "",
    buffer: "10",
    growth: "0",
    extra: "0",
    title: "",
    locs: ["1"],
  });
  return <NewPlanForm form={form} setForm={(next) => next && setForm(next)} onDone={() => {}} />;
}

describe("Production cascading filters", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiGet.mockImplementation((path: string) => {
      if (path === "/planning-formulas") {
        return Promise.resolve({ data: { formulas: [{ id: 1, name: "Default", is_default: true, is_active: true }] } });
      }
      if (path === "/production-plans/agreements") {
        return Promise.resolve({
          data: [{ id: 42, agreement_no: "AGR-01", start_date: "2027-01-01", end_date: "2027-12-31", buffer_pct: 12, sets_per_student: 2, state: "active" }],
        });
      }
      return Promise.resolve({ data: [] });
    });
  });

  it("disables Agreement with a clear prompt until a school is chosen, then loads school agreements", async () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
          <PlanHarness />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /More details/ }));
    const agrBtn = screen.getByRole("combobox", { name: /Agreement/ });
    expect(agrBtn).toBeDisabled();
    expect(agrBtn).toHaveTextContent("Choose a school first");

    fireEvent.click(screen.getByRole("combobox", { name: /School/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Green Park Public School/ }));

    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith("/production-plans/agreements", { school_id: 5 }),
    );
    expect(agrBtn).not.toBeDisabled();
    expect(agrBtn).toHaveTextContent("No agreement linked");
  });
});
