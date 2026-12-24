import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { hasPermission } from "@/lib/permissions";
import { scopeLocations, scopeSchools } from "@/test/scopeFixtures";
import { RuleForm } from "./PriceRules";
import { SoForm, newOrder } from "./SalesOrders";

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
    options: (list: string) => {
      if (list === "price_channels") return [{ value: "retail", label: "Retail shop" }, { value: "stall", label: "School stall" }];
      if (list === "order_channels") return [{ value: "school", label: "School" }, { value: "retail", label: "Manual retail / bulk" }];
      return [];
    },
  }),
}));

function RuleHarness() {
  const [form, setForm] = useState<Record<string, unknown>>({
    name: "",
    channel: "retail",
    item_id: null,
    variant_id: null,
    school_id: null,
    school_group_id: null,
    party_id: null,
    rate: "",
    min_qty: "",
    discount_cap: "",
    valid_from: "2026-06-01",
    valid_to: "",
    priority: "10",
    tax_included: true,
    is_active: true,
  });
  return <RuleForm form={form} setForm={(next) => next && setForm(next)} onDone={() => {}} />;
}

function SoHarness() {
  const [form, setForm] = useState<Record<string, unknown>>(() =>
    newOrder(1, { school_id: 5, student_id: 99, student_name: "Arun Kumar" }),
  );
  return <SoForm form={form} setForm={(next) => next && setForm(next)} onDone={() => {}} />;
}

describe("Sales cascading controls", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiGet.mockImplementation((path: string) => {
      if (path === "/items") {
        return Promise.resolve({
          data: [{ id: 101, sku: "SH-01", name: "White Shirt", item_type: "garment", uom: "pc", sizes: "30,32", school_name: null }],
          pagination: { total: 1, page: 1, per_page: 30, total_pages: 1 },
        });
      }
      if (path === "/items/101") {
        return Promise.resolve({
          data: { variants: [{ id: 501, size: "30", variant_sku: "SH-01-30" }] },
        });
      }
      if (path === "/sales-orders/options") {
        return Promise.resolve({ data: { freight_tax_rate: 18, patterns: [] } });
      }
      return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 30, total_pages: 1 } });
    });
  });

  it("disables Size on Price Rule until an item is chosen, then loads its variants", async () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true }}>
          <RuleHarness />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /More details/ }));
    const sizeBtn = screen.getByRole("combobox", { name: /Size \(optional\)/ });
    expect(sizeBtn).toBeDisabled();
    expect(sizeBtn).toHaveTextContent("Choose an item first");

    fireEvent.click(screen.getByRole("combobox", { name: /Applies to item/ }));
    fireEvent.click(await screen.findByRole("option", { name: /White Shirt/ }));

    await waitFor(() => expect(sizeBtn).not.toBeDisabled());
    expect(sizeBtn).toHaveTextContent("Every size");
  });

  it("clears Student when School changes on Sales Order and uses SegmentedControl for the payment mode", async () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider
          value={{
            ...defaultAuthValue,
            isAuthenticated: true,
            can: (req) => hasPermission(["sales.manage", "payments.record"], req),
          }}
        >
          <SoHarness />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /More details/ }));
    const studentBtn = screen.getByRole("combobox", { name: /Student/ });
    expect(studentBtn).toHaveTextContent("Arun Kumar");

    // Changing School clears the selected student
    fireEvent.click(screen.getByRole("combobox", { name: /^School\b/ }));
    fireEvent.click(await screen.findByRole("option", { name: /All schools|Clear|Green Park/i }));

    await waitFor(() => expect(studentBtn).not.toHaveTextContent("Arun Kumar"));

    // Mode in advance receipt now renders a SegmentedControl (radiogroup)
    fireEvent.click(screen.getByRole("button", { name: /Advance received now/ }));
    expect(screen.getByRole("radiogroup", { name: "Mode" })).toBeInTheDocument();
  });
});
