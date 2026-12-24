import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach } from "vitest";
import { api } from "@/lib/api/admin";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import ProductionPlanFormPage from "./ProductionPlanFormPage";

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: vi.fn((path: string) => Promise.resolve({ data: path === "/planning-formulas" ? { formulas: [] } : [] })),
    post: vi.fn(),
  },
  listFetcher: () => vi.fn().mockResolvedValue({ data: [], pagination: { total: 0, page: 1, per_page: 25, total_pages: 1 } }),
}));

vi.mock("@/lib/workspaceTabs", () => ({ setTabTitle: vi.fn() }));

vi.mock("@/hooks/useScopedFilter", () => ({ useScopedFilter: () => ["7", vi.fn()] as const }));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    stockLocations: [{ id: 1, name: "Karur Warehouse", type: "warehouse" }],
    locations: [],
    schools: [{ id: 7, name: "Green Park Public School" }],
    options: () => [],
    refresh: vi.fn(),
  }),
}));

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, isAuthenticated: true, can: () => true }}>
        <ProductionPlanFormPage />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("New school job card page (QA2-S1)", () => {
  it("takes the season from Student Strength's link", async () => {
    renderAt("/production/plans/new?school_id=7&season=2029-30");
    expect(await screen.findByLabelText(/^Season/)).toHaveValue("2029-30");
  });

  it("keeps its own default when the link has no usable season", async () => {
    renderAt("/production/plans/new?school_id=7&season=next");
    expect((await screen.findByLabelText<HTMLInputElement>(/^Season/)).value).toMatch(/^\d{4}-\d{2}$/);
  });
});

describe("School job card readiness (WN-3)", () => {
  const defaultGet = (path: string) => Promise.resolve({ data: path === "/planning-formulas" ? { formulas: [] } : [] });

  afterEach(() => {
    vi.mocked(api.get).mockImplementation(defaultGet as never);
  });

  function mockReadiness(payload: unknown) {
    vi.mocked(api.get).mockImplementation(((path: string) => {
      if (path === "/production-plans/readiness") {
        return Promise.resolve({ data: payload });
      }
      return defaultGet(path);
    }) as never);
  }

  it("shows warnings, filtered links, and disables create with reason when setups are missing", async () => {
    mockReadiness({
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
    });

    renderAt("/production/plans/new?school_id=7&season=2029-30");
    expect(await screen.findByText("This school has no patterns yet.")).toBeInTheDocument();
    expect(screen.getByText("No student strength for 2029-30.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Add patterns/ })).toHaveAttribute("href", "/production/setup?section=patterns&school_id=7");
    expect(screen.getByRole("link", { name: /Enter strength/ })).toHaveAttribute("href", "/schools/strength?school_id=7&season=2029-30");
    expect(screen.getByRole("button", { name: "Make the job card" })).toBeDisabled();
    expect(screen.getByText("Cannot create: add patterns for this school first.")).toBeInTheDocument();
  });

  it("shows Open pattern link and disables create when a pattern has no sizes", async () => {
    mockReadiness({
      school_id: 7,
      season: "2029-30",
      active_patterns: 1,
      ready_patterns: 0,
      patterns_without_groups: [],
      patterns_without_sizes: [{ id: 12, code: "P1", name: "Junior Shirt" }],
      has_strength: true,
      strength_classes: 1,
      strength_students: 20,
      has_sales: false,
      quota_lines_count: 0,
      can_plan: false,
      missing: ["Pattern 'Junior Shirt' has no sizes."],
      issues: [
        { key: "pattern_sizes_12", message: "Pattern 'Junior Shirt' has no sizes.", action_label: "Open pattern", to: "/production/patterns/12/edit" },
      ],
    });

    renderAt("/production/plans/new?school_id=7&season=2029-30");
    expect(await screen.findByText("Pattern 'Junior Shirt' has no sizes.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open pattern/ })).toHaveAttribute("href", "/production/patterns/12/edit");
    expect(screen.getByRole("button", { name: "Make the job card" })).toBeDisabled();
    expect(screen.getByText("Cannot create: add class groups and sizes to a pattern first.")).toBeInTheDocument();
  });

  it("shows the green Ready line and enables create when everything is set", async () => {
    mockReadiness({
      school_id: 7,
      season: "2029-30",
      active_patterns: 2,
      ready_patterns: 2,
      patterns_without_groups: [],
      patterns_without_sizes: [],
      has_strength: true,
      strength_classes: 3,
      strength_students: 120,
      has_sales: true,
      quota_lines_count: 6,
      can_plan: true,
      missing: [],
      issues: [],
    });

    renderAt("/production/plans/new?school_id=7&season=2029-30");
    expect(await screen.findByText("Ready: 2 patterns, strength for 2029-30 entered.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Make the job card" })).toBeEnabled();
  });

  it("does not show warnings or Ready line while loading", async () => {
    let resolvePending!: (value: { data: unknown }) => void;
    const pending = new Promise<{ data: unknown }>((resolve) => {
      resolvePending = resolve;
    });
    vi.mocked(api.get).mockImplementation(((path: string) => {
      if (path === "/production-plans/readiness") return pending;
      return defaultGet(path);
    }) as never);

    renderAt("/production/plans/new?school_id=7&season=2029-30");
    expect(await screen.findByLabelText(/^Season/)).toHaveValue("2029-30");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(/Ready:/)).not.toBeInTheDocument();

    resolvePending({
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

describe("School job card live preview table (SP-1)", () => {
  const defaultGet = (path: string) =>
    Promise.resolve({
      data: path === "/planning-formulas" ? { formulas: [{ id: 1, name: "Standard", is_default: true, is_active: true }] } : [],
    });

  afterEach(() => {
    vi.mocked(api.get).mockImplementation(defaultGet as never);
    vi.mocked(api.post).mockReset();
  });

  function mockReady(canPlan = true) {
    vi.mocked(api.get).mockImplementation(((path: string) => {
      if (path === "/production-plans/readiness") {
        return Promise.resolve({
          data: {
            school_id: 7,
            season: "2029-30",
            active_patterns: canPlan ? 2 : 0,
            ready_patterns: canPlan ? 2 : 0,
            patterns_without_groups: [],
            patterns_without_sizes: [],
            has_strength: canPlan,
            strength_classes: canPlan ? 3 : 0,
            strength_students: canPlan ? 120 : 0,
            has_sales: false,
            quota_lines_count: canPlan ? 4 : 0,
            can_plan: canPlan,
            missing: canPlan ? [] : ["This school has no patterns yet."],
            issues: canPlan
              ? []
              : [{ key: "no_patterns", message: "This school has no patterns yet.", action_label: "Add patterns", to: "/production/setup?section=patterns&school_id=7" }],
          },
        });
      }
      return defaultGet(path);
    }) as never);
  }

  it("shows the live preview table with editable sets, updates on edit, and sends patterns on save", async () => {
    mockReady(true);
    vi.mocked(api.post).mockImplementation(((path: string, body: Record<string, unknown>) => {
      if (path === "/production-plans/preview") {
        const pats = (body.patterns as { pattern_id: number; sets: number }[] | undefined) ?? [];
        const shirtSets = pats.find((p) => p.pattern_id === 101)?.sets ?? 2;
        const garments = shirtSets * 100;
        const toCut = garments - 20;
        const fabricM = Math.round(toCut * 1.2 * 1000) / 1000;
        return Promise.resolve({
          data: {
            school_id: 7,
            season: "2029-30",
            formula_id: 1,
            agreement_id: null,
            buffer_pct: 10,
            growth_pct: 0,
            extra_qty: 0,
            stock_locations: [{ id: 1, name: "Karur Warehouse" }],
            patterns: [
              {
                pattern_id: 101,
                code: "SH-BOY",
                name: "Boys Shirt",
                item_id: 201,
                item_name: "GP Shirt White",
                sets: shirtSets,
                priority: 1,
                groups_count: 2,
                groups_summary: "Classes 1–4 boys · 5–8 boys",
                students: 100,
                garments,
                in_stock: 20,
                to_cut: toCut,
                fabric_m: fabricM,
                has_cutting_standard: true,
                missing_standard_sizes: [],
                fabrics: [{ fabric_variant_id: 501, label: "White Shirting", required_m: fabricM }],
                cutting_standard_url: "/production/bom/standard?item=201&school=7&pattern=101",
              },
            ],
            lines: [],
            fabrics: [{ fabric_variant_id: 501, label: "White Shirting", sku: "FAB-501", required_m: fabricM }],
            totals: { garments, in_stock: 20, to_cut: toCut, fabric_m: fabricM, missing_standards_count: 0 },
          },
        });
      }
      if (path === "/production-plans") {
        return Promise.resolve({ data: { id: 99 }, message: "Plan SPP-0099 made" });
      }
      return Promise.resolve({ data: {} });
    }) as never);

    renderAt("/production/plans/new?school_id=7&season=2029-30");

    const section = await screen.findByRole("region", { name: "Patterns and what to expect" });
    expect(await within(section).findByText("Boys Shirt")).toBeInTheDocument();
    expect(within(section).getByText("Classes 1–4 boys · 5–8 boys")).toBeInTheDocument();
    expect(within(section).getAllByText("200").length).toBeGreaterThanOrEqual(1);
    expect(within(section).getAllByText("180").length).toBeGreaterThanOrEqual(1);
    expect(within(section).getAllByText("216 m").length).toBeGreaterThanOrEqual(1);

    // Edit sets per student from 2 to 3 -> live preview updates numbers
    const setsInput = within(section).getByRole("textbox", { name: "Sets per student for Boys Shirt" });
    expect(setsInput).toHaveValue("2");
    fireEvent.change(setsInput, { target: { value: "3" } });

    await waitFor(() => {
      expect(within(section).getAllByText("300").length).toBeGreaterThanOrEqual(1);
      expect(within(section).getAllByText("280").length).toBeGreaterThanOrEqual(1);
      expect(within(section).getAllByText("336 m").length).toBeGreaterThanOrEqual(1);
    });

    // Save sends patterns with updated sets: 3
    fireEvent.click(screen.getByRole("button", { name: "Make the job card" }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        "/production-plans",
        expect.objectContaining({
          school_id: 7,
          season: "2029-30",
          patterns: [{ pattern_id: 101, sets: 3, priority: 1 }],
        }),
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      );
    });
  });

  it("shows per-fabric totals and reports missing cutting standards with a link instead of 0", async () => {
    mockReady(true);
    vi.mocked(api.post).mockImplementation(((path: string) => {
      if (path === "/production-plans/preview") {
        return Promise.resolve({
          data: {
            school_id: 7,
            season: "2029-30",
            formula_id: 1,
            agreement_id: null,
            buffer_pct: 10,
            growth_pct: 0,
            extra_qty: 0,
            stock_locations: [{ id: 1, name: "Karur Warehouse" }],
            notes: ["Boys Shirt: no sales last year, so the sizes are split evenly."],
            patterns: [
              {
                pattern_id: 101,
                code: "SH-BOY",
                name: "Boys Shirt",
                item_id: 201,
                item_name: "GP Shirt",
                sets: 2,
                priority: 1,
                groups_count: 1,
                groups_summary: "Classes 1–4 boys",
                students: 50,
                garments: 100,
                in_stock: 10,
                to_cut: 90,
                fabric_m: 108,
                has_cutting_standard: true,
                missing_standard_sizes: [],
                fabrics: [{ fabric_variant_id: 501, label: "White Shirting", required_m: 108 }],
                cutting_standard_url: "/production/bom/standard?item=201&school=7&pattern=101",
              },
              {
                pattern_id: 102,
                code: "PT-BOY",
                name: "Boys Pant",
                item_id: 202,
                item_name: "GP Pant",
                sets: 1,
                priority: 2,
                groups_count: 1,
                groups_summary: "Classes 1–4 boys",
                students: 50,
                garments: 50,
                in_stock: 0,
                to_cut: 50,
                fabric_m: 65,
                has_cutting_standard: true,
                missing_standard_sizes: [],
                fabrics: [{ fabric_variant_id: 502, label: "Grey Suiting", required_m: 65 }],
                cutting_standard_url: "/production/bom/standard?item=202&school=7&pattern=102",
              },
              {
                pattern_id: 103,
                code: "TN-GRL",
                name: "Girls Tunic",
                item_id: 203,
                item_name: "GP Tunic",
                sets: 2,
                priority: 3,
                groups_count: 1,
                groups_summary: "Classes 1–4 girls",
                students: 40,
                garments: 80,
                in_stock: 5,
                to_cut: 75,
                fabric_m: null,
                has_cutting_standard: false,
                missing_standard_sizes: ["24", "26"],
                fabrics: [],
                cutting_standard_url: "/production/bom/standard?item=203&school=7&pattern=103",
              },
            ],
            lines: [],
            fabrics: [
              { fabric_variant_id: 501, label: "White Shirting", sku: "FAB-501", required_m: 108 },
              { fabric_variant_id: 502, label: "Grey Suiting", sku: "FAB-502", required_m: 65 },
            ],
            totals: { garments: 230, in_stock: 15, to_cut: 215, fabric_m: 173, missing_standards_count: 1 },
          },
        });
      }
      return Promise.resolve({ data: {} });
    }) as never);

    renderAt("/production/plans/new?school_id=7&season=2029-30");

    const section = await screen.findByRole("region", { name: "Patterns and what to expect" });
    expect(await within(section).findByText("Girls Tunic")).toBeInTheDocument();
    expect(within(section).getByText("Boys Shirt: no sales last year, so the sizes are split evenly.")).toBeInTheDocument();

    // Missing cutting standard row shows "No cutting standard" + link, NOT "0 m"
    const tunicRow = within(section).getByText("Girls Tunic").closest("tr")!;
    expect(within(tunicRow).getByText("No cutting standard")).toBeInTheDocument();
    expect(within(tunicRow).getByRole("link", { name: "Set standard" })).toHaveAttribute(
      "href",
      "/production/bom/standard?item=203&school=7&pattern=103",
    );
    expect(within(tunicRow).queryByText("0 m")).not.toBeInTheDocument();

    // Footer shows totals and per-fabric breakdown
    const tfoot = section.querySelector("tfoot")!;
    expect(within(tfoot).getByText("230")).toBeInTheDocument();
    expect(within(tfoot).getByText("15")).toBeInTheDocument();
    expect(within(tfoot).getByText("215")).toBeInTheDocument();
    expect(within(tfoot).getByText(/White Shirting:/)).toBeInTheDocument();
    expect(within(tfoot).getByText(/108 m/)).toBeInTheDocument();
    expect(within(tfoot).getByText(/Grey Suiting:/)).toBeInTheDocument();
    expect(within(tfoot).getByText(/65 m/)).toBeInTheDocument();
    expect(within(tfoot).getByText(/\+ 1 without standard/)).toBeInTheDocument();
  });

  it("does not show the preview table or call preview while the school is not ready", async () => {
    mockReady(false);
    renderAt("/production/plans/new?school_id=7&season=2029-30");
    expect(await screen.findByText("This school has no patterns yet.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Patterns and what to expect" })).not.toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalledWith("/production-plans/preview", expect.anything());
  });
});

describe("Uniform coverage panel and sets source on New School Job Card (SJ-3)", () => {
  const defaultGet = (path: string) =>
    Promise.resolve({
      data: path === "/planning-formulas" ? { formulas: [{ id: 1, name: "Standard", is_default: true, is_active: true }] } : [],
    });

  afterEach(() => {
    vi.mocked(api.get).mockImplementation(defaultGet as never);
    vi.mocked(api.post).mockReset();
  });

  it("shows uniform gaps with prefilled Add pattern link, students with nothing planned, and sets source in preview", async () => {
    vi.mocked(api.get).mockImplementation(((path: string) => {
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
            strength_students: 300,
            has_sales: false,
            quota_lines_count: 2,
            can_plan: true,
            missing: [],
            issues: [],
            wearer_missing: [],
            uniform_coverage: {
              has_uniform: true,
              no_uniform_notice: null,
              lines: [
                {
                  id: 1,
                  item_id: 201,
                  item_name: "Boys Shirt",
                  item_sku: "SH-01",
                  classes: ["1", "2", "3", "4", "5", "6", "7", "8"],
                  classes_text: "1–8",
                  gender: "boys",
                  sets_per_student: 2,
                  season: null,
                  season_label: "Always",
                  status: "partial",
                  covered_classes: ["1", "2", "3", "4"],
                  missing_classes: ["5", "6", "7", "8"],
                  missing_students: 50,
                  message: "Boys Shirt: the pattern covers classes 1–4, the uniform says 1–8.",
                  add_pattern_to: "/production/patterns/new?school_id=7&item_id=201&classes=5%E2%80%938&gender=boys&sets=2",
                  pattern_to: "/production/patterns/101/edit",
                },
                {
                  id: 2,
                  item_id: 202,
                  item_name: "Girls' skirt",
                  item_sku: "SK-01",
                  classes: ["6", "7", "8", "9", "10"],
                  classes_text: "6–10",
                  gender: "girls",
                  sets_per_student: 2,
                  season: "2026-27",
                  season_label: "used from 2026-27",
                  status: "missing",
                  covered_classes: [],
                  missing_classes: ["6", "7", "8", "9", "10"],
                  missing_students: 200,
                  message: "Girls' skirt, classes 6–10: no pattern. 200 girls will get no girls' skirt.",
                  add_pattern_to: "/production/patterns/new?school_id=7&item_id=202&classes=6%E2%80%9310&gender=girls&sets=2",
                  pattern_to: null,
                },
              ],
              gaps: [
                {
                  key: "uniform_gap_202",
                  item_id: 202,
                  item_name: "Girls' skirt",
                  classes: ["6", "7", "8", "9", "10"],
                  classes_text: "6–10",
                  gender: "girls",
                  missing_students: 200,
                  message: "Girls' skirt, classes 6–10: no pattern. 200 girls will get no girls' skirt.",
                  action_label: "Add pattern",
                  to: "/production/patterns/new?school_id=7&item_id=202&classes=6%E2%80%9310&gender=girls&sets=2",
                  severity: "warn",
                },
              ],
              partial: [
                {
                  key: "uniform_partial_201",
                  item_id: 201,
                  item_name: "Boys Shirt",
                  covered_classes: ["1", "2", "3", "4"],
                  missing_classes: ["5", "6", "7", "8"],
                  gender: "boys",
                  missing_students: 50,
                  message: "Boys Shirt: the pattern covers classes 1–4, the uniform says 1–8.",
                  action_label: "Add pattern",
                  to: "/production/patterns/new?school_id=7&item_id=201&classes=5%E2%80%938&gender=boys&sets=2",
                  pattern_to: "/production/patterns/101/edit",
                  severity: "warn",
                },
              ],
              student_coverage: [],
              uncovered_students: [
                {
                  key: "uncovered_9_girls",
                  class_label: "9",
                  class_name: "9",
                  gender: "girls",
                  students: 200,
                  message: "Class 9 girls (200 students): nothing is planned.",
                  severity: "warn",
                },
              ],
              covered_count: 0,
              total_count: 2,
              summary: "0 of 2 uniform items covered · 1 class/gender group has nothing planned.",
            },
          },
        });
      }
      return defaultGet(path);
    }) as never);

    vi.mocked(api.post).mockImplementation(((path: string) => {
      if (path === "/production-plans/preview") {
        return Promise.resolve({
          data: {
            school_id: 7,
            season: "2029-30",
            formula_id: 1,
            agreement_id: null,
            buffer_pct: 10,
            growth_pct: 0,
            extra_qty: 0,
            stock_locations: [{ id: 1, name: "Karur Warehouse" }],
            patterns: [
              {
                pattern_id: 101,
                code: "SH-BOY",
                name: "Boys Shirt",
                item_id: 201,
                item_name: "Boys Shirt",
                sets: 2,
                default_sets: 2,
                sets_source: "uniform",
                priority: 1,
                groups_count: 1,
                groups_summary: "Classes 1–4 boys",
                students: 100,
                garments: 200,
                in_stock: 106,
                in_stock_preparation: 20,
                to_cut: 94,
                fabric_m: 112.8,
                has_cutting_standard: true,
                missing_standard_sizes: [],
                fabrics: [{ fabric_variant_id: 501, label: "White Shirting", required_m: 112.8 }],
                cutting_standard_url: "/production/bom/standard?item=201&school=7&pattern=101",
              },
            ],
            fabrics: [{ fabric_variant_id: 501, label: "White Shirting", sku: "FAB-501", required_m: 112.8 }],
            totals: { garments: 200, in_stock: 106, to_cut: 94, fabric_m: 112.8, missing_standards_count: 0 },
          },
        });
      }
      return Promise.resolve({ data: {} });
    }) as never);

    renderAt("/production/plans/new?school_id=7&season=2029-30");

    // Uniform coverage shows gap, partial coverage, prefilled Add pattern link, and uncovered students
    expect(await screen.findByText(/Girls' skirt, classes 6–10: no pattern/)).toBeInTheDocument();
    expect(screen.getByText(/Boys Shirt: the pattern covers classes 1–4, the uniform says 1–8/)).toBeInTheDocument();
    expect(screen.getByText("Class 9 girls (200 students): nothing is planned.")).toBeInTheDocument();

    const addLinks = screen.getAllByRole("link", { name: /Add pattern/ });
    expect(addLinks.some((el) => el.getAttribute("href") === "/production/patterns/new?school_id=7&item_id=202&classes=6%E2%80%9310&gender=girls&sets=2")).toBe(true);

    // Making a plan stays allowed with gaps (warn, not block)
    expect(screen.getByRole("button", { name: "Make the job card" })).toBeEnabled();

    // Preview table shows "2 (uniform)" and "(20 being labelled)"
    const previewSec = await screen.findByRole("region", { name: "Patterns and what to expect" });
    expect(await within(previewSec).findByText("2 (uniform)")).toBeInTheDocument();
    expect(within(previewSec).getByText("(20 being labelled)")).toBeInTheDocument();
  });
});
