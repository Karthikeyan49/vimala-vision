import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { FormRoute } from "@/components/erp/formSurface";
import { ApiError } from "@/lib/api/errors";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import Patterns, { PatternForm } from "./Patterns";
import Boms, { BomForm, TrimBomDialog } from "./Boms";
import Costing, { CalculateCostDialog, CostSheetDrawer } from "./Costing";
import CostSheetPrint from "./CostSheetPrint";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const del = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    put: (...a: unknown[]) => put(...a),
    delete: (...a: unknown[]) => del(...a),
  },
  listFetcher: (path: string) => (params: object) => get(path, params),
}));

vi.mock("@/lib/workspaceTabs", () => ({ setTabTitle: vi.fn() }));
vi.mock("@/hooks/useBusinessProfile", () => ({ useBusinessProfile: () => null }));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    stockLocations: [{ id: 1, name: "Karur Warehouse", type: "warehouse" }],
    locations: [],
    refresh: vi.fn(),
  }),
}));

vi.mock("@/components/erp/Pickers", () => ({
  ItemPicker: ({ onChange, value }: { value: number | null; onChange: (v: { id: number; name: string; item_type?: string } | null) => void }) => (
    <button type="button" data-testid="pick-item" onClick={() => onChange({ id: value ? value : 10, name: "Uniform Shirt", item_type: "garment" })}>
      Pick item
    </button>
  ),
  SchoolSelect: ({ onChange }: { value: number | null; onChange: (n: number | null) => void }) => (
    <button type="button" data-testid="pick-school" onClick={() => onChange(2)}>
      Pick school
    </button>
  ),
  VariantPicker: () => <span>Pick variant</span>,
  LocationSelect: () => <span>Pick location</span>,
}));

vi.mock("@/pages/jobwork/PatternPicker", () => ({
  PatternPicker: ({ onChange, disabled }: { disabled?: boolean; onChange: (p: { id: number; code: string; name: string } | null) => void }) => (
    <button type="button" data-testid="pick-pattern" disabled={disabled} onClick={() => onChange({ id: 12, code: "SH-01", name: "Boys Shirt" })}>
      Pick pattern
    </button>
  ),
}));

const perms: PermissionKey[] = ["production.view", "production.manage", "cutting.view", "cutting.manage", "costing.view", "costing.manage"];

function renderRoute(ui: React.ReactNode, initial = "/", path = "*") {
  return render(
    <MemoryRouter initialEntries={[initial]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, permissions: perms, can: (p) => hasPermission(perms, p) }}>
        <Routes>
          <Route path={path} element={<>{ui}<DialogHost /></>} />
        </Routes>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("P09 Patterns, BOMs & Costing UI fixes", () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
    put.mockReset();
    del.mockReset();
  });

  it("renders PatternForm notes, copied_from link, preserved slabs, used_by_plans links, and duplicates via modal dialog", async () => {
    get.mockImplementation((path: string) => {
      if (path === "/patterns/12") {
        return Promise.resolve({
          data: {
            id: 12, code: "SH-01", name: "Boys Shirt", school_id: 2, school_name: "GP", item_id: 10, item_name: "Shirt",
            fabric_variant_id: 50, fabric_label: "Cotton", sets_per_student: 2, priority: 10, notes: "Double stitched collar",
            copied_from_pattern_id: 5, copied_from_code: "SH-OLD", copied_from_name: "Old Shirt",
            is_active: true, version: 1, wastage_pct: 5, wastage_included: false,
            sizes: [{ variant_id: 101, size: "S", in_pattern: true, size_group: "S-M", metres_per_pc: 1.2, per_pc: 1.26, from: "group", wastage_included: false, slabs: [{ min_qty: 100, metres_per_pc: 1.1 }] }],
            groups: [], consumption: [{ id: 8, size: null, size_group: "S-M", metres_per_pc: 1.2, slabs: [{ min_qty: 100, metres_per_pc: 1.1 }] }],
            used_by_plans: [{ id: 7, plan_no: "SPP-0007", status: "approved" }],
          },
        });
      }
      return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } });
    });
    post.mockResolvedValue({ data: { id: 13, code: "SH-01-COPY", name: "Boys Shirt Copy" }, message: "Duplicated" });

    renderRoute(<PatternForm id={12} readOnly={false} onClose={vi.fn()} onDone={vi.fn()} />);
    expect(await screen.findByDisplayValue("Double stitched collar")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "SH-OLD · Old Shirt" })).toHaveAttribute("href", "/production/patterns/5/edit");
    expect(screen.getByRole("link", { name: /SPP-0007/i })).toHaveAttribute("href", "/production/plans/7");
    expect(screen.getByText(/Less cloth in big batches is kept:/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Duplicate pattern" }));
    const dlg = await screen.findByRole("dialog", { name: "Duplicate SH-01" });
    fireEvent.click(within(dlg).getByRole("button", { name: "Create duplicate" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/patterns/12/duplicate", expect.objectContaining({ code: "SH-01-COPY" }), expect.anything()));
  });

  it("renders Patterns list without regression", async () => {
    get.mockResolvedValue({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 }, summary: { counts: { active: 0 } } });
    renderRoute(<Patterns />);
    expect(await screen.findByText("Patterns")).toBeInTheDocument();
  });

  it("asks before saving a different fabric for one size (AN-15)", async () => {
    const warning = "Size M will use Blue check. The pattern uses White poplin. Save with a different fabric?";
    post.mockRejectedValueOnce(new ApiError({ status: 409, code: "fabric_mismatch_warning", message: warning }))
      .mockResolvedValueOnce({ data: { id: 32 } });
    const onDone = vi.fn();
    renderRoute(
      <FormRoute backTo="/production/bom" backLabel="Cutting Standards" code="PR-01" dirty={false}>
        <BomForm form={{ id: 31, revise: true, output_name: "Shirt", size: "M", input_variant_id: 51, metres_per_pc: "1.2", effective_from: "2026-12-07", version_no: 1 }}
          setForm={vi.fn()} onDone={onDone} />
      </FormRoute>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save new version" }));
    expect(await screen.findByText(warning)).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    expect(post).toHaveBeenNthCalledWith(1, "/boms/31/revise", expect.objectContaining({ input_variant_id: 51, confirmed: false }));
    fireEvent.click(screen.getByRole("button", { name: "Continue anyway" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(32));
    expect(post).toHaveBeenNthCalledWith(2, "/boms/31/revise", expect.objectContaining({ input_variant_id: 51, confirmed: true }));
  });

  it("renders size_group & incl. badges, history quick look for all users, and active sizes NativeSelect on TrimBomDialog", async () => {
    get.mockImplementation((path: string) => {
      if (path === "/boms") {
        return Promise.resolve({
          data: [
            {
              id: 31, bom_type: "uniform", output_item_id: 10, output_name: "Shirt", output_sku: "SH-10",
              size: null, size_group: "S–M", school_id: 2, school_name: "GP", input_variant_id: 50,
              fabric_sku: "FAB-50", fabric_name: "Cotton", metres_per_pc: 1.2, wastage_pct: 5, wastage_included: true,
              other_materials: null, version_no: 2, effective_from: "2026-11-01", status: "active",
              created_by_name: "Owner", pattern_id: 12, pattern_code: "SH-01", pattern_name: "Boys Shirt", slabs: [],
            },
          ],
          pagination: { total: 1, page: 1, per_page: 25, total_pages: 1 },
          summary: { counts: { uniform: 1 } },
        });
      }
      if (path === "/boms/31") {
        const bom = {
          id: 31, bom_type: "uniform", output_item_id: 10, output_name: "Shirt", output_sku: "SH-10",
          size: null, size_group: "S–M", school_id: 2, school_name: "GP", input_variant_id: 50,
          fabric_sku: "FAB-50", fabric_name: "Cotton", metres_per_pc: 1.2, wastage_pct: 5, wastage_included: true,
          other_materials: null, version_no: 2, effective_from: "2026-11-01", status: "active", created_by_name: "Owner", slabs: [],
        };
        return Promise.resolve({
          data: { bom, versions: [bom, { ...bom, id: 30, version_no: 1, metres_per_pc: 1.3, effective_from: "2026-10-01", status: "superseded" }] },
        });
      }
      if (path === "/items/10") {
        return Promise.resolve({ data: { variants: [{ id: 101, size: "S", is_active: true }, { id: 102, size: "M", is_active: true }, { id: 103, size: "L", is_active: false }] } });
      }
      return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } });
    });

    const viewPerms: PermissionKey[] = ["production.view"];
    const bomList = render(
      <MemoryRouter initialEntries={["/production/bom"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, permissions: viewPerms, can: (p) => hasPermission(viewPerms, p) }}>
          <Routes><Route path="*" element={<Boms />} /></Routes>
          <DialogHost />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Group S–M")).toBeInTheDocument();
    expect(screen.getByText("with 5% waste")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for Shirt" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Version history" }));
    const history = await screen.findByRole("dialog", { name: "Shirt · Version history" });
    expect(within(history).getByText("v1")).toBeInTheDocument();
    expect(within(history).getByText("v2")).toBeInTheDocument();
    bomList.unmount();

    // Clicking a row opens the same version history, and the Versions tab really switches to every version.
    const again = render(
      <MemoryRouter initialEntries={["/production/bom"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, permissions: viewPerms, can: (p) => hasPermission(viewPerms, p) }}>
          <Routes><Route path="*" element={<Boms />} /></Routes>
          <DialogHost />
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText("Group S–M"));
    expect(await screen.findByRole("dialog", { name: "Shirt · Version history" })).toBeInTheDocument();
    again.unmount();
    const tabs = render(
      <MemoryRouter initialEntries={["/production/bom"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, permissions: viewPerms, can: (p) => hasPermission(viewPerms, p) }}>
          <Routes><Route path="*" element={<Boms />} /></Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    const versionsTab = await screen.findByRole("tab", { name: /^Versions/ });
    fireEvent.mouseDown(versionsTab, { button: 0 });
    fireEvent.click(versionsTab);
    await waitFor(() => expect(versionsTab).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(get).toHaveBeenCalledWith("/boms", expect.objectContaining({ status: "all", type: "all" })));
    get.mockClear();
    const trimsTab = screen.getByRole("tab", { name: /^Trims/ });
    fireEvent.mouseDown(trimsTab, { button: 0 });
    fireEvent.click(trimsTab);
    await waitFor(() => expect(get).toHaveBeenCalledWith("/bom-trims", expect.objectContaining({ status: "active" })));
    tabs.unmount();

    // TrimBomDialog offers a dropdown of the item's active sizes
    renderRoute(
      <TrimBomDialog
        initial={{ id: 42, output_item_id: 10, size: "M", trim_variant_id: 90, trim_name: "Button", qty_per_piece: 4, notes: "" }}
        onClose={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole("combobox", { name: /^Size\b/ }));
    await waitFor(() => {
      expect(screen.getByRole("option", { name: "All sizes" })).toBeInTheDocument();
      expect(screen.getByRole("option", { name: "S" })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: "L" })).not.toBeInTheDocument();
    });
  });

  it("calculates all sizes, reviews and clones the saved sheet, and shows its fabric allowance in print", async () => {
    get.mockImplementation((path: string) => {
      if (path === "/items/10") return Promise.resolve({ data: { variants: [{ id: 101, size: "S", is_active: 1 }, { id: 102, size: "M", is_active: 1 }] } });
      if (path === "/patterns") return Promise.resolve({ data: [{ id: 12, code: "SH-01", name: "Boys Shirt" }] });
      if (path === "/cost-sheets/41") {
        return Promise.resolve({
          data: {
            id: 41, sheet_no: "CS-0041", output_item_id: 10, item_sku: "SH-10", item_name: "Uniform Shirt",
            school_id: null, school_name: null, pattern_id: 12, pattern_code: "SH-01", pattern_name: "Boys Shirt",
            size: "S", version: 1, status: "active", labour_mode: "in_house", batch_qty: 100,
            fabric_cost: 120, trim_cost: 10, job_cost: 40, wage_cost: 40, wastage_pct: 0, wastage_cost: 6, component_wastage: true, inputs_changed: true,
            overhead_pct: 5, overhead_cost: 8.83, other_cost: 0, total_cost: 185.33,
            selling_price: 300, margin_pct: 38.22, margin_amount: 114.67, effective_from: "2026-11-20",
            created_by_name: "Owner", activated_at: "2026-11-20", activated_by_name: "Owner", notes: null,
            lines: [{ id: 1, component: "wages", description: "Stitching", uom: "pc", qty: 1, rate: 40, amount: 40 }],
            previous: null, versions: [{ id: 41, sheet_no: "CS-0041", version: 1, status: "active", total_cost: 185.33, selling_price: 300, margin_pct: 38.22, effective_from: "2026-11-20" }],
          },
        });
      }
      return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 }, summary: { counts: { active: 0 } } });
    });
    post.mockResolvedValue({ data: { id: 42, sheets: [{ id: 42 }] }, message: "Saved" });

    renderRoute(<Costing />);
    expect(await screen.findByText("Garment Costing")).toBeInTheDocument();

    const print = renderRoute(<CostSheetPrint />, "/print/cost-sheets/41", "/print/cost-sheets/:id");
    expect(await screen.findByText("Waste (by fabric):")).toBeInTheDocument();
    const a5 = screen.getByRole("radio", { name: "A5" });
    fireEvent.click(a5);
    expect(a5).toHaveAttribute("aria-checked", "true");
    print.unmount();

    renderRoute(<CalculateCostDialog canSave={true} onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByTestId("pick-item"));
    await screen.findByRole("checkbox", { name: "S" });
    fireEvent.click(screen.getByRole("radio", { name: "In-house wages" }));
    expect(screen.getByText("Auto from stage wage rates")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => {
      const [, body] = post.mock.calls.find(([p]) => p === "/cost-sheets") ?? [];
      expect(body).toBeDefined();
      expect(body).not.toHaveProperty("size");
      expect(body).not.toHaveProperty("sizes");
      expect(body.labour_mode).toBe("in_house");
    });

    renderRoute(<CostSheetDrawer id={41} onClose={vi.fn()} onChanged={vi.fn()} />);
    expect(await screen.findByText(/Cost inputs have changed/)).toBeInTheDocument();
    expect(screen.getByText(/by fabric/)).toBeInTheDocument();
    expect(screen.getByText("First version")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /New version/i }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/cost-sheets/41/clone", {}, expect.objectContaining({ idempotencyKey: expect.any(String) })));
  });

  it("sends school_id and pattern_id when saving a scoped trim line in TrimBomDialog", async () => {
    get.mockResolvedValue({ data: { variants: [{ id: 101, size: "S", is_active: 1 }] } });
    post.mockResolvedValue({ data: { id: 88 }, message: "Trim added" });
    const onDone = vi.fn();

    renderRoute(
      <TrimBomDialog
        initial={{
          output_item_id: 10,
          output_name: "Uniform Shirt",
          trim_variant_id: 90,
          trim_name: "Button",
          trim_sku: "BTN-1",
          qty_per_piece: 4,
        }}
        onClose={vi.fn()}
        onDone={onDone}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Only for one school or pattern/ }));
    fireEvent.click(screen.getByTestId("pick-school"));
    fireEvent.click(screen.getByTestId("pick-pattern"));
    fireEvent.click(screen.getByRole("button", { name: "Add trim" }));

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        "/bom-trims",
        expect.objectContaining({
          output_item_id: 10,
          school_id: 2,
          pattern_id: 12,
          trim_variant_id: 90,
          qty_per_piece: 4,
        }),
      );
      expect(onDone).toHaveBeenCalled();
    });
  });
});
