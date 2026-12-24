import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { DialogHost } from "@/components/erp/DialogHost";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { scopeUser } from "@/test/scopeFixtures";
import ProductionPlanDetail from "./ProductionPlanDetail";
import type { PlanDetail } from "./planTypes";

const get = vi.fn();
const post = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
  },
  listFetcher: (path: string) => (params: object) => get(path, params),
}));

vi.mock("@/lib/workspaceTabs", () => ({ setTabTitle: vi.fn() }));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    stockLocations: [
      { id: 1, name: "Karur Warehouse", type: "warehouse" },
      { id: 10, name: "Unit 1 — Stitching", type: "unit" },
      { id: 11, name: "Unit 2 — Tailoring", type: "unit" },
    ],
    locations: [],
    refresh: vi.fn(),
  }),
}));

vi.mock("@/components/erp/Pickers", () => ({
  PartyPicker: ({
    value,
    onChange,
    disabled,
    selectedLabel,
  }: {
    value: number | null;
    onChange: (p: { id: number; name: string } | null) => void;
    disabled?: boolean;
    selectedLabel?: string;
  }) => (
    <select
      aria-label="Supplier"
      disabled={disabled}
      value={value ?? ""}
      onChange={(e) => {
        const id = e.target.value ? Number(e.target.value) : null;
        const name = e.target.options[e.target.selectedIndex]?.text ?? "";
        onChange(id ? { id, name } : null);
      }}
    >
      <option value="">Choose supplier…</option>
      {value && selectedLabel && ![1, 2].includes(value) && <option value={value}>{selectedLabel}</option>}
      <option value="1">Sri Murugan Mills</option>
      <option value="2">Coimbatore Trims</option>
    </select>
  ),
  LocationSelect: ({
    value,
    onChange,
    types,
    "aria-label": ariaLabel,
  }: {
    value: number | null;
    onChange: (n: number | null) => void;
    types?: string[];
    "aria-label"?: string;
  }) => (
    <select
      aria-label={ariaLabel ?? `Location ${types?.join("/") ?? ""}`}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
    >
      <option value="">Choose unit…</option>
      <option value="1">Karur Warehouse</option>
      <option value="10">Unit 1 — Stitching</option>
      <option value="11">Unit 2 — Tailoring</option>
    </select>
  ),
}));

const perms: PermissionKey[] = ["production.view", "production.plan", "production.manage"];

function makePlan(overrides: Partial<PlanDetail> = {}): PlanDetail {
  return {
    id: 5,
    plan_no: "SPP-0005",
    school_id: 2,
    school_name: "Green Park Public School",
    school_code: "GPPS",
    season: "2027-28",
    title: "Annual Uniforms",
    agreement_id: null,
    agreement_no: null,
    formula_id: 1,
    formula_name: "Standard Quota",
    formula_expression: "students * sets * share",
    buffer_pct: 0,
    growth_pct: 0,
    extra_qty: 0,
    history_season: "2026-27",
    history_from: null,
    history_to: null,
    stock_locations: [{ id: 1, name: "Karur Warehouse" }],
    stock_location_ids: [1],
    status: "approved",
    revision: 1,
    revision_reason: null,
    approval_id: null,
    submitted_by: 1,
    submitted_by_name: "Planner",
    submitted_at: "2026-11-18 10:00:00",
    approved_by_name: "Owner",
    approved_at: "2026-11-18 11:00:00",
    reject_note: null,
    batch_id: 1,
    batch_no: "PB-0001",
    close_note: null,
    notes: null,
    version: 1,
    created_by: 1,
    created_by_name: "Planner",
    created_at: "2026-11-18 09:00:00",
    calculated_at: "2026-11-18 09:05:00",
    release_ready: { pieces: 1230, source_location_id: 1, source_name: "Karur Warehouse" },
    patterns: [
      { id: 1, pattern_id: 101, code: "SH-BOY", name: "Boys Shirt", item_id: 201, item_name: "Boys Shirt", sets: 2, buffer_pct: null, growth_pct: null, extra_qty: null, priority: 1, groups_count: 2 },
      { id: 2, pattern_id: 102, code: "PT-BOY", name: "Boys Pant", item_id: 202, item_name: "Boys Pant", sets: 2, buffer_pct: null, growth_pct: null, extra_qty: null, priority: 2, groups_count: 1 },
    ],
    lines: [
      {
        id: 1001, pattern_id: 101, pattern_code: "SH-BOY", pattern_name: "Boys Shirt", group_id: 301, group_label: "Class 1–4", gender: "boys",
        item_id: 201, variant_id: 401, size: "24", students: 100, last_year: 0, share: 0.5, calc: null,
        proposed_qty: 400, adjusted_qty: null, adjust_reason: null, working_qty: 400, approved_qty: 400,
        stock_available: 0, stock_allocated: 0, surplus: 0, to_make: 400,
        fabric_variant_id: 501, metres_per_pc: 1.2, required_m: 480,
        released_qty: 0, completed_qty: 0, pending_release: 400, in_production: 0,
      },
      {
        id: 1002, pattern_id: 101, pattern_code: "SH-BOY", pattern_name: "Boys Shirt", group_id: 302, group_label: "5–8", gender: "boys",
        item_id: 201, variant_id: 402, size: "28", students: 100, last_year: 0, share: 0.5, calc: null,
        proposed_qty: 430, adjusted_qty: null, adjust_reason: null, working_qty: 430, approved_qty: 430,
        stock_available: 0, stock_allocated: 0, surplus: 0, to_make: 430,
        fabric_variant_id: 501, metres_per_pc: 1.4, required_m: 602,
        released_qty: 0, completed_qty: 0, pending_release: 430, in_production: 0,
      },
      {
        id: 1003, pattern_id: 102, pattern_code: "PT-BOY", pattern_name: "Boys Pant", group_id: 303, group_label: "Class 1–8", gender: "boys",
        item_id: 202, variant_id: 403, size: "30", students: 200, last_year: 0, share: 1, calc: null,
        proposed_qty: 400, adjusted_qty: null, adjust_reason: null, working_qty: 400, approved_qty: 400,
        stock_available: 0, stock_allocated: 0, surplus: 0, to_make: 400,
        fabric_variant_id: 502, metres_per_pc: 1.3, required_m: 520,
        released_qty: 0, completed_qty: 0, pending_release: 400, in_production: 0,
      },
    ],
    fabrics: [
      {
        id: 1, fabric_variant_id: 501, label: "Blue Check", sku: "FAB-501",
        required_m: 1082, released_m: 0, pending_m: 1082, held_m: 1082,
        holds: [{ location_id: 1, location_name: "Karur Warehouse", metres: 1082 }],
        reserved_m: 0, issued_m: 0, on_order_m: 0, received_m: 0, to_purchase_m: 0, free_unheld_m: 0,
        supplier_id: null, supplier_name: null, rate: null, po_location_id: null, po_location_name: null, expected_date: null,
        pos: [], other_open_pos: [],
      },
    ],
    warnings: [],
    work_orders: [
      {
        id: 80, wo_no: "WO-0080", status: "cancelled", current_stage: "cutting",
        planned_pcs: 50, planned_metres: 60, good_pcs: 0, fabric_reserved: 0,
        start_date: "2026-11-10", due_date: "2026-12-10", expected_return_date: "2026-12-10",
        pattern_id: 101, pattern_name: "Boys Shirt", unit_location_id: 11, unit_name: "Unit 2 — Tailoring",
        sizes: [{ variant_id: 401, size: "24", planned_qty: 50, good_qty: 0 }],
      },
      {
        id: 79, wo_no: "WO-0079", status: "released", current_stage: "cutting",
        planned_pcs: 100, planned_metres: 128, good_pcs: 20, fabric_reserved: 128,
        start_date: "2026-11-09", due_date: "2026-12-09", expected_return_date: "2026-12-09",
        pattern_id: 101, pattern_name: "Boys Shirt", unit_location_id: 10, unit_name: "Unit 1 — Stitching",
        sizes: [
          { variant_id: 401, size: "24", planned_qty: 40, good_qty: 10 },
          { variant_id: 402, size: "28", planned_qty: 60, good_qty: 10 },
        ],
      },
    ],
    revisions: [],
    approval: null,
    strength: { rows: [], totals: { boys: 200, girls: 0, students: 200 } },
    totals: {
      students: 200, last_year: 0, proposed: 1230, working: 1230, approved: 1230,
      from_stock: 0, surplus: 0, to_make: 1230, released: 100, completed: 20,
      pending_release: 1230, in_production: 80,
      fabric_required: 1602, fabric_held: 1602, fabric_on_order: 0, fabric_received: 0,
      fabric_to_purchase: 0, fabric_reserved: 128, fabric_issued: 0,
    },
    steps: [
      { key: "inputs", label: "Inputs", state: "done", note: "200 students" },
      { key: "release", label: "Release", state: "current", note: "100 of 1,230" },
    ],
    ...overrides,
  };
}

function PoRouteProbe() {
  const loc = useLocation();
  return <div data-testid="po-route">{`${loc.pathname}${loc.search}`}</div>;
}

function mount(
  planData: PlanDetail = makePlan(),
  auth?: { role?: "owner" | "production"; userId?: number; permissions?: PermissionKey[] },
) {
  get.mockImplementation((path: string) => {
    if (path === "/production-plans/5") return Promise.resolve({ data: planData });
    if (path === "/production-plans/5/release-suggestion") {
      return Promise.resolve({
        data: {
          source_location_id: 1,
          lines: [
            { plan_line_id: 1001, pattern_id: 101, pending: 400, suggested: 400, limited_by: null, metres_per_pc: 1.2, fabric_variant_id: 501 },
            { plan_line_id: 1002, pattern_id: 101, pending: 430, suggested: 430, limited_by: null, metres_per_pc: 1.4, fabric_variant_id: 501 },
            { plan_line_id: 1003, pattern_id: 102, pending: 400, suggested: 400, limited_by: "fabric", metres_per_pc: 1.3, fabric_variant_id: 502 },
          ],
        },
      });
    }
    return Promise.resolve({ data: [] });
  });
  post.mockResolvedValue({ data: planData, message: "Released 1,230 pieces on WO-0081, WO-0082" });

  const activePerms = auth?.permissions ?? perms;
  const authUser = { ...scopeUser, user_id: auth?.userId ?? 1, role: auth?.role ?? "owner", permissions: activePerms };
  return render(
    <MemoryRouter initialEntries={["/production/plans/5"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, user: authUser, role: authUser.role, permissions: activePerms, can: (p) => hasPermission(activePerms, p) }}>
        <Routes>
          <Route path="/production/plans/:id" element={<ProductionPlanDetail />} />
          <Route path="/purchase/orders/:id" element={<PoRouteProbe />} />
        </Routes>
        <DialogHost />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("ProductionPlanDetail — Create work cards by garment", () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
  });

  it("lists garments with a unit each, defaults from the last non-cancelled card and fallback, shows footer count, Apply this unit to all, Adjust quantities, and posts unit_by_pattern", async () => {
    mount();

    // Main button in header and next-step banner is "Create work cards"
    const buttons = await screen.findAllByRole("button", { name: /Create work cards/i });
    expect(buttons.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(buttons[0]);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Create work cards · SPP-0005")).toBeInTheDocument();

    // Lists garments with class groups and pre-filled quantities
    expect(within(dialog).getByText("Boys Shirt")).toBeInTheDocument();
    expect(within(dialog).getByText("Class 1–4, 5–8")).toBeInTheDocument();
    expect(within(dialog).getByText("Boys Pant")).toBeInTheDocument();
    expect(within(dialog).getByText("Class 1–8")).toBeInTheDocument();

    // Wait for suggestion quantities to populate: 2 garments -> 2 work cards, 400 + 430 + 400 = 1,230 pieces
    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: "Create 2 work cards · 1,230 pieces" })).toBeEnabled();
    });
    // the footer note and the submit button both say it
    expect(within(dialog).getAllByText(/2 work cards · 1,230 pieces/).length).toBeGreaterThanOrEqual(2);

    // Default unit per garment:
    // Boys Shirt last non-cancelled card is WO-0079 (Unit 1 = 10, ignoring cancelled WO-0080 at Unit 2 = 11).
    // Boys Pant has no card yet, so it falls back to the unit most used by the plan's other garments (Unit 1 = 10).
    const shirtUnit = within(dialog).getByLabelText("Unit for Boys Shirt") as HTMLSelectElement;
    const pantUnit = within(dialog).getByLabelText("Unit for Boys Pant") as HTMLSelectElement;
    expect(shirtUnit.value).toBe("10");
    expect(pantUnit.value).toBe("10");

    // Change Boys Shirt unit to Unit 2 (11), leaving Boys Pant at Unit 1 (10)
    fireEvent.change(shirtUnit, { target: { value: "11" } });
    expect(shirtUnit.value).toBe("11");
    expect(pantUnit.value).toBe("10");

    // "Apply this unit to all" applies the chosen unit (11) to all garments
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply this unit to all" }));
    expect(shirtUnit.value).toBe("11");
    expect(pantUnit.value).toBe("11");

    // Now set Boys Pant back to Unit 1 (10) so we verify per-garment unit_by_pattern in the posted body
    fireEvent.change(pantUnit, { target: { value: "10" } });

    // "Adjust quantities" opens the line-by-line steppers table
    fireEvent.click(within(dialog).getByRole("button", { name: "Adjust quantities" }));
    expect(within(dialog).getByText("Still to release")).toBeInTheDocument();
    expect(within(dialog).getByText("Limited by")).toBeInTheDocument();

    const pantStepper = within(dialog).getByRole("textbox", { name: /Release Boys Pant size 30/i });
    fireEvent.change(pantStepper, { target: { value: "300" } });

    // Footer count updates to 1,130 pieces
    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: "Create 2 work cards · 1,130 pieces" })).toBeEnabled();
    });

    // Submit and confirm
    fireEvent.click(within(dialog).getByRole("button", { name: "Create 2 work cards · 1,130 pieces" }));
    const confirmDlg = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirmDlg).getByRole("button", { name: "Create 2 work cards · 1,130 pieces" }));

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        "/production-plans/5/release",
        expect.objectContaining({
          unit_location_id: 11,
          unit_by_pattern: { "101": 11, "102": 10 },
          source_location_id: 1,
          receipt_location_id: 1,
          lines: [
            { plan_line_id: 1001, qty: 400 },
            { plan_line_id: 1002, qty: 430 },
            { plan_line_id: 1003, qty: 300 },
          ],
        }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      );
    });
  });

  it("shows work cards grouped by garment with all sizes and pieces per size on the Work cards tab", async () => {
    mount();
    const workCardsTab = await screen.findByRole("tab", { name: /Work cards/i });
    fireEvent.mouseDown(workCardsTab); // a tab opens on mouse-down
    fireEvent.click(workCardsTab);

    // WO-0079 is linked twice on the page (next-step banner → the card, and this tab → the card in the list)
    await waitFor(() => {
      const tabLink = screen.getAllByRole("link", { name: "WO-0079" }).find((a) => a.getAttribute("href") === "/production/work-orders/79");
      expect(tabLink).toBeDefined();
    });
    expect(screen.getByText(/40 \(10 made\)/)).toBeInTheDocument();
    expect(screen.getByText(/60 \(10 made\)/)).toBeInTheDocument();
  });

  it("renders GA1-16..20 improvements: school link with season, revisions compare v1 vs latest, trims, costs tab gated on costing.view, tracking stages, and per-pattern job rates", async () => {
    const richPlan = makePlan({
      agreement_id: 9,
      agreement_no: "AGR-2027-01",
      lines: makePlan().lines.map((l, idx) =>
        idx === 0
          ? {
              ...l,
              rejected_qty: 2,
              rework_pending_qty: 3,
              stage_progress: { cutting: 100, stitching: 80, finishing: 40, qc: 20, packed: 10 },
            }
          : l,
      ),
      work_orders: makePlan().work_orders.map((w, idx) =>
        idx === 1 ? { ...w, is_overdue: true, work_type: "job_work", job_rate: 72 } : w,
      ),
      trims: [
        {
          variant_id: 801,
          label: "White Button",
          sku: "TRM-801",
          uom: "pc",
          required_qty: 1000,
          pending_qty: 900,
          free_warehouse_qty: 200,
          reserved_qty: 0,
          issued_qty: 0,
          on_order_qty: 100,
          on_requisition_qty: 50,
          submitted_req_qty: 0,
          draft_po_qty: 0,
          short_qty: 550,
          short_now_qty: 700,
        },
      ],
      revisions: [
        {
          id: 2,
          revision: 2,
          reason: "Mid-term intake",
          total_qty: 1260,
          approved_at: "2026-11-20 12:00:00",
          approved_by_name: "Owner",
          created_by_name: "Planner",
          inputs: { formula: { name: "Standard Quota", expression: "students * sets" }, buffer_pct: 5, growth_pct: 0 },
          lines: [{ id: 1001, pattern: "Boys Shirt", group: "Class 1–4", gender: "boys", variant_id: 401, size: "24", students: 100, last_year: 0, proposed: 400, adjusted: 430, reason: "Admissions", approved: 430, stock: 0, to_make: 430, metres: 516 }],
        },
        {
          id: 1,
          revision: 1,
          reason: null,
          total_qty: 1230,
          approved_at: "2026-11-18 11:00:00",
          approved_by_name: "Owner",
          created_by_name: "Planner",
          inputs: { formula: { name: "Standard Quota", expression: "students * sets" }, buffer_pct: 0, growth_pct: 0 },
          lines: [{ id: 1001, pattern: "Boys Shirt", group: "Class 1–4", gender: "boys", variant_id: 401, size: "24", students: 100, last_year: 0, proposed: 400, adjusted: null, reason: null, approved: 400, stock: 0, to_make: 400, metres: 480 }],
        },
      ],
      cost_summary: {
        scoped: false,
        scoped_out_work_orders: 0,
        planned: { to_make_cost: 123000, quota_cost: 123000, priced_to_make_pcs: 1230, unpriced_to_make_pcs: 0, total_quota_pcs: 1230 },
        po_spend: { committed: 50000, received: 25000 },
        actual: { fabric_cost: 12000, trim_cost: 1000, consumed_trim_cost: 900, job_cost: 7200, wage_cost: 0, overhead_cost: 0, other_cost: 0, committed_total_cost: 20200, actual_total_cost: 20100, material_wip_cost: 0, good_pcs: 20, cost_per_good_piece: 1005, standard_total: 2500, variance_amount: null, actual_variance_amount: null },
        agreement: { agreement_id: 9, estimated_revenue: 300000, covered_quota_pcs: 1230, projected_margin: 177000, projected_margin_pct: 59 },
        by_garment: [],
      },
    });

    get.mockImplementation((path: string) => {
      if (path === "/production-plans/5") return Promise.resolve({ data: richPlan });
      if (path === "/production-plans/5/release-suggestion") {
        return Promise.resolve({
          data: {
            source_location_id: 1,
            units: [
              { id: 10, name: "Unit 1 — Stitching", party_id: 90, work_type: "job_work" },
              { id: 11, name: "Unit 2 — Tailoring", party_id: null, work_type: "in_house" },
            ],
            job_rate_by_pattern: { "101": 75, "102": 90 },
            lines: [
              { plan_line_id: 1001, pattern_id: 101, pending: 400, suggested: 400, limited_by: null, metres_per_pc: 1.2, fabric_variant_id: 501 },
              { plan_line_id: 1003, pattern_id: 102, pending: 400, suggested: 250, limited_by: "fabric", limited_detail: "Limited by fabric (325 m free vs 520 m needed)", metres_per_pc: 1.3, fabric_variant_id: 502 },
            ],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    const withCostPerms: PermissionKey[] = [...perms, "costing.view", "purchase.requisition", "purchase.manage"];
    render(
      <MemoryRouter initialEntries={["/production/plans/5"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, permissions: withCostPerms, can: (p) => hasPermission(withCostPerms, p) }}>
          <Routes>
            <Route path="/production/plans/:id" element={<ProductionPlanDetail />} />
          </Routes>
          <DialogHost />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    const schoolLink = await screen.findByRole("link", { name: "Green Park Public School" });
    expect(schoolLink).toHaveAttribute("href", "/schools?school=2&season=2027-28");
    // One menu: Export and the buttons that did not fit are together.
    fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
    expect(screen.getByRole("menuitem", { name: /Export/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Print/i })).toHaveAttribute("href", "/print/production-plans/5");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.getByText(/1 work card is overdue/i)).toBeInTheDocument();

    // Costs tab visible & renders planned/actual/margin
    const costsTab = screen.getByRole("tab", { name: "Costs" });
    fireEvent.mouseDown(costsTab);
    fireEvent.click(costsTab);
    expect(await screen.findByText("Projected agreement margin")).toBeInTheDocument();

    // Fabric & Trims tab
    const fabricTab = screen.getByRole("tab", { name: /Fabric & purchase/i });
    fireEvent.mouseDown(fabricTab);
    fireEvent.click(fabricTab);
    expect(await screen.findByText("Trims needed")).toBeInTheDocument();
    expect(screen.getAllByText("White Button").length).toBeGreaterThanOrEqual(2);

    // Revisions tab compares latest rev 2 vs original rev 1
    const revTab = screen.getByRole("tab", { name: /Revisions/i });
    fireEvent.mouseDown(revTab);
    fireEvent.click(revTab);
    expect(await screen.findByText(/Compare with the original \(revision 1\)/)).toBeInTheDocument();
    expect(screen.getByText("+30")).toBeInTheDocument();

    // ReleaseDialog shows visible limited_detail & switches rate display for in-house unit
    const relBtn = screen.getAllByRole("button", { name: /Create work cards/i })[0];
    fireEvent.click(relBtn);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(within(dialog).getByText(/Limited by fabric \(325 m free vs 520 m needed\)/)).toBeInTheDocument();
    });
    const shirtRate = within(dialog).getByRole("textbox", { name: "Job-work rate for Boys Shirt" }) as HTMLInputElement;
    expect(shirtRate.value).toBe("75");
    fireEvent.change(within(dialog).getByLabelText("Unit for Boys Pant"), { target: { value: "11" } });
    expect(within(dialog).getByText("In-house (stage wages)")).toBeInTheDocument();
  });

  it("shows top summary across tabs with per-fabric breakdown, Inputs Patterns columns, and Quota per-pattern heading + total (SP-2)", async () => {
    const sp2Plan = makePlan({
      status: "draft",
      revision: 0,
      patterns: [
        {
          id: 1, pattern_id: 101, code: "SH-BOY", name: "Boys Shirt", item_id: 201, item_name: "GP Shirt",
          sets: 2, buffer_pct: null, growth_pct: null, extra_qty: null, priority: 1, groups_count: 2,
          students: 200, garments: 740, in_stock: 60, to_cut: 680, fabric_m: 816, has_cutting_standard: true,
          cutting_standard_url: "/production/bom/standard?item=201&school=2&pattern=101",
        },
        {
          id: 2, pattern_id: 102, code: "PT-BOY", name: "Boys Pant", item_id: 202, item_name: "GP Pant",
          sets: 1.5, buffer_pct: null, growth_pct: null, extra_qty: null, priority: 2, groups_count: 1,
          students: 200, garments: 300, in_stock: 20, to_cut: 280, fabric_m: 364, has_cutting_standard: true,
          cutting_standard_url: "/production/bom/standard?item=202&school=2&pattern=102",
        },
      ],
      lines: [
        {
          id: 1001, pattern_id: 101, pattern_code: "SH-BOY", pattern_name: "Boys Shirt", group_id: 301, group_label: "Class 1–4", gender: "boys",
          item_id: 201, variant_id: 401, size: "24", students: 100, last_year: 0, share: 0.5, calc: null,
          proposed_qty: 340, adjusted_qty: null, adjust_reason: null, working_qty: 340, approved_qty: 0,
          stock_available: 40, stock_allocated: 40, surplus: 0, to_make: 300,
          fabric_variant_id: 501, metres_per_pc: 1.2, required_m: 360,
          released_qty: 0, completed_qty: 0, pending_release: 300, in_production: 0,
        },
        {
          id: 1002, pattern_id: 101, pattern_code: "SH-BOY", pattern_name: "Boys Shirt", group_id: 302, group_label: "5–8", gender: "boys",
          item_id: 201, variant_id: 402, size: "28", students: 100, last_year: 0, share: 0.5, calc: null,
          proposed_qty: 400, adjusted_qty: null, adjust_reason: null, working_qty: 400, approved_qty: 0,
          stock_available: 20, stock_allocated: 20, surplus: 0, to_make: 380,
          fabric_variant_id: 501, metres_per_pc: 1.2, required_m: 456,
          released_qty: 0, completed_qty: 0, pending_release: 380, in_production: 0,
        },
        {
          id: 1003, pattern_id: 102, pattern_code: "PT-BOY", pattern_name: "Boys Pant", group_id: 303, group_label: "Class 1–8", gender: "boys",
          item_id: 202, variant_id: 403, size: "30", students: 200, last_year: 0, share: 1, calc: null,
          proposed_qty: 300, adjusted_qty: null, adjust_reason: null, working_qty: 300, approved_qty: 0,
          stock_available: 20, stock_allocated: 20, surplus: 0, to_make: 280,
          fabric_variant_id: 502, metres_per_pc: 1.3, required_m: 364,
          released_qty: 0, completed_qty: 0, pending_release: 280, in_production: 0,
        },
      ],
      fabrics: [
        {
          id: 1, fabric_variant_id: 501, label: "Blue Check", sku: "FAB-501",
          required_m: 816, released_m: 0, pending_m: 816, held_m: 0, holds: [],
          reserved_m: 0, issued_m: 0, on_order_m: 0, received_m: 0, to_purchase_m: 816, free_unheld_m: 0,
          supplier_id: null, supplier_name: null, rate: null, po_location_id: null, po_location_name: null, expected_date: null,
          pos: [], other_open_pos: [],
        },
        {
          id: 2, fabric_variant_id: 502, label: "Grey Suiting", sku: "FAB-502",
          required_m: 364, released_m: 0, pending_m: 364, held_m: 0, holds: [],
          reserved_m: 0, issued_m: 0, on_order_m: 0, received_m: 0, to_purchase_m: 364, free_unheld_m: 0,
          supplier_id: null, supplier_name: null, rate: null, po_location_id: null, po_location_name: null, expected_date: null,
          pos: [], other_open_pos: [],
        },
      ],
      totals: {
        students: 200, last_year: 0, proposed: 1040, working: 1040, approved: 0,
        from_stock: 80, surplus: 0, to_make: 960, released: 0, completed: 0,
        pending_release: 960, in_production: 0,
        fabric_required: 1180, fabric_held: 0, fabric_on_order: 0, fabric_received: 0,
        fabric_to_purchase: 1180, fabric_reserved: 0, fabric_issued: 0,
      },
    });

    mount(sp2Plan);

    // Top summary shows Garments, In stock, To cut and per-fabric Fabric needed
    const summary = await screen.findByRole("region", { name: "Plan summary" });
    expect(within(summary).getByText("Garments")).toBeInTheDocument();
    expect(within(summary).getByText("1040")).toBeInTheDocument();
    expect(within(summary).getByText("In stock")).toBeInTheDocument();
    expect(within(summary).getByText("80")).toBeInTheDocument();
    expect(within(summary).getByText("To cut")).toBeInTheDocument();
    expect(within(summary).getByText("960")).toBeInTheDocument();
    expect(within(summary).getByText(/Blue Check:/)).toBeInTheDocument();
    expect(within(summary).getByText(/816 m/)).toBeInTheDocument();
    expect(within(summary).getByText(/Grey Suiting:/)).toBeInTheDocument();
    expect(within(summary).getByText(/364 m/)).toBeInTheDocument();

    // Quota tab: per-pattern heading & total row across class groups
    expect(screen.getByText("sets/student 2 · 740 garments · to cut 680")).toBeInTheDocument();
    expect(screen.getByText("740 with changes")).toBeInTheDocument();
    expect(screen.getByText("sets/student 1.5 · 300 garments · to cut 280")).toBeInTheDocument();

    // Inputs tab: summary stays visible and Patterns table shows Students, Sets, Garments, To cut, Fabric (m)
    const inputsTab = screen.getByRole("tab", { name: "Inputs" });
    fireEvent.mouseDown(inputsTab);
    fireEvent.click(inputsTab);
    expect(screen.getByRole("region", { name: "Plan summary" })).toBeInTheDocument();

    const shirtLink = await screen.findByRole("link", { name: "Boys Shirt" });
    const shirtRow = shirtLink.closest("tr")!;
    expect(within(shirtRow).getByText("200")).toBeInTheDocument();
    expect(within(shirtRow).getByText("2")).toBeInTheDocument();
    expect(within(shirtRow).getByText("740")).toBeInTheDocument();
    expect(within(shirtRow).getByText("680")).toBeInTheDocument();
    expect(within(shirtRow).getByText("816 m")).toBeInTheDocument();
  });

  it("OA-4: School Job Card shows Approve for owner on own submitted plan and hides it for non-owner", async () => {
    const ownPending = makePlan({
      status: "pending_approval",
      approval_id: 77,
      submitted_by: 1,
      submitted_by_name: "Test Owner",
      work_orders: [],
      totals: {
        students: 200, last_year: 0, proposed: 1230, working: 1230, approved: 1230,
        from_stock: 0, surplus: 0, to_make: 1230, released: 0, completed: 0,
        pending_release: 1230, in_production: 0, fabric_required: 1602, fabric_held: 0,
        fabric_on_order: 0, fabric_received: 0, fabric_to_purchase: 1602, fabric_reserved: 0, fabric_issued: 0,
      },
      steps: [{ key: "inputs", label: "Inputs", state: "done", note: "200 students" }],
    });

    mount(ownPending, { role: "owner", userId: 1, permissions: ["production.view", "production.plan", "production.approve"] });
    const approveBtns = await screen.findAllByRole("button", { name: /^Approve$/ });
    expect(approveBtns[0]).toBeEnabled();
    expect(screen.getByText(/As the owner, you can approve it yourself\./)).toBeInTheDocument();

    cleanup();
    mount(ownPending, { role: "production", userId: 1, permissions: ["production.view", "production.plan", "production.approve"] });
    expect(await screen.findByText(/Someone else with approval rights decides it\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Approve$/ })).toBeNull();
  });
});

describe("ProductionPlanDetail — What to buy (PB-1..PB-4)", () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
  });

  function makeShortPlan(overrides: Partial<PlanDetail> = {}): PlanDetail {
    return makePlan({
      release_ready: { pieces: 0, source_location_id: null, source_name: null },
      fabrics: [
        {
          id: 11,
          fabric_variant_id: 501,
          label: "Blue Check",
          sku: "FAB-501",
          required_m: 100,
          released_m: 0,
          pending_m: 100,
          held_m: 20,
          holds: [{ location_id: 1, location_name: "Karur Warehouse", metres: 20 }],
          reserved_m: 0,
          issued_m: 0,
          on_requisition_m: 15,
          requisitions: [{ req_line_id: 1, req_id: 70, req_no: "REQ-0070", status: "approved", open_qty: 15, qty: 15 }],
          on_order_m: 10,
          received_m: 0,
          to_purchase_m: 55,
          free_unheld_m: 0,
          supplier_id: 1,
          supplier_name: "Sri Murugan Mills",
          rate: 120,
          po_location_id: 1,
          po_location_name: "Karur Warehouse",
          expected_date: "2026-12-20",
          pos: [{ po_line_id: 1, po_id: 88, po_no: "PO-0088", status: "ordered", expected_date: "2026-12-20", supplier_name: "Sri Murugan Mills", qty: 10, received_qty: 0, rate: 120, open_qty: 10 }],
          other_open_pos: [],
        },
      ],
      trims: [
        {
          variant_id: 801,
          label: "White Button",
          sku: "TRM-801",
          uom: "pc",
          required_qty: 500,
          pending_qty: 500,
          free_warehouse_qty: 100,
          reserved_qty: 0,
          issued_qty: 0,
          on_order_qty: 50,
          on_requisition_qty: 50,
          submitted_req_qty: 0,
          draft_po_qty: 0,
          short_qty: 300,
          short_now_qty: 400,
          pos: [{ po_id: 89, po_no: "PO-0089", status: "ordered", open_qty: 50 }],
          requisitions: [{ req_id: 71, req_no: "REQ-0071", status: "approved", open_qty: 50 }],
        },
      ],
      requisitions: [{ id: 70, req_no: "REQ-0070", status: "approved" }],
      purchase_orders: [{ id: 88, po_no: "PO-0088", status: "ordered" }],
      totals: {
        students: 200, last_year: 0, proposed: 1230, working: 1230, approved: 1230,
        from_stock: 0, surplus: 0, to_make: 1230, released: 0, completed: 0,
        pending_release: 1230, in_production: 0,
        fabric_required: 100, fabric_held: 20, fabric_on_requisition: 15, fabric_on_order: 10, fabric_received: 0,
        fabric_to_purchase: 55, fabric_reserved: 0, fabric_issued: 0, trims_short_count: 1,
      },
      steps: [
        { key: "inputs", label: "Inputs", state: "done", note: "200 students" },
        { key: "purchase", label: "Purchase", state: "current", note: "15 m on req · 10 m on order" },
      ],
      ...overrides,
    });
  }

  const buyPerms: PermissionKey[] = ["production.view", "production.plan", "production.manage", "purchase.requisition", "purchase.manage"];

  it("lists fabric and trims with right columns, links requisitions & POs in table and Purchase step, and opens What to buy from banner", async () => {
    mount(makeShortPlan(), { permissions: buyPerms });

    // Blue banner says "Raise a requisition or make a PO" and button opens What to buy
    const banner = await screen.findByRole("region", { name: "Next step" });
    expect(banner).toHaveTextContent("Raise a requisition or make a PO for 55 m");

    // Pipeline Purchase step lists both REQ-0070 and PO-0088 as links
    const pipeline = screen.getByRole("list", { name: "School job card pipeline details" });
    expect(within(pipeline).getByRole("link", { name: "REQ-0070" })).toHaveAttribute("href", "/purchase/requisitions/70");
    expect(within(pipeline).getByRole("link", { name: "PO-0088" })).toHaveAttribute("href", "/purchase/orders/88");

    // Click banner button -> switches to Fabric & purchase tab and shows What to buy table
    fireEvent.click(within(banner).getByRole("button", { name: "What to buy" }));
    const heading = await screen.findByRole("heading", { name: "What to buy" });
    const panel = heading.closest("[data-panel]") as HTMLElement;
    const table = within(panel).getByRole("table");

    // Right columns
    for (const col of ["Item", "Required", "In hand", "On requisition", "On order", "Short", "To buy"]) {
      expect(within(table).getByRole("columnheader", { name: col })).toBeInTheDocument();
    }

    // Fabric first, then trim
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("Blue Check");
    expect(rows[0]).toHaveTextContent("FAB-501");
    expect(within(rows[0]).getByRole("link", { name: "REQ-0070" })).toHaveAttribute("href", "/purchase/requisitions/70");
    expect(within(rows[0]).getByRole("link", { name: "PO-0088" })).toHaveAttribute("href", "/purchase/orders/88");
    expect(rows[1]).toHaveTextContent("White Button");
    expect(rows[1]).toHaveTextContent("TRM-801");
    expect(within(rows[1]).getByRole("link", { name: "REQ-0071" })).toHaveAttribute("href", "/purchase/requisitions/71");
    expect(within(rows[1]).getByRole("link", { name: "PO-0089" })).toHaveAttribute("href", "/purchase/orders/89");
  });

  it("selects rows, edits To buy, and submits a requisition with plan_id, plan_fabric_id and quantities", async () => {
    mount(makeShortPlan(), { permissions: buyPerms });

    const fabricTab = await screen.findByRole("tab", { name: /Fabric & purchase/i });
    fireEvent.mouseDown(fabricTab);
    fireEvent.click(fabricTab);

    const panel = (await screen.findByRole("heading", { name: "What to buy" })).closest("[data-panel]") as HTMLElement;

    // Select both rows via Select all short
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Select all short" }));

    // Edit fabric To buy quantity from 55 to 42.5
    const fabInput = within(panel).getByRole("textbox", { name: "To buy for Blue Check" });
    fireEvent.change(fabInput, { target: { value: "42.5" } });

    // Open Raise requisition from table toolbar
    const reqBtns = within(panel).getAllByRole("button", { name: /Raise requisition/i });
    fireEvent.click(reqBtns[0]);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Raise requisition · SPP-0005")).toBeInTheDocument();

    post.mockResolvedValueOnce({ data: { id: 99, req_no: "REQ-0099" }, message: "Requisition REQ-0099 sent for approval" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Submit requisition" }));

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        "/requisitions",
        expect.objectContaining({
          plan_id: 5,
          location_id: 1,
          source: "production_plan",
          submit: true,
          lines: [
            expect.objectContaining({ variant_id: 501, plan_fabric_id: 11, qty: 42.5 }),
            expect.objectContaining({ variant_id: 801, qty: 300 }),
          ],
        }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      );
    });
    // Trim line must not have plan_fabric_id
    const sentLines = post.mock.calls[0][1].lines as Record<string, unknown>[];
    expect(sentLines[1].plan_fabric_id).toBeUndefined();
  });

  it("selects rows, warns above short without blocking, and posts mixed fabric + trim PO to /purchase-items", async () => {
    mount(makeShortPlan(), { permissions: buyPerms });

    const fabricTab = await screen.findByRole("tab", { name: /Fabric & purchase/i });
    fireEvent.mouseDown(fabricTab);
    fireEvent.click(fabricTab);

    const panel = (await screen.findByRole("heading", { name: "What to buy" })).closest("[data-panel]") as HTMLElement;
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Select Blue Check" }));
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Select White Button" }));

    const poBtns = within(panel).getAllByRole("button", { name: /Make PO/i });
    fireEvent.click(poBtns[0]);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Make PO · SPP-0005")).toBeInTheDocument();

    // Supplier pre-filled from fabric card (1 = Sri Murugan Mills)
    const supSelect = within(dialog).getByLabelText("Supplier") as HTMLSelectElement;
    expect(supSelect.value).toBe("1");

    // Entering more than Short (65 > 55) warns without disabling submit
    const fabQty = within(dialog).getByRole("textbox", { name: "PO qty for Blue Check" });
    fireEvent.change(fabQty, { target: { value: "65" } });
    expect(within(dialog).getByText(/Ordering above what is short/i)).toBeInTheDocument();

    post.mockResolvedValueOnce({ data: makeShortPlan(), message: "Purchase order PO-0090 created" });
    const createBtn = within(dialog).getByRole("button", { name: "Create PO" });
    expect(createBtn).toBeEnabled();
    fireEvent.click(createBtn);

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        "/production-plans/5/purchase-items",
        expect.objectContaining({
          supplier_id: 1,
          location_id: 1,
          lines: [
            { variant_id: 501, qty: 65, rate: 120 },
            { variant_id: 801, qty: 300, rate: null },
          ],
        }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      );
    });
  });

  it("shows disabled actions with clear reasons when not approved, lacking permission, nothing short, or closed", async () => {
    // 1. Not approved (revision 0)
    mount(makeShortPlan({ status: "draft", revision: 0 }), { permissions: buyPerms });
    let fabricTab = await screen.findByRole("tab", { name: /Fabric & purchase/i });
    fireEvent.mouseDown(fabricTab);
    fireEvent.click(fabricTab);
    let panel = (await screen.findByRole("heading", { name: "What to buy" })).closest("[data-panel]") as HTMLElement;
    expect(within(panel).getByText("Approve the card first.")).toBeInTheDocument();
    expect(within(panel).getAllByRole("button", { name: /Raise requisition/i })[0]).toBeDisabled();
    expect(within(panel).getAllByRole("button", { name: /Make PO/i })[0]).toBeDisabled();

    // 2. No buying permission
    cleanup();
    mount(makeShortPlan(), { permissions: ["production.view"] });
    fabricTab = await screen.findByRole("tab", { name: /Fabric & purchase/i });
    fireEvent.mouseDown(fabricTab);
    fireEvent.click(fabricTab);
    panel = (await screen.findByRole("heading", { name: "What to buy" })).closest("[data-panel]") as HTMLElement;
    expect(within(panel).getByText("You do not have permission to buy.")).toBeInTheDocument();
    expect(within(panel).getAllByRole("button", { name: /Raise requisition/i })[0]).toBeDisabled();
    expect(within(panel).getAllByRole("button", { name: /Make PO/i })[0]).toBeDisabled();

    // 3. Nothing short
    cleanup();
    mount(makePlan({ trims: [] }), { permissions: buyPerms });
    fabricTab = await screen.findByRole("tab", { name: /Fabric & purchase/i });
    fireEvent.mouseDown(fabricTab);
    fireEvent.click(fabricTab);
    panel = (await screen.findByRole("heading", { name: "What to buy" })).closest("[data-panel]") as HTMLElement;
    expect(within(panel).getByText("Nothing is short.")).toBeInTheDocument();
    expect(within(panel).getAllByRole("button", { name: /Raise requisition/i })[0]).toBeDisabled();
    expect(within(panel).getAllByRole("button", { name: /Make PO/i })[0]).toBeDisabled();

    // 4. Closed card
    cleanup();
    mount(makeShortPlan({ status: "closed" }), { permissions: buyPerms });
    fabricTab = await screen.findByRole("tab", { name: /Fabric & purchase/i });
    fireEvent.mouseDown(fabricTab);
    fireEvent.click(fabricTab);
    panel = (await screen.findByRole("heading", { name: "What to buy" })).closest("[data-panel]") as HTMLElement;
    expect(within(panel).getByText("This card is closed.")).toBeInTheDocument();
    expect(within(panel).getAllByRole("button", { name: /Raise requisition/i })[0]).toBeDisabled();
    expect(within(panel).getAllByRole("button", { name: /Make PO/i })[0]).toBeDisabled();
  });

  it("opens Make PO dialog from header Make purchase orders button when a short fabric has no saved supplier", async () => {
    const noSupPlan = makeShortPlan({
      fabrics: [
        {
          ...makeShortPlan().fabrics[0],
          supplier_id: null,
          supplier_name: null,
          rate: null,
        },
      ],
    });
    mount(noSupPlan, { permissions: buyPerms });

    const headerBtn = await screen.findByRole("button", { name: /Make purchase orders/i });
    fireEvent.click(headerBtn);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Make PO · SPP-0005")).toBeInTheDocument();
    expect(within(dialog).getByText("Blue Check")).toBeInTheDocument();
    // Must not have called /purchase directly
    expect(post).not.toHaveBeenCalled();
  });

  it("header Make purchase orders skips pre-confirm and navigates to PO with ?confirm=place and next=", async () => {
    mount(makeShortPlan(), { permissions: buyPerms });
    post.mockResolvedValueOnce({
      data: {
        ...makeShortPlan(),
        pos: [
          { id: 34, po_no: "PO-00034", status: "draft", total: 50068, supplier_name: "Sri Murugan Mills" },
          { id: 35, po_no: "PO-00035", status: "draft", total: 12000, supplier_name: "Coimbatore Trims" },
        ],
      },
      message: "Draft PO-00034, PO-00035 made. Confirm them to place the orders.",
    });

    const headerBtn = await screen.findByRole("button", { name: /Make purchase orders/i });
    fireEvent.click(headerBtn);

    // No pre-confirmation alertdialog on the School Job Card
    expect(screen.queryByRole("alertdialog")).toBeNull();

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        "/production-plans/5/purchase",
        {},
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      );
    });
    expect(await screen.findByTestId("po-route")).toHaveTextContent("/purchase/orders/34?confirm=place&next=35");
  });

  it("Make PO dialog navigates to /purchase/orders/{id}?confirm=place on success", async () => {
    mount(makeShortPlan(), { permissions: buyPerms });

    const fabricTab = await screen.findByRole("tab", { name: /Fabric & purchase/i });
    fireEvent.mouseDown(fabricTab);
    fireEvent.click(fabricTab);

    const panel = (await screen.findByRole("heading", { name: "What to buy" })).closest("[data-panel]") as HTMLElement;
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Select Blue Check" }));
    fireEvent.click(within(panel).getAllByRole("button", { name: /Make PO/i })[0]);

    const dialog = await screen.findByRole("dialog");
    post.mockResolvedValueOnce({
      data: {
        ...makeShortPlan(),
        pos: [{ id: 90, po_no: "PO-00090", status: "draft", total: 6600, supplier_name: "Sri Murugan Mills" }],
      },
      message: "Draft PO-00090 made. Confirm it to place the order.",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create PO" }));

    expect(await screen.findByTestId("po-route")).toHaveTextContent("/purchase/orders/90?confirm=place");
  });

  it("shows draft POs clearly in banner, Purchase step, What to buy, Fabric card, and Trims rows", async () => {
    const draftPlan = makeShortPlan({
      fabrics: [
        {
          ...makeShortPlan().fabrics[0],
          pos: [
            {
              po_line_id: 1,
              po_id: 34,
              po_no: "PO-00034",
              status: "draft",
              expected_date: "2026-12-20",
              supplier_name: "Sri Murugan Mills",
              qty: 55,
              received_qty: 0,
              rate: 120,
              open_qty: 55,
            },
          ],
        },
      ],
      trims: [
        {
          ...makeShortPlan().trims![0],
          pos: [{ po_id: 35, po_no: "PO-00035", status: "draft", open_qty: 100 }],
        },
      ],
      purchase_orders: [
        { id: 34, po_no: "PO-00034", status: "draft" },
        { id: 35, po_no: "PO-00035", status: "draft" },
      ],
    });

    mount(draftPlan, { permissions: buyPerms });

    // Blue next-step banner mentions the drafts waiting and opens with ?confirm=place&next=
    const banner = await screen.findByRole("region", { name: "Next step" });
    expect(banner).toHaveTextContent("Draft PO-00034, PO-00035 waiting for your confirmation");

    // Stepper Purchase step lists drafts with "(draft)"
    const pipeline = screen.getByRole("list", { name: "School job card pipeline details" });
    expect(within(pipeline).getByRole("link", { name: "PO-00034 (draft)" })).toHaveAttribute(
      "href",
      "/purchase/orders/34?confirm=place",
    );
    expect(within(pipeline).getByRole("link", { name: "PO-00035 (draft)" })).toHaveAttribute(
      "href",
      "/purchase/orders/35?confirm=place",
    );

    // Switch to Fabric & purchase tab and verify draft labels + Place it links
    const fabricTab = screen.getByRole("tab", { name: /Fabric & purchase/i });
    fireEvent.mouseDown(fabricTab);
    fireEvent.click(fabricTab);

    const draftBadges = await screen.findAllByText(/draft, not placed/i);
    expect(draftBadges.length).toBeGreaterThanOrEqual(3); // What to buy (fabric + trim), Fabric card, Trims needed
    const placeLinks = screen.getAllByRole("link", { name: "Place it" });
    expect(placeLinks.some((el) => el.getAttribute("href") === "/purchase/orders/34?confirm=place")).toBe(true);
    expect(placeLinks.some((el) => el.getAttribute("href") === "/purchase/orders/35?confirm=place")).toBe(true);

    // Click banner confirm button -> navigates to PO 34 with next=35
    fireEvent.click(within(banner).getByRole("button", { name: "Confirm PO-00034" }));
    expect(await screen.findByTestId("po-route")).toHaveTextContent("/purchase/orders/34?confirm=place&next=35");
  });
});

describe("ProductionPlanDetail — SJ-1, SJ-2, SJ-3 fresh numbers, stock buckets, over-ordered & wearer audit", () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
  });

  it("shows stale banner with no button for non-planners, and auto-recounts with message for planners", async () => {
    const stalePlan = makePlan({
      stock_stale: true,
      stock_fingerprint: "fp-old",
      current_stock_fingerprint: "fp-new",
    });

    // Non-planner (view only): sees stale banner, NO recheck POST, NO Recheck stock button
    mount(stalePlan, { permissions: ["production.view"] });
    expect(await screen.findByText("Stock has changed since the last count.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Recheck stock/i })).not.toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();

    cleanup();
    get.mockReset();
    post.mockReset();

    // Planner (production.plan): auto-calls POST /recheck and shows "Counted again: ..." message
    const freshPlan = makePlan({
      stock_stale: false,
      stock_fingerprint: "fp-new",
      current_stock_fingerprint: "fp-new",
      recheck_summary: "Counted again: 100 more in stock (size 24). Fabric needed 847 → 726 m.",
    });
    let fetched = 0;
    get.mockImplementation((path: string) => {
      if (path === "/production-plans/5") {
        fetched++;
        return Promise.resolve({ data: fetched === 1 ? stalePlan : freshPlan });
      }
      return Promise.resolve({ data: [] });
    });
    post.mockResolvedValue({ data: freshPlan, message: freshPlan.recheck_summary });

    const activePerms: PermissionKey[] = ["production.view", "production.plan"];
    const authUser = { ...scopeUser, user_id: 1, role: "production" as const, permissions: activePerms };
    render(
      <MemoryRouter initialEntries={["/production/plans/5"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider value={{ ...defaultAuthValue, user: authUser, role: "production", permissions: activePerms, can: (p) => hasPermission(activePerms, p) }}>
          <Routes>
            <Route path="/production/plans/:id" element={<ProductionPlanDetail />} />
          </Routes>
          <DialogHost />
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(post).toHaveBeenCalledWith("/production-plans/5/recheck", {});
    });
    expect(await screen.findByText("Counted again: 100 more in stock (size 24). Fabric needed 847 → 726 m.")).toBeInTheDocument();
  });

  it("shows being labelled & QC figures, too-much-ordered warning with links, explain-held text, and wearer audit banner", async () => {
    const richPlan = makePlan({
      wearer_quota_audit: [
        {
          wrong_gender: "girls",
          garment_wearer: "boys",
          extra_students: 470,
          message: "This card counted 470 girls for a boys' garment. Revise it to correct the quota.",
        },
      ],
      totals: {
        ...makePlan().totals,
        from_stock: 106,
        from_stock_preparation: 20,
        quarantine_total: 15,
      },
      lines: [
        {
          ...makePlan().lines[0],
          stock_available: 106,
          stock_allocated: 106,
          stock_preparation: 20,
          stock_quarantine: 15,
          calc: {
            formula: "students * sets * share",
            values: { students: 550, sets: 1, share: 1, last_year: 0, group_last_year: 0, buffer_pct: 0, growth_pct: 0, extra: 0 },
            raw: 550,
            result: 550,
            error: null,
            history: [],
            wearer_note: "boys only: boys' garment",
          },
        },
      ],
      fabrics: [
        {
          id: 1,
          fabric_variant_id: 501,
          label: "Blue Check",
          sku: "FAB-501",
          required_m: 726,
          released_m: 0,
          pending_m: 726,
          held_m: 0,
          holds: [],
          reserved_m: 0,
          issued_m: 0,
          on_requisition_m: 0,
          requisitions: [{ req_id: 12, req_no: "REQ-0012", status: "approved", open_qty: 21 }],
          on_order_m: 826,
          received_m: 0,
          to_purchase_m: 0,
          over_ordered_m: 121,
          free_unheld_m: 0,
          supplier_id: 1,
          supplier_name: "Sri Murugan Mills",
          rate: 100,
          po_location_id: 1,
          po_location_name: "Karur Warehouse",
          expected_date: null,
          pos: [
            { po_line_id: 1, po_id: 40, po_no: "PO-0040", status: "draft", expected_date: "2026-12-20", supplier_name: "Sri Murugan Mills", qty: 200, received_qty: 0, rate: 100, open_qty: 200 },
            { po_line_id: 2, po_id: 41, po_no: "PO-0041", status: "ordered", expected_date: "2026-12-20", supplier_name: "Sri Murugan Mills", qty: 626, received_qty: 0, rate: 100, open_qty: 626 },
          ],
          other_open_pos: [],
        },
        {
          id: 2,
          fabric_variant_id: 502,
          label: "Grey Suiting",
          sku: "FAB-502",
          required_m: 3257.5,
          released_m: 0,
          pending_m: 3257.5,
          held_m: 920,
          holds: [{ location_id: 1, location_name: "Karur Warehouse", metres: 920 }],
          reserved_m: 0,
          issued_m: 0,
          on_requisition_m: 0,
          requisitions: [],
          on_order_m: 0,
          received_m: 0,
          to_purchase_m: 2337.5,
          over_ordered_m: 0,
          free_unheld_m: 0,
          supplier_id: null,
          supplier_name: null,
          rate: null,
          po_location_id: null,
          po_location_name: null,
          expected_date: null,
          pos: [],
          other_open_pos: [],
        },
      ],
    });

    mount(richPlan);

    // Top summary shows "106 (20 being labelled)" and "15 in QC, not counted"
    const summary = await screen.findByRole("region", { name: "Plan summary" });
    expect(summary).toHaveTextContent("106");
    expect(summary).toHaveTextContent("(20 being labelled)");
    expect(summary).toHaveTextContent("15 in QC, not counted");

    // Wearer quota audit banner shows message with Revise button
    expect(screen.getByText("This card counted 470 girls for a boys' garment. Revise it to correct the quota.")).toBeInTheDocument();

    // Switch to Fabric & purchase tab -> too much ordered warning + links AND explain held text
    const fabricTab = screen.getByRole("tab", { name: /Fabric & purchase/i });
    fireEvent.mouseDown(fabricTab);
    fireEvent.click(fabricTab);

    const overNotices = await screen.findAllByText("121 m more is ordered or held than this card now needs.");
    expect(overNotices.length).toBeGreaterThanOrEqual(2); // What to buy row + FabricCard
    expect(screen.getAllByRole("link", { name: /Edit draft PO-0040/ })[0]).toHaveAttribute("href", "/purchase/orders/40/edit");
    expect(screen.getAllByRole("link", { name: /Amend PO-0041/ })[0]).toHaveAttribute("href", "/purchase/orders/41");
    expect(screen.getAllByRole("link", { name: /Open REQ-0012/ })[0]).toHaveAttribute("href", "/purchase/requisitions/12");

    expect(
      screen.getByText(/All 920 m of free fabric in the warehouse is held for this card\. 2337\.5 m more is needed\./),
    ).toBeInTheDocument();

    // Switch to Quota tab and click "How" -> shows "boys only: boys' garment"
    const quotaTab = screen.getByRole("tab", { name: /^Quota$/i });
    fireEvent.mouseDown(quotaTab);
    fireEvent.click(quotaTab);
    fireEvent.click(await screen.findByRole("button", { name: "How" }));
    expect(await screen.findByText("boys only: boys' garment")).toBeInTheDocument();
  });

  it("distinguishes draft, awaiting approval, and usable trim supply in What to buy (AN-14)", async () => {
    const plan = makePlan({
      trims: [
        {
          variant_id: 701,
          label: "White 4-hole Button",
          sku: "TRM-BTN-WHT",
          uom: "pc",
          required_qty: 1000,
          pending_qty: 1000,
          free_warehouse_qty: 100,
          reserved_qty: 0,
          issued_qty: 0,
          on_order_qty: 300,
          pending_approval_po_qty: 150,
          draft_po_qty: 50,
          on_requisition_qty: 100,
          submitted_req_qty: 80,
          draft_req_qty: 40,
          short_qty: 500,
          short_now_qty: 900,
          over_ordered_qty: 0,
          pos: [
            { po_id: 71, po_no: "PO-00071", status: "ordered", open_qty: 300 },
            { po_id: 72, po_no: "PO-00072", status: "pending_approval", open_qty: 150 },
            { po_id: 73, po_no: "PO-00073", status: "draft", open_qty: 50 },
          ],
          requisitions: [
            { req_id: 81, req_no: "REQ-00081", status: "approved", open_qty: 100 },
            { req_id: 82, req_no: "REQ-00082", status: "pending_approval", open_qty: 80 },
            { req_id: 83, req_no: "REQ-00083", status: "draft", open_qty: 40 },
          ],
        },
      ],
    });

    mount(plan);
    const fabricTab = await screen.findByRole("tab", { name: /Fabric & purchase/i });
    fireEvent.mouseDown(fabricTab);
    fireEvent.click(fabricTab);

    const buyHeading = await screen.findByRole("heading", { name: "What to buy" });
    const panel = buyHeading.closest("[data-panel]") as HTMLElement;
    expect(panel).toHaveTextContent("300 pcs");
    expect(panel).toHaveTextContent("150 pcs awaiting approval");
    expect(panel).toHaveTextContent("50 pcs draft");
    expect(panel).toHaveTextContent("100 pcs");
    expect(panel).toHaveTextContent("80 pcs awaiting approval");
    expect(panel).toHaveTextContent("40 pcs draft");
    expect(panel).toHaveTextContent("usable");
  });

  it("shows pattern vs cutting standard fabric mismatch before approval with Fix one link (AN-15)", async () => {
    const plan = makePlan({
      status: "draft",
      revision: 0,
      fabric_mismatches: [
        {
          key: "fabric_mismatch_10_502",
          message: "Pattern 'Boys Shirt' says Blue check, its cutting standard buys White poplin.",
          action_label: "Fix one",
          to: "/production/patterns/10/edit",
          severity: "warn",
        },
      ],
    });
    mount(plan);
    expect(
      await screen.findByText("Pattern 'Boys Shirt' says Blue check, its cutting standard buys White poplin."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Fix one/i })).toHaveAttribute("href", "/production/patterns/10/edit");
  });
});
