// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";

const apiGetMock = vi.fn();

vi.mock("@/lib/api/admin", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/admin")>("@/lib/api/admin");
  return {
    ...actual,
    api: {
      ...actual.api,
      get: (...args: unknown[]) => apiGetMock(...args),
    },
  };
});

vi.mock("@/contexts/AuthContext", async () => {
  const actual = await vi.importActual<typeof import("@/contexts/AuthContext")>("@/contexts/AuthContext");
  return {
    ...actual,
    useAuth: () => ({
      ready: true,
      user: {
        user_id: 1,
        name: "Owner",
        email: "owner@rv.local",
        role: "owner",
        roles: ["owner"],
        permissions: ["*"],
        all_locations: true,
        locations: [],
        must_change_password: false,
      },
      can: () => true,
      canAny: () => true,
      login: vi.fn(),
      logout: vi.fn(),
      refreshUser: vi.fn(),
    }),
  };
});

const schools = [
  { id: 5, code: "GP", name: "Green Park Public School", season: "2026-27", party_id: null, is_active: true },
  { id: 8, code: "VV", name: "Vidya Vikas", season: "2027-28", party_id: null, is_active: true },
];

vi.mock("@/contexts/ReferenceDataContext", async () => {
  const actual = await vi.importActual<typeof import("@/contexts/ReferenceDataContext")>("@/contexts/ReferenceDataContext");
  return {
    ...actual,
    useReference: () => ({
      data: { locations: [], schools, options: {} },
      loading: false,
      error: null,
      loadedAt: 1,
      refresh: vi.fn().mockResolvedValue(undefined),
      locations: [],
      locationById: () => undefined,
      stockLocations: [],
      schools,
      schoolById: (id: number | null | undefined) => schools.find((s) => s.id === Number(id)),
      itemCategories: [],
      sizes: [],
      label: (_list: string, v: string | null | undefined) => v ?? "",
      options: () => [],
      business: null,
      policy: null,
    }),
  };
});

import School360 from "./School360";

function LocationProbe() {
  const loc = useLocation();
  return <span data-testid="loc">{`${loc.pathname}${loc.search}`}</span>;
}

function makeOverview(season: string, opts: { schoolId?: number; soNo?: string[]; woNo?: string[]; strengthTotal?: number | null } = {}) {
  const sid = opts.schoolId ?? 5;
  const schoolMeta = schools.find((s) => s.id === sid) ?? schools[0];
  const soNos = opts.soNo ?? ["SO-2801"];
  const woNos = opts.woNo ?? ["WO-2801"];
  return {
    school: {
      id: sid,
      code: schoolMeta.code,
      name: schoolMeta.name,
      season: schoolMeta.season,
      phone: "9842012345",
      address: "Namakkal",
      contact_person: "Meera",
      party_name: null,
      is_active: true,
    },
    season,
    seasons: sid === 5 ? ["2028-29", "2026-27"] : ["2027-28"],
    agreement: { current: null, next: null, last: null, counts: {}, expected_strength: 0 },
    orders: {
      counts: { confirmed: soNos.length },
      total: soNos.length,
      open: soNos.length,
      open_value: soNos.length * 1000,
      quantities: [{ uom: "pc", ordered: 10, dispatched: 0 }],
      recent: soNos.map((so_no, idx) => ({
        id: idx + 1,
        so_no,
        status: "confirmed",
        order_date: "2028-06-01",
        required_date: "2028-07-01",
        total: 1000,
        ordered: 10,
        dispatched: 0,
        late: false,
      })),
    },
    job_cards: {
      stages: { cutting: woNos.length },
      open: woNos.length,
      overdue: 0,
      planned: woNos.length * 20,
      received: 0,
      recent: woNos.map((wo_no, idx) => ({
        id: idx + 1,
        wo_no,
        status: "released",
        current_stage: "cutting",
        expected_return_date: "2028-07-15",
        unit_name: "Namakkal Unit 1",
        item_name: "Shirt",
        planned: 20,
        good: 0,
        overdue: false,
      })),
    },
    stock: {
      items: [{ item_id: 1, name: "Uniform Shirt", sku: "SH-01", uom: "pc", item_type: "garment", warehouse: 40, shop: 10, stall: 0, unit: 0, in_transit: 0, total: 50 }],
      totals: [{ uom: "pc", warehouse: 40, shop: 10, stall: 0, unit: 0, in_transit: 0, total: 50 }],
    },
    deliveries: { status: {}, check: {}, barcode: {}, awaiting_check: 0, recent: [] },
    stalls: { days: [], totals: { bills: 1, net: 1500, cash: 1500, upi: 0, advance: 0 }, today: null, events: [] },
    students: {
      total: 0,
      active: 0,
      with_balance: 0,
      deposits: 0,
      applied: 0,
      refunded: 0,
      balance: 0,
      strength: opts.strengthTotal === null ? null : { total: opts.strengthTotal ?? 290, boys: 150, girls: 140, classes: 4 },
    },
    cutting: { orders: 0, sets: 0, metres: 0, wastage_m: 0, last_cut: null, wastage_pct: null },
  };
}

function mount(initialEntry = "/schools?school=5") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <LocationProbe />
      <School360 />
    </MemoryRouter>,
  );
}

describe("School360 season selector", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiGetMock.mockImplementation((path: string, params?: Record<string, string>) => {
      if (path === "/schools/8/overview") {
        return Promise.resolve({ data: makeOverview("2027-28", { schoolId: 8, soNo: ["SO-2701"], woNo: ["WO-2701"], strengthTotal: 100 }) });
      }
      const s = params?.season;
      if (s === "2026-27") {
        return Promise.resolve({ data: makeOverview("2026-27", { soNo: ["SO-2601"], woNo: ["WO-2601"], strengthTotal: 200 }) });
      }
      if (s === "all") {
        return Promise.resolve({ data: makeOverview("all", { soNo: ["SO-2801", "SO-2601"], woNo: ["WO-2801", "WO-2601"], strengthTotal: null }) });
      }
      return Promise.resolve({ data: makeOverview("2028-29", { soNo: ["SO-2801"], woNo: ["WO-2801"], strengthTotal: 290 }) });
    });
  });

  it("renders default in-force season in selector and header, not the school master season", async () => {
    mount("/schools?school=5");
    expect(await screen.findByText("SO-2801")).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledWith("/schools/5/overview", undefined);
    const seasonBox = screen.getByRole("combobox", { name: /Season/i });
    expect(seasonBox).toHaveTextContent("2028-29");
    expect(screen.getByText(/Season 2028-29 · Meera · 9842012345 · Namakkal/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Stock now" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /290 \(150 boys · 140 girls\)/ })).toHaveAttribute(
      "href",
      "/schools/strength?school_id=5&season=2028-29",
    );
  });

  it("updates the URL and refetches when choosing another season or All seasons", async () => {
    mount("/schools?school=5");
    await screen.findByText("SO-2801");

    // Switch to 2026-27
    fireEvent.click(screen.getByRole("combobox", { name: /Season/i }));
    fireEvent.click(await screen.findByRole("option", { name: "2026-27" }));

    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/schools?school=5&season=2026-27"));
    expect(apiGetMock).toHaveBeenCalledWith("/schools/5/overview", { season: "2026-27" });
    expect(await screen.findByText("SO-2601")).toBeInTheDocument();
    expect(screen.queryByText("SO-2801")).not.toBeInTheDocument();
    expect(screen.getByText(/Season 2026-27 · Meera/)).toBeInTheDocument();

    // Switch to All seasons
    fireEvent.click(screen.getByRole("combobox", { name: /Season/i }));
    fireEvent.click(await screen.findByRole("option", { name: "All seasons" }));

    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/schools?school=5&season=all"));
    expect(apiGetMock).toHaveBeenCalledWith("/schools/5/overview", { season: "all" });
    expect(await screen.findByText("SO-2801")).toBeInTheDocument();
    expect(screen.getByText("SO-2601")).toBeInTheDocument();
    expect(screen.getByText(/All seasons · Meera/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Stock of this school's items" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Stall & counter sales (30 days)" })).toBeInTheDocument();
  });

  it("keeps ?season= on refresh / direct link and resets season when switching schools", async () => {
    mount("/schools?school=5&season=2026-27");
    expect(await screen.findByText("SO-2601")).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledWith("/schools/5/overview", { season: "2026-27" });
    expect(screen.getByRole("combobox", { name: /Season/i })).toHaveTextContent("2026-27");

    // Pick another school -> drops ?season= so new school loads its own default
    fireEvent.click(screen.getByRole("combobox", { name: /School/i }));
    fireEvent.click(await screen.findByRole("option", { name: /Vidya Vikas/i }));

    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/schools?school=8"));
    expect(apiGetMock).toHaveBeenCalledWith("/schools/8/overview", undefined);
    expect(await screen.findByText("SO-2701")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /Season/i })).toHaveTextContent("2027-28");
  });
});

describe("School360 production and money sections (P12 GA1-35)", () => {
  it("shows the School Job Cards, the money summary, school stockrooms and links that keep the school", async () => {
    apiGetMock.mockReset();
    apiGetMock.mockImplementation(() => Promise.resolve({ data: {
      ...makeOverview("2028-29", { woNo: ["WO-2801"] }),
      stock: {
        items: [{ item_id: 1, name: "Uniform Shirt", sku: "SH-01", uom: "pc", item_type: "garment", warehouse: 40, shop: 10, stall: 0, unit: 0, other: 5, in_transit: 0, total: 55 }],
        totals: [{ uom: "pc", warehouse: 40, shop: 10, stall: 0, unit: 0, other: 5, in_transit: 0, total: 55 }],
      },
      production_plans: { hidden: false, rows: [{ id: 7, plan_no: "SPP-0007", title: null, season: "2028-29", status: "approved", revision: 2, cards: 3, open_cards: 1, pieces_planned: 300, pieces_made: 120 }] },
      financials: { hidden: false, accounts: true, costing: true, invoiced: 50000, credited: 2000, counter_sales: 3000, revenue: 51000, receivable: 12000, production_cost: 30000, cards_costed: 3, margin: 21000 },
    } }));
    mount("/schools?school=5");
    const plan = await screen.findByRole("link", { name: /SPP-0007 rev 2/ });
    expect(plan).toHaveAttribute("href", "/production/plans/7");
    expect(screen.getByText("1 open of 3")).toBeInTheDocument();
    expect(screen.getByText("120 / 300")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Money — this school" })).toBeInTheDocument();
    expect(screen.getByText("Still owed by the school")).toBeInTheDocument();
    expect(screen.getByText("Margin (before GST)")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "School / other" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "WO-2801" })).toHaveAttribute("href", "/production/work-orders/1");
    expect(screen.getByRole("link", { name: /Work cards$/ })).toHaveAttribute("href", "/production/work-orders?school_id=5");
  });

  it("draws no money section for a login without accounts or costing", async () => {
    apiGetMock.mockReset();
    apiGetMock.mockImplementation(() => Promise.resolve({ data: { ...makeOverview("2028-29"), production_plans: { hidden: true, rows: [] }, financials: { hidden: true } } }));
    mount("/schools?school=5");
    await screen.findByText("SO-2801");
    expect(screen.queryByRole("heading", { name: "Money — this school" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "School Job Cards" })).not.toBeInTheDocument();
  });
});
