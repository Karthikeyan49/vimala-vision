import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import NewJobCardsPage from "./NewJobCardsPage";

const apiGet = vi.fn();
const apiPost = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
  },
  listFetcher: () => vi.fn().mockResolvedValue({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/components/erp/Pickers", () => ({
  ItemPicker: ({ value, onChange }: { value: number | null; onChange: (v: { id: number; name: string } | null) => void }) => (
    <select
      aria-label="Garment picker"
      value={value ?? ""}
      onChange={(e) => {
        const id = Number(e.target.value);
        onChange(id ? { id, name: id === 20 ? "No-size Shirt" : "Boys Shirt" } : null);
      }}
    >
      <option value="">Choose item</option>
      <option value="10">Boys Shirt</option>
      <option value="20">No-size Shirt</option>
    </select>
  ),
  SchoolSelect: ({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) => (
    <select aria-label="School picker" value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">Choose school</option>
      <option value="7">Green Park</option>
    </select>
  ),
  LocationSelect: () => <span>Karur Warehouse</span>,
  StaffSelect: () => null,
  VariantPicker: ({ value, onChange }: { value: number | null; onChange: (v: { id: number } | null) => void }) => (
    <select aria-label="Fabric override picker" value={value ?? ""} onChange={(e) => onChange(e.target.value ? { id: Number(e.target.value) } : null)}>
      <option value="">Choose fabric</option>
      <option value="90">Poplin Navy</option>
    </select>
  ),
}));

vi.mock("./JobPickers", () => ({
  UnitSelect: ({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) => (
    <select aria-label="Unit picker" value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">Choose unit</option>
      <option value="11">In-house Unit</option>
      <option value="12">Outside Tailors</option>
    </select>
  ),
  EMPTY_CUT: { itemId: null, sets: {} },
  CutPiecesPicker: () => null,
  cutLines: () => [],
}));

vi.mock("./PatternPicker", () => ({
  PatternPicker: () => <span>Default pattern</span>,
}));

const PERMS: PermissionKey[] = ["production.view", "production.manage"];

function mount() {
  return render(
    <MemoryRouter initialEntries={["/production/work-orders/batch/new"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, permissions: PERMS, can: (p) => hasPermission(PERMS, p) }}>
        <Routes>
          <Route path="/production/work-orders/batch/new" element={<NewJobCardsPage />} />
        </Routes>
        <DialogHost />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("NewJobCards batch readiness (WN-3)", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiPost.mockResolvedValue({ data: { missing: [], fabrics: [], lines: [] } });
  });

  it("shows top-level no-units warning and per-row compact warnings with filtered links", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/work-orders/options") return Promise.resolve({ data: { return_days: 30, fabric_source_location_id: 1 } });
      if (path === "/work-orders/unit-summary") return Promise.resolve({ data: [] });
      if (path === "/items/10") return Promise.resolve({ data: { item: { id: 10, name: "Boys Shirt", item_type: "garment" }, variants: [{ id: 101, size: "S", is_active: true }] } });
      if (path === "/work-orders/readiness") {
        return Promise.resolve({
          data: {
            units_count: 0,
            output_item_id: 10,
            school_id: 7,
            has_sizes: true,
            has_pattern_for_school: false,
            has_fabric_standard: false,
            has_trims: false,
            has_rate_for_place: true,
            can_save: true,
            missing: [],
            issues: [
              { key: "no_units", severity: "warn", message: "No active production or job-work units exist yet.", action_label: "Add a unit", to: "/inventory/locations?group=units" },
              { key: "no_pattern", severity: "warn", message: "No active pattern for this garment and school.", action_label: "Add patterns", to: "/production/setup?section=patterns&school_id=7" },
              { key: "no_fabric_standard", severity: "warn", message: "No cutting standard (BOM) for this garment.", action_label: "Set cutting standard", to: "/production/bom/standard?item=10&school=7" },
              { key: "no_trims", severity: "warn", message: "No trims list set for this garment.", action_label: "Add trims", to: "/production/setup?section=standards&tab=trims&output_item_id=10" },
            ],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    mount();
    expect(await screen.findByText("No active production or job-work units exist yet.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Add a unit/ })).toHaveAttribute("href", "/inventory/locations?group=units");

    fireEvent.change(screen.getByLabelText("School picker"), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText("Garment picker"), { target: { value: "10" } });

    expect(await screen.findByText("No active pattern for this garment and school.")).toBeInTheDocument();
    expect(screen.getByText("No cutting standard (BOM) for this garment.")).toBeInTheDocument();
    expect(screen.getByText("No trims list set for this garment.")).toBeInTheDocument();

    expect(screen.getByRole("link", { name: /Add patterns/ })).toHaveAttribute("href", "/production/setup?section=patterns&school_id=7");
    expect(screen.getByRole("link", { name: /Set cutting standard/ })).toHaveAttribute("href", "/production/bom/standard?item=10&school=7");
    expect(screen.getByRole("link", { name: /Add trims/ })).toHaveAttribute("href", "/production/setup?section=standards&tab=trims&output_item_id=10");

    // Without quantity it stays blocked; once quantity > 0, missing BOM/trims/pattern warns without blocking save.
    expect(screen.getByRole("button", { name: "Make 1 work card" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Size S"), { target: { value: "12" } });
    expect(screen.getByRole("button", { name: "Make 1 work card" })).toBeEnabled();
  });

  it("blocks save with a clear reason when a garment row has no active sizes", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/work-orders/options") return Promise.resolve({ data: { return_days: 30 } });
      if (path === "/work-orders/unit-summary") return Promise.resolve({ data: [{ id: 11, name: "In-house Unit", party_id: null }] });
      if (path === "/items/20") return Promise.resolve({ data: { item: { id: 20, name: "No-size Shirt", item_type: "garment" }, variants: [] } });
      if (path === "/work-orders/readiness") {
        return Promise.resolve({
          data: {
            units_count: 1,
            output_item_id: 20,
            has_sizes: false,
            has_pattern_for_school: true,
            has_fabric_standard: true,
            has_trims: true,
            has_rate_for_place: true,
            can_save: false,
            missing: ["This garment has no active sizes yet."],
            issues: [
              { key: "no_sizes", severity: "error", message: "This garment has no active sizes yet.", action_label: "Add sizes", to: "/inventory/items/20/edit" },
            ],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    mount();
    fireEvent.change(await screen.findByLabelText("Garment picker"), { target: { value: "20" } });

    expect(await screen.findByText("This garment has no active sizes yet.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Add sizes/ })).toHaveAttribute("href", "/inventory/items/20/edit");
    expect(screen.getByRole("button", { name: "Make 1 work card" })).toBeDisabled();
    expect(screen.getByText("Cannot save: a garment has no active sizes.")).toBeInTheDocument();
  });

  it("shows green Ready line on row when everything is set and hides warnings while loading", async () => {
    let resolveReadiness!: (v: { data: unknown }) => void;
    const pending = new Promise<{ data: unknown }>((resolve) => {
      resolveReadiness = resolve;
    });
    apiGet.mockImplementation((path: string) => {
      if (path === "/work-orders/options") return Promise.resolve({ data: { return_days: 30 } });
      if (path === "/work-orders/unit-summary") return Promise.resolve({ data: [{ id: 11, name: "In-house Unit", party_id: null }] });
      if (path === "/items/10") return Promise.resolve({ data: { item: { id: 10, name: "Boys Shirt", item_type: "garment" }, variants: [{ id: 101, size: "S", is_active: true }] } });
      if (path === "/work-orders/readiness") return pending;
      return Promise.resolve({ data: [] });
    });

    mount();
    fireEvent.change(await screen.findByLabelText("Unit picker"), { target: { value: "11" } });
    fireEvent.change(screen.getByLabelText("Garment picker"), { target: { value: "10" } });

    expect(await screen.findByLabelText("Size S")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(/Ready:/)).not.toBeInTheDocument();

    resolveReadiness({
      data: {
        units_count: 1,
        output_item_id: 10,
        unit_location_id: 11,
        has_sizes: true,
        has_pattern_for_school: true,
        has_fabric_standard: true,
        has_trims: true,
        has_rate_for_place: true,
        can_save: true,
        missing: [],
        issues: [],
      },
    });
    expect(await screen.findByText("Ready: sizes, fabric standard, trims and rate are set.")).toBeInTheDocument();
  });
});
