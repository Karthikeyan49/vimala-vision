import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { hasPermission } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";
import { JOB_CARD_EXPORT, type JobRow } from "@/pages/jobwork/jobwork";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools },
    loading: false,
    locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active),
    posLocations: scopeLocations.filter((l) => l.pos_enabled && l.is_active),
    schools: scopeSchools,
    options: () => [],
    label: (_: string, v: string) => v,
  }),
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) =>
    apiGetMock(path, { ...fixed, ...params }),
}));

import WorkOrders from "./WorkOrders";
import WorkOrderFormPage from "./WorkOrderFormPage";

const perms = ["production.view", "production.manage"] as const;

const baseRow: JobRow = {
  id: 1,
  wo_no: "WO-00001",
  work_type: "in_house",
  issue_kind: "fabric",
  status: "in_progress",
  priority: "normal",
  due_date: "2026-12-10",
  start_date: "2026-11-10",
  planned_pcs: 120,
  planned_metres: 120,
  variance_status: "none",
  current_stage: "stitching",
  stage_progress: { stage: "cutting", label: "Cutting", done: 118, expected: 120 },
  expected_return_date: "2026-12-10",
  first_issued_on: "2026-11-11",
  pattern_name: null,
  school_id: 1,
  school_name: "Green Park",
  batch_id: null,
  batch_no: null,
  unit_location_id: 3,
  unit_name: "Namakkal Unit 1",
  style_name: "Boys Shirt",
  style_sku: "BS-01",
  so_no: null,
  size_mix: "28 × 60, 30 × 60",
  issued_m: 120,
  issued_sets: 0,
  good_pcs: 0,
  pending_pcs: 120,
  late: false,
  age_days: 10,
  expected_days: 30,
  days_left: 20,
  age_pct: 33,
  overdue: false,
  age_tone: "ok",
};

describe("WorkOrders Stage column progress and CSV export", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    localStorage.clear();
  });

  it("shows stage progress next to the Stage chip when sizes are recorded, and only the chip otherwise", async () => {
    const plainRow: JobRow = {
      ...baseRow,
      id: 2,
      wo_no: "WO-00002",
      current_stage: "cutting",
      stage_progress: null,
    };

    apiGetMock.mockImplementation((path: string) => {
      if (path === "/work-orders") {
        return Promise.resolve({
          data: [baseRow, plainRow],
          pagination: { total: 2, page: 1, per_page: 25, total_pages: 1 },
          summary: { counts: { in_progress: 2 } },
        });
      }
      if (path === "/work-orders/unit-summary") return Promise.resolve({ data: [] });
      return Promise.resolve({ data: [] });
    });

    render(
      <MemoryRouter initialEntries={["/production/work-orders?location_id=2"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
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
            <Routes>
              <Route path="/production/work-orders" element={<WorkOrders />} />
            </Routes>
          </ScopeProvider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("WO-00001")).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledWith("/work-orders", expect.objectContaining({ location_id: "2" }));
    expect(apiGetMock.mock.calls.find(([path]) => path === "/work-orders")?.[1]?.unit_id).toBeUndefined();
    expect(screen.getByText("Cutting 118 / 120")).toBeInTheDocument();

    const row2 = screen.getByText("WO-00002").closest("tr")!;
    expect(row2).toHaveTextContent("Cutting");
    expect(row2).not.toHaveTextContent("Cutting 0 /");
    expect(row2).not.toHaveTextContent("118 / 120");
  });

  it("includes the Stage progress column in JOB_CARD_EXPORT", () => {
    const col = JOB_CARD_EXPORT.columns.find((c) => c.key === "stage_progress");
    expect(col).toBeDefined();
    expect(col?.label).toBe("Stage progress");
    expect(col?.value(baseRow)).toBe("Cutting 118 / 120");
    expect(col?.value({ ...baseRow, stage_progress: null })).toBe("");
  });

  it("QA3-D9: WorkOrderFormPage sends school_id=null (never 0) to /boms/estimate when order has no school", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/items/10") {
        return Promise.resolve({
          data: { item: { item_type: "garment" }, variants: [{ id: 101, size: "30", variant_sku: "SH-30", is_active: true }] },
        });
      }
      if (url === "/work-orders/options") {
        return Promise.resolve({ data: { return_days: 60 } });
      }
      return Promise.resolve({ data: [], meta: { page: 1, total_pages: 1, total: 0, per_page: 25 } });
    });
    apiPostMock.mockResolvedValue({ data: { fabrics: [], missing: [], lines: [] } });

    render(
      <MemoryRouter
        initialEntries={[{
          pathname: "/production/work-orders/new",
          state: {
            prefillWo: {
              item_id: 10,
              item_name: "Wholesale Shirt",
              sales_order_id: 15,
              school_id: 0 as unknown as number,
              lines: [{ variant_id: 101, qty: 10 }],
            },
          },
        }]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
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
            <Routes>
              <Route path="/production/work-orders/new" element={<WorkOrderFormPage />} />
            </Routes>
          </ScopeProvider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        "/boms/estimate",
        expect.objectContaining({ output_item_id: 10, school_id: null, pattern_id: null }),
      );
    }, { timeout: 2000 });
  });

  it("passes selected pattern_id to /boms/estimate when choosing a pattern", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/items/10") {
        return Promise.resolve({
          data: { item: { item_type: "garment" }, variants: [{ id: 101, size: "30", variant_sku: "SH-30", is_active: true }] },
        });
      }
      if (url === "/work-orders/options") {
        return Promise.resolve({ data: { return_days: 60 } });
      }
      if (url === "/patterns") {
        return Promise.resolve({
          data: [{ id: 55, code: "PT-B", name: "Pattern B" }],
          pagination: { total: 1, page: 1, per_page: 30, total_pages: 1 },
        });
      }
      return Promise.resolve({ data: [], meta: { page: 1, total_pages: 1, total: 0, per_page: 25 } });
    });
    apiPostMock.mockResolvedValue({ data: { fabrics: [], missing: [], lines: [] } });

    render(
      <MemoryRouter
        initialEntries={[{
          pathname: "/production/work-orders/new",
          state: {
            prefillWo: {
              item_id: 10,
              item_name: "Uniform Shirt",
              school_id: null,
              lines: [{ variant_id: 101, qty: 5 }],
            },
          },
        }]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true, user: { ...scopeUser, permissions: [...perms] }, permissions: [...perms], can: (req) => hasPermission(perms, req) }}>
          <ScopeProvider>
            <Routes>
              <Route path="/production/work-orders/new" element={<WorkOrderFormPage />} />
            </Routes>
          </ScopeProvider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /More details/ }));
    const patCombobox = await screen.findByRole("combobox", { name: /Pattern/i });
    fireEvent.click(patCombobox);
    fireEvent.click(await screen.findByRole("option", { name: /Pattern B/i }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        "/boms/estimate",
        expect.objectContaining({ output_item_id: 10, pattern_id: 55 }),
      );
    }, { timeout: 2000 });
  });
});
