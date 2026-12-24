import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import WorkOrderFormPage from "./WorkOrderFormPage";

const apiGet = vi.fn();
const apiPost = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    put: vi.fn(),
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
      <option value="">No school</option>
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

vi.mock("@/pages/jobwork/JobPickers", () => ({
  UnitSelect: ({ value, onChange, onSelectUnit }: { value: number | null; onChange: (v: number | null) => void; onSelectUnit?: (u: { id: number; name: string; party_id?: number | null } | null) => void }) => (
    <select
      aria-label="Unit picker"
      value={value ?? ""}
      onChange={(e) => {
        const id = Number(e.target.value);
        if (!id) {
          onSelectUnit?.(null);
          onChange(null);
          return;
        }
        const unit = id === 12 ? { id: 12, name: "Outside Tailors", party_id: 99 } : { id: 11, name: "In-house Unit", party_id: null };
        if (onSelectUnit) onSelectUnit(unit);
        else onChange(unit.id);
      }}
    >
      <option value="">Choose unit</option>
      <option value="11">In-house Unit</option>
      <option value="12">Outside Tailors</option>
    </select>
  ),
  EMPTY_CUT: { itemId: null, sets: {} },
  CutPiecesPicker: () => null,
  cutLines: () => [],
}));

vi.mock("@/pages/jobwork/PatternPicker", () => ({
  PatternPicker: () => <span>Default pattern</span>,
}));

const PERMS: PermissionKey[] = ["production.view", "production.manage"];

function mount() {
  return render(
    <MemoryRouter initialEntries={["/production/work-orders/new"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, permissions: PERMS, can: (p) => hasPermission(PERMS, p) }}>
        <Routes>
          <Route path="/production/work-orders/new" element={<WorkOrderFormPage />} />
        </Routes>
        <DialogHost />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("WorkOrderFormPage readiness (WN-3)", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiPost.mockResolvedValue({ data: { missing: [], fabrics: [], lines: [] } });
  });

  it("warns on missing BOM, trims, pattern, and rate with filtered links, while still allowing save once qty is entered", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/work-orders/options") return Promise.resolve({ data: { return_days: 30, receipt_location_id: 1, fabric_source_location_id: 1 } });
      if (path === "/work-orders/unit-summary") return Promise.resolve({ data: [{ id: 12, name: "Outside Tailors", party_id: 99 }] });
      if (path === "/items/10") return Promise.resolve({ data: { item: { id: 10, name: "Boys Shirt", item_type: "garment" }, variants: [{ id: 101, size: "S", is_active: true }] } });
      if (path === "/work-orders/readiness") {
        return Promise.resolve({
          data: {
            units_count: 1,
            output_item_id: 10,
            school_id: 7,
            unit_location_id: 12,
            work_type: "job_work",
            issue_kind: "fabric",
            active_sizes: 1,
            has_sizes: true,
            patterns_count: 0,
            has_pattern_for_school: false,
            has_bom: false,
            missing_bom_sizes: ["S"],
            has_kit_metres: false,
            has_fabric_standard: false,
            trims_count: 0,
            has_trims: false,
            has_stage_wages: false,
            has_job_rate: false,
            has_rate_for_place: false,
            can_save: true,
            missing: [],
            issues: [
              { key: "no_pattern", severity: "warn", message: "No active pattern for this garment and school.", action_label: "Add patterns", to: "/production/setup?section=patterns&school_id=7" },
              { key: "no_fabric_standard", severity: "warn", message: "No cutting standard (BOM) for this garment — choose fabric and metres below or set one.", action_label: "Set cutting standard", to: "/production/bom/standard?item=10&school=7" },
              { key: "no_trims", severity: "warn", message: "No trims list (buttons, thread, labels) set for this garment.", action_label: "Add trims", to: "/production/setup?section=standards&tab=trims&output_item_id=10" },
              { key: "no_job_rate", severity: "warn", message: "No job rate on record for Outside Tailors — enter a rate below or check Costing.", action_label: "Garment costing", to: "/production/setup?section=costing&output_item_id=10&school_id=7" },
            ],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    mount();
    fireEvent.change(await screen.findByLabelText("Unit picker"), { target: { value: "12" } });
    fireEvent.change(screen.getByLabelText("School picker"), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText("Garment picker"), { target: { value: "10" } });

    expect(await screen.findByText("No active pattern for this garment and school.")).toBeInTheDocument();
    expect(screen.getByText(/No cutting standard \(BOM\)/)).toBeInTheDocument();
    expect(screen.getByText(/No trims list/)).toBeInTheDocument();
    expect(screen.getByText(/No job rate on record for Outside Tailors/)).toBeInTheDocument();

    expect(screen.getByRole("link", { name: /Add patterns/ })).toHaveAttribute("href", "/production/setup?section=patterns&school_id=7");
    expect(screen.getByRole("link", { name: /Set cutting standard/ })).toHaveAttribute("href", "/production/bom/standard?item=10&school=7");
    expect(screen.getByRole("link", { name: /Add trims/ })).toHaveAttribute("href", "/production/setup?section=standards&tab=trims&output_item_id=10");
    expect(screen.getByRole("link", { name: /Garment costing/ })).toHaveAttribute("href", "/production/setup?section=costing&output_item_id=10&school_id=7");

    // Save is still blocked only because qty is 0, and becomes enabled once qty > 0 even without BOM/trims/rate.
    expect(screen.getByRole("button", { name: "Release work card" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Size S"), { target: { value: "10" } });
    expect(screen.getByRole("button", { name: "Release work card" })).toBeEnabled();
  });

  it("blocks saving with a reason when the garment has no active sizes", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/work-orders/options") return Promise.resolve({ data: { return_days: 30 } });
      if (path === "/work-orders/unit-summary") return Promise.resolve({ data: [{ id: 11, name: "In-house Unit", party_id: null }] });
      if (path === "/items/20") return Promise.resolve({ data: { item: { id: 20, name: "No-size Shirt", item_type: "garment" }, variants: [] } });
      if (path === "/work-orders/readiness") {
        return Promise.resolve({
          data: {
            units_count: 1,
            output_item_id: 20,
            active_sizes: 0,
            has_sizes: false,
            patterns_count: 0,
            has_pattern_for_school: true,
            has_bom: false,
            missing_bom_sizes: ["all sizes"],
            has_kit_metres: false,
            has_fabric_standard: false,
            trims_count: 1,
            has_trims: true,
            has_stage_wages: true,
            has_job_rate: false,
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
    expect(screen.getByRole("button", { name: "Release work card" })).toBeDisabled();
    expect(screen.getByText("Cannot save: this garment has no active sizes.")).toBeInTheDocument();
  });

  it("shows green Ready line when sizes, standard, trims, and rate are set", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/work-orders/options") return Promise.resolve({ data: { return_days: 30 } });
      if (path === "/work-orders/unit-summary") return Promise.resolve({ data: [{ id: 11, name: "In-house Unit", party_id: null }] });
      if (path === "/items/10") return Promise.resolve({ data: { item: { id: 10, name: "Boys Shirt", item_type: "garment" }, variants: [{ id: 101, size: "S", is_active: true }] } });
      if (path === "/work-orders/readiness") {
        return Promise.resolve({
          data: {
            units_count: 1,
            output_item_id: 10,
            unit_location_id: 11,
            work_type: "in_house",
            issue_kind: "fabric",
            active_sizes: 1,
            has_sizes: true,
            patterns_count: 1,
            has_pattern_for_school: true,
            has_bom: true,
            missing_bom_sizes: [],
            has_kit_metres: false,
            has_fabric_standard: true,
            trims_count: 2,
            has_trims: true,
            has_stage_wages: true,
            has_job_rate: false,
            has_rate_for_place: true,
            can_save: true,
            missing: [],
            issues: [],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    mount();
    fireEvent.change(await screen.findByLabelText("Unit picker"), { target: { value: "11" } });
    fireEvent.change(screen.getByLabelText("Garment picker"), { target: { value: "10" } });

    expect(await screen.findByText("Ready: sizes, fabric standard, trims and rate are set.")).toBeInTheDocument();
  });

  it("does not show warnings or Ready text while readiness is loading", async () => {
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
    fireEvent.change(await screen.findByLabelText("Garment picker"), { target: { value: "10" } });
    expect(await screen.findByLabelText("Size S")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(/Ready:/)).not.toBeInTheDocument();

    resolveReadiness({
      data: {
        units_count: 1,
        output_item_id: 10,
        active_sizes: 1,
        has_sizes: true,
        has_fabric_standard: true,
        has_trims: false,
        has_rate_for_place: true,
        can_save: true,
        missing: ["No trims list"],
        issues: [{ key: "no_trims", severity: "warn", message: "No trims list set.", action_label: "Add trims", to: "/production/setup?section=standards&tab=trims&output_item_id=10" }],
      },
    });
    expect(await screen.findByText("No trims list set.")).toBeInTheDocument();
  });
});
