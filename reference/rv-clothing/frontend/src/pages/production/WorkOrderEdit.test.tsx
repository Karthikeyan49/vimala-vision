import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { RecordRoute } from "@/components/erp/recordSurface";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGet = vi.fn();
const apiPut = vi.fn();
const apiPost = vi.fn();

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools, staff: [{ id: 9, name: "Selvi", is_active: true }] },
    loading: false,
    locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active),
    posLocations: scopeLocations.filter((l) => l.pos_enabled && l.is_active),
    schools: scopeSchools,
    staff: [{ id: 9, name: "Selvi", is_active: true }],
    label: (_: string, v: string) => v,
  }),
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    put: (...args: unknown[]) => apiPut(...args),
    post: (...args: unknown[]) => apiPost(...args),
  },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) =>
    apiGet(path, { ...fixed, ...params }),
}));

vi.mock("@/components/erp/Pickers", () => ({
  ItemPicker: ({ selectedLabel }: { selectedLabel?: string }) => <div>ItemPicker:{selectedLabel ?? ""}</div>,
  LocationSelect: ({ value }: { value: number | null }) => <div>LocationSelect:{value ?? ""}</div>,
  SchoolSelect: ({ value }: { value: number | null }) => <div>SchoolSelect:{value ?? ""}</div>,
  StaffSelect: ({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) => (
    <button type="button" onClick={() => onChange(9)}>StaffSelect:{value ?? "none"}</button>
  ),
  VariantPicker: () => <div>VariantPicker</div>,
}));

vi.mock("@/pages/jobwork/JobPickers", () => ({
  UnitSelect: ({ value }: { value: number | null }) => <div>UnitSelect:{value ?? ""}</div>,
  UnitFilter: () => null,
  CutPiecesPicker: () => null,
  EMPTY_CUT: {},
  cutLines: () => [],
}));

vi.mock("@/pages/jobwork/PatternPicker", () => ({
  PatternPicker: () => <div>PatternPicker</div>,
}));

import WorkOrders from "./WorkOrders";
import WorkOrderEditPage from "./WorkOrderEditPage";
import { JobCardDrawer } from "@/pages/jobwork/JobCardDrawer";

const managePerms: PermissionKey[] = ["production.view", "production.manage"];
const viewOnlyPerms: PermissionKey[] = ["production.view"];

function makeWo(overrides: Record<string, unknown> = {}) {
  return {
    id: 17,
    wo_no: "WO-00017",
    version: 3,
    work_type: "job_work",
    issue_kind: "fabric",
    status: "fabric_issued",
    edit_mode: "details",
    edit_reason: "Material is issued or work has started — garment, sizes, quantities and fabric cannot be changed.",
    priority: "normal",
    unit_location_id: 3,
    unit_name: "Namakkal Unit 1",
    job_worker_name: "Ravi Tailors",
    output_item_id: 10,
    style_name: "Boys Shirt",
    style_sku: "BS-01",
    school_id: 1,
    school_name: "Green Park",
    pattern_id: null,
    pattern_name: null,
    fabric_variant_id: 50,
    fabric_name: "White Poplin",
    fabric_sku: "FAB-WP",
    fabric_source_location_id: 1,
    source_name: "Karur Warehouse",
    receipt_location_id: 1,
    receipt_location_name: "Karur Warehouse",
    start_date: "2026-11-10",
    due_date: "2026-12-10",
    expected_return_date: "2026-12-10",
    buffer_days: 7,
    job_rate: 55,
    job_charge: 0,
    planned_pcs: 40,
    planned_metres: 80,
    metres_per_pc: 2,
    pending_pcs: 40,
    current_stage: "cutting",
    next_stage: "stitching",
    variance_status: "none",
    instructions: "Check collar",
    assigned_staff_id: null,
    assigned_name: null,
    department: "Cutting",
    lines: [{ id: 1, variant_id: 501, size: "30", variant_sku: "BS-30", planned_qty: 40, good_qty: 0, rejected_qty: 0 }],
    stages: [],
    issues: [],
    receipts: [],
    age_days: 5,
    expected_days: 30,
    days_left: 25,
    age_pct: 17,
    overdue: false,
    age_tone: "ok",
    late: false,
    reconciliation: {
      issued_metres: 80,
      used_metres: 0,
      returned_metres: 0,
      scrap_metres: 0,
      remaining_metres: 80,
      good_pcs: 0,
      rejected_pcs: 0,
      actual_m_per_pc: null,
      issued_sets: 0,
      used_sets: 0,
      returned_sets: 0,
      lost_sets: 0,
      remaining_sets: 0,
    },
    ...overrides,
  };
}

function renderWithAuth(ui: React.ReactElement, initialEntry: string, perms: PermissionKey[] = managePerms) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user: { ...scopeUser, permissions: [...perms] },
          permissions: [...perms],
          can: (req) => hasPermission(perms, req),
        }}
      >
        <ScopeProvider>
          {ui}
          <DialogHost />
        </ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("Work card editing UI", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPut.mockReset();
    apiPost.mockReset();
    localStorage.clear();
  });

  it("shows an enabled Edit button on the work card page for released and in-progress cards, disabled with reason for completed/closed/cancelled", async () => {
    apiGet.mockResolvedValue({ data: makeWo({ status: "in_progress", edit_mode: "details" }) });
    const first = renderWithAuth(
      <RecordRoute backTo="/production/work-orders" backLabel="Work Cards" code="PR-02">
        <JobCardDrawer id={17} onClose={() => {}} onChanged={() => {}} />
      </RecordRoute>,
      "/production/work-orders/17",
    );
    const editLink = await screen.findByRole("link", { name: "Edit" });
    expect(editLink).toHaveAttribute("href", "/production/work-orders/17/edit");
    first.unmount();

    apiGet.mockResolvedValue({ data: makeWo({ status: "closed", edit_mode: "none", edit_reason: "Closed work cards cannot be edited." }) });
    const second = renderWithAuth(
      <RecordRoute backTo="/production/work-orders" backLabel="Work Cards" code="PR-02">
        <JobCardDrawer id={17} onClose={() => {}} onChanged={() => {}} />
      </RecordRoute>,
      "/production/work-orders/17",
    );
    const disabledBtn = await screen.findByRole("button", { name: "Edit" });
    expect(disabledBtn).toBeDisabled();
    expect(disabledBtn).toHaveAttribute("title", "Closed work cards cannot be edited.");
    second.unmount();

    // Without production.manage, Edit is hidden
    apiGet.mockResolvedValue({ data: makeWo({ status: "released", edit_mode: "full", edit_reason: null }) });
    renderWithAuth(
      <RecordRoute backTo="/production/work-orders" backLabel="Work Cards" code="PR-02">
        <JobCardDrawer id={17} onClose={() => {}} onChanged={() => {}} />
      </RecordRoute>,
      "/production/work-orders/17",
      viewOnlyPerms,
    );
    await screen.findByRole("heading", { name: "WO-00017" });
    expect(screen.queryByRole("link", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
  });

  it("shows row actions menu with Edit on the Work Cards list for users with production.manage", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/work-orders") {
        return Promise.resolve({
          data: [
            {
              ...makeWo({ id: 1, wo_no: "WO-00001", status: "released", edit_mode: "full", edit_reason: null }),
              issued_m: 0, issued_sets: 0, good_pcs: 0, size_mix: "30 × 40",
            },
            {
              ...makeWo({ id: 2, wo_no: "WO-00002", status: "cancelled", edit_mode: "none", edit_reason: "Cancelled work cards cannot be edited." }),
              issued_m: 0, issued_sets: 0, good_pcs: 0, size_mix: "30 × 40",
            },
          ],
          pagination: { total: 2, page: 1, per_page: 25, total_pages: 1 },
          summary: { counts: {} },
        });
      }
      return Promise.resolve({ data: [] });
    });

    renderWithAuth(
      <Routes>
        <Route path="/production/work-orders" element={<WorkOrders />} />
      </Routes>,
      "/production/work-orders",
    );

    expect(await screen.findByText("WO-00001")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions for WO-00001" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions for WO-00002" })).toBeInTheDocument();
  });

  it("renders read-only garment, sizes, quantities and fabric with reason on fabric_issued edit page and submits only editable details", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/work-orders/17") return Promise.resolve({ data: makeWo() });
      return Promise.resolve({ data: [] });
    });
    apiPut.mockResolvedValue({ data: { id: 17 }, message: "Work card saved" });

    renderWithAuth(
      <Routes>
        <Route path="/production/work-orders/:id/edit" element={<WorkOrderEditPage />} />
        <Route path="/production/work-orders/:id" element={<div>Card detail</div>} />
      </Routes>,
      "/production/work-orders/17/edit",
    );

    expect(await screen.findByText(/garment, sizes, quantities and fabric cannot be changed/i)).toBeInTheDocument();
    expect(screen.getByText("Boys Shirt (BS-01)")).toBeInTheDocument();
    expect(screen.getByText(/White Poplin/)).toBeInTheDocument();
    expect(screen.getByText("40 pcs")).toBeInTheDocument();
    expect(screen.queryByText(/ItemPicker:/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Urgent" }));
    fireEvent.click(screen.getByRole("button", { name: /StaffSelect:/ }));
    fireEvent.change(screen.getByLabelText("Department / team"), { target: { value: "Finishing" } });
    fireEvent.change(screen.getByLabelText("Instructions / notes"), { target: { value: "Deliver Friday" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith(
        "/work-orders/17",
        expect.objectContaining({
          version: 3,
          priority: "urgent",
          assigned_staff_id: 9,
          department: "Finishing",
          instructions: "Deliver Friday",
        }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      ),
    );
    const sentBody = apiPut.mock.calls[0][1] as Record<string, unknown>;
    expect(sentBody).not.toHaveProperty("lines");
    expect(sentBody).not.toHaveProperty("output_item_id");
    expect(sentBody).not.toHaveProperty("job_rate");
  });

  it("blocks editing on completed/closed/cancelled work cards and says why", async () => {
    apiGet.mockResolvedValue({
      data: makeWo({ status: "completed", edit_mode: "none", edit_reason: "Completed work cards cannot be edited." }),
    });

    renderWithAuth(
      <Routes>
        <Route path="/production/work-orders/:id/edit" element={<WorkOrderEditPage />} />
      </Routes>,
      "/production/work-orders/17/edit",
    );

    expect(await screen.findByRole("status")).toHaveTextContent("Completed work cards cannot be edited.");
  });
});
