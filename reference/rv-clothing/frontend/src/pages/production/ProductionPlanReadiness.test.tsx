import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import ProductionPlanDetail from "./ProductionPlanDetail";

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

const PERMS: PermissionKey[] = ["production.view", "production.plan"];

function emptyPlan(overrides: Record<string, unknown> = {}) {
  return {
    id: 15,
    plan_no: "SPP-0015",
    school_id: 7,
    school_name: "Green Park School",
    season: "2029-30",
    title: "2029-30 Plan",
    status: "draft",
    revision: 0,
    version: 1,
    agreement_id: null,
    agreement_no: null,
    formula_id: 1,
    formula_name: "Standard",
    formula_expr: "students * sets",
    buffer_pct: 5,
    growth_pct: 0,
    extra_qty: 0,
    approval_id: null,
    submitted_by: null,
    batch_id: null,
    stock_location_ids: [1],
    totals: {
      students: 0,
      working: 0,
      approved: 0,
      from_stock: 0,
      to_make: 0,
      released: 0,
      completed: 0,
      fabric_required: 0,
      fabric_to_purchase: 0,
    },
    steps: [
      { key: "prepare", label: "Prepare quota", state: "active", note: "" },
    ],
    warnings: ["No student strength is entered for 2029-30 yet."],
    lines: [],
    fabrics: [],
    trims: [],
    patterns: [],
    work_orders: [],
    history: [],
    revisions: [],
    readiness: null,
    ...overrides,
  };
}

function mount() {
  return render(
    <MemoryRouter initialEntries={["/production/plans/15"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, permissions: PERMS, can: (p) => hasPermission(PERMS, p) }}>
        <Routes>
          <Route path="/production/plans/:id" element={<ProductionPlanDetail />} />
        </Routes>
        <DialogHost />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("ProductionPlanDetail empty-quota readiness (WN-3)", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiPost.mockResolvedValue({ data: {}, message: "Done" });
  });

  it("shows missing setup warnings, filtered links, and Work out again button on an empty-quota plan", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/production-plans/15") return Promise.resolve({ data: emptyPlan() });
      if (path === "/production-plans/readiness") {
        return Promise.resolve({
          data: {
            school_id: 7,
            season: "2029-30",
            active_patterns: 0,
            ready_patterns: 0,
            patterns_without_groups: [],
            patterns_without_sizes: [],
            has_strength: false,
            strength_classes: 0,
            strength_students: 0,
            has_sales: false,
            quota_lines_count: 0,
            can_plan: false,
            missing: ["This school has no patterns yet.", "No student strength for 2029-30."],
            issues: [
              { key: "no_patterns", message: "This school has no patterns yet.", action_label: "Add patterns", to: "/production/setup?section=patterns&school_id=7" },
              { key: "no_strength", message: "No student strength for 2029-30.", action_label: "Enter strength", to: "/schools/strength?school_id=7&season=2029-30" },
            ],
          },
        });
      }
      if (path === "/planning-formulas") return Promise.resolve({ data: { formulas: [] } });
      return Promise.resolve({ data: [] });
    });

    mount();

    expect(await screen.findByText("This school has no patterns yet.")).toBeInTheDocument();
    expect(screen.getByText("No student strength for 2029-30.")).toBeInTheDocument();
    expect(screen.queryByText("No student strength is entered for 2029-30 yet.")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Add patterns/ })).toHaveAttribute("href", "/production/setup?section=patterns&school_id=7");
    expect(screen.getByRole("link", { name: /Enter strength/ })).toHaveAttribute("href", "/schools/strength?school_id=7&season=2029-30");

    const notice = screen.getByRole("status");
    const recalcBtn = within(notice).getByRole("button", { name: /Work out again/ });
    fireEvent.click(recalcBtn);
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith("/production-plans/15/calculate", {}, undefined);
    });
  });

  it("shows green Ready prompt when inputs are fixed and quota only needs recalculation", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/production-plans/15") return Promise.resolve({ data: emptyPlan({ warnings: [] }) });
      if (path === "/production-plans/readiness") {
        return Promise.resolve({
          data: {
            school_id: 7,
            season: "2029-30",
            active_patterns: 1,
            ready_patterns: 1,
            patterns_without_groups: [],
            patterns_without_sizes: [],
            has_strength: true,
            strength_classes: 2,
            strength_students: 60,
            has_sales: true,
            quota_lines_count: 4,
            can_plan: true,
            missing: [],
            issues: [],
          },
        });
      }
      return Promise.resolve({ data: path === "/planning-formulas" ? { formulas: [] } : [] });
    });

    mount();
    expect(await screen.findByText("Inputs are ready — click Work out again to build the quota.")).toBeInTheDocument();
    expect(within(screen.getByRole("status")).getByRole("button", { name: /Work out again/ })).toBeEnabled();
  });

  it("does not flash warnings or Ready text while readiness is loading", async () => {
    let resolveReadiness!: (v: { data: unknown }) => void;
    const pending = new Promise<{ data: unknown }>((resolve) => {
      resolveReadiness = resolve;
    });
    apiGet.mockImplementation((path: string) => {
      if (path === "/production-plans/15") return Promise.resolve({ data: emptyPlan({ warnings: [] }) });
      if (path === "/production-plans/readiness") return pending;
      return Promise.resolve({ data: path === "/planning-formulas" ? { formulas: [] } : [] });
    });

    mount();
    expect(await screen.findByRole("heading", { name: "SPP-0015" })).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(/Inputs are ready/)).not.toBeInTheDocument();

    resolveReadiness({
      data: {
        school_id: 7,
        season: "2029-30",
        active_patterns: 0,
        ready_patterns: 0,
        patterns_without_groups: [],
        patterns_without_sizes: [],
        has_strength: false,
        strength_classes: 0,
        strength_students: 0,
        has_sales: false,
        quota_lines_count: 0,
        can_plan: false,
        missing: ["This school has no patterns yet."],
        issues: [{ key: "no_patterns", message: "This school has no patterns yet.", action_label: "Add patterns", to: "/production/setup?section=patterns&school_id=7" }],
      },
    });
    expect(await screen.findByText("This school has no patterns yet.")).toBeInTheDocument();
  });
});
