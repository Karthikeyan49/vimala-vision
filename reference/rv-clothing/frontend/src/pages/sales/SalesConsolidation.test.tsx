import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { hasPermission, PERMISSIONS, type PermissionKey } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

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
    options: () => [{ value: "school", label: "School" }, { value: "retail", label: "Retail" }],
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

import SalesOrders from "./SalesOrders";
import OrderTracking from "./OrderTracking";
import Customers from "./Customers";
import Students from "./Students";
import Shifts from "./Shifts";
import Vouchers from "./Vouchers";
import Advances from "@/pages/pos/Advances";
import Dispatch from "./Dispatch";
import Collections from "./Collections";
import PriceRules from "./PriceRules";
import Offers from "./Offers";
import Sets from "./Sets";

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

function Harness({
  children,
  path,
  perms = [...PERMISSIONS],
}: {
  children: ReactNode;
  path: string;
  perms?: PermissionKey[];
}) {
  const user = { ...scopeUser, permissions: perms };
  return (
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user,
          permissions: perms,
          can: (req) => hasPermission(perms, req),
        }}
      >
        <ScopeProvider>
          <LocationEcho />
          {children}
        </ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

function mockDefaultSalesApis() {
  apiGetMock.mockImplementation((path: string) => {
    if (path === "/sales-orders/tracking") {
      return Promise.resolve({ data: { rows: [], counts: { Purchasing: 2, "Ready to dispatch": 1 } } });
    }
    if (path === "/sales-orders/backorders") {
      return Promise.resolve({ data: { rows: [] } });
    }
    if (path === "/pos/cash-movements") {
      return Promise.resolve({
        data: [],
        meta: { total: 0, page: 1, per_page: 25, total_pages: 1 },
        summary: { totals: { paid_in: 0, paid_out: 0, drops: 0 } },
      });
    }
    if (path === "/collections") {
      return Promise.resolve({
        data: [],
        meta: { total: 0, page: 1, per_page: 25, total_pages: 1 },
        summary: { counts: { ready: 3, uninformed: 1, upcoming: 0, all: 4 } },
      });
    }
    if (path === "/stitch-jobs") {
      return Promise.resolve({ data: [], meta: { total: 0, page: 1, per_page: 25, total_pages: 1 }, summary: {} });
    }
    if (path === "/advances") {
      return Promise.resolve({
        data: [],
        meta: { total: 0, page: 1, per_page: 25, total_pages: 1 },
        summary: { totals: { deposits: 0, applied: 0, refunds: 0, balance: 0 }, pending_refunds: 2 },
      });
    }
    if (path === "/approvals") {
      return Promise.resolve({ data: [], meta: { total: 0, page: 1, per_page: 25, total_pages: 1 } });
    }
    return Promise.resolve({ data: [], meta: { total: 0, page: 1, per_page: 25, total_pages: 1 }, summary: { counts: {} } });
  });
}

describe("Sales 15→8 page consolidations", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    localStorage.clear();
    document.title = "RV Clothing";
    mockDefaultSalesApis();
  });

  it("SL-01 SalesOrders groups Orders + Stage, switches to Order Tracking, updates title, and redirects /sales/tracking", async () => {
    const { container } = render(
      <Harness path="/sales/orders">
        <Routes>
          <Route path="/sales/orders" element={<SalesOrders />} />
          <Route path="/sales/tracking" element={<OrderTracking />} />
        </Routes>
      </Harness>,
    );

    const groups = [...container.querySelectorAll("[data-list-tab-group-label]")].map((el) => el.textContent);
    expect(groups).toEqual(["Orders", "Stage"]);
    expect(screen.getByRole("button", { name: /New order/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Tracking" }));
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/sales-orders/tracking", expect.any(Object));
      expect(screen.getByTestId("loc").textContent).toBe("/sales/orders?view=tracking");
      expect(document.title).toBe("Order Tracking — RV Clothing");
    });
    expect(screen.getByText("Open orders")).toBeInTheDocument();

    cleanup();
    render(
      <Harness path="/sales/tracking?overdue=1">
        <Routes>
          <Route path="/sales/orders" element={<SalesOrders />} />
          <Route path="/sales/tracking" element={<OrderTracking />} />
        </Routes>
      </Harness>,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("loc").at(-1)?.textContent).toBe("/sales/orders?overdue=1&view=tracking");
    });
  });

  it("SL-05 Customers switches between Institutions and Students & people, redirects /sales/students, and hides AR from cashier", async () => {
    render(
      <Harness path="/sales/customers">
        <Routes>
          <Route path="/sales/customers" element={<Customers />} />
          <Route path="/sales/students" element={<Students />} />
        </Routes>
      </Harness>,
    );

    expect(screen.getByRole("button", { name: /Add customer/ })).toBeInTheDocument();
    await waitFor(() => expect(apiGetMock).toHaveBeenCalledWith("/customers", expect.any(Object)));

    fireEvent.click(screen.getByRole("tab", { name: "Students & people" }));
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/students", expect.any(Object));
      expect(screen.getByTestId("loc").textContent).toBe("/sales/customers?view=people");
      expect(document.title).toBe("Students & People — RV Clothing");
    });
    expect(screen.getByRole("button", { name: /Move up a class/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /New customer/ })).toBeInTheDocument();

    cleanup();
    apiGetMock.mockClear();
    render(
      <Harness path="/sales/students" perms={["students.view", "advances.collect"]}>
        <Routes>
          <Route path="/sales/customers" element={<Customers />} />
          <Route path="/sales/students" element={<Students />} />
        </Routes>
      </Harness>,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId("loc").at(-1)?.textContent).toBe("/sales/customers?view=people");
      expect(apiGetMock).toHaveBeenCalledWith("/students", expect.any(Object));
    });
    expect(apiGetMock.mock.calls.some(([p]) => p === "/customers")).toBe(false);
  });

  it("SL-07 Counter & Cash groups Shifts/Vouchers/Advances, keeps embedded actions, redirects legacy URLs, and gates sales role", async () => {
    const { container } = render(
      <Harness path="/sales/shifts">
        <Routes>
          <Route path="/sales/shifts" element={<Shifts />} />
          <Route path="/sales/vouchers" element={<Vouchers />} />
          <Route path="/sales/advances" element={<Advances />} />
        </Routes>
      </Harness>,
    );

    const groups = [...container.querySelectorAll("[data-list-tab-group-label]")].map((el) => el.textContent);
    expect(groups).toEqual(["Shifts & cash", "Counter money"]);
    expect(screen.getByRole("link", { name: /Open a shift at the counter/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Credit vouchers" }));
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/vouchers", expect.any(Object));
      expect(screen.getByTestId("loc").textContent).toBe("/sales/shifts?view=vouchers");
      expect(document.title).toBe("Credit Vouchers — RV Clothing");
    });
    expect(screen.getByRole("button", { name: /Issue voucher/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Advances & refunds" }));
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/approvals", expect.objectContaining({ kind: "advance_refund" }));
      expect(screen.getByTestId("loc").textContent).toBe("/sales/shifts?view=advances");
      expect(document.title).toBe("Advances & Refunds — RV Clothing");
    });
    fireEvent.click(screen.getByRole("button", { name: /Advance ledger/ }));
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/advances", expect.any(Object));
    });
    expect(screen.getByRole("button", { name: /Refunds to approve/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Take advance/ })).toBeInTheDocument();

    cleanup();
    apiGetMock.mockClear();
    render(
      <Harness path="/sales/advances" perms={["students.view", "advances.collect"]}>
        <Routes>
          <Route path="/sales/shifts" element={<Shifts />} />
          <Route path="/sales/advances" element={<Advances />} />
        </Routes>
      </Harness>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("loc").textContent).toBe("/sales/shifts?view=advances");
      expect(apiGetMock).toHaveBeenCalledWith("/advances", expect.any(Object));
    });
    expect(apiGetMock.mock.calls.some(([p]) => p === "/pos/shifts" || p === "/vouchers")).toBe(false);

    cleanup();
    render(
      <Harness path="/sales/vouchers">
        <Routes>
          <Route path="/sales/shifts" element={<Shifts />} />
          <Route path="/sales/vouchers" element={<Vouchers />} />
        </Routes>
      </Harness>,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("loc").at(-1)?.textContent).toBe("/sales/shifts?view=vouchers");
    });
  });

  it("keeps All selected and shows used vouchers when there are no active vouchers", async () => {
    const vouchers = Array.from({ length: 4 }, (_, i) => ({
      id: i + 1, code: `CV-USED${i + 1}`, issued_at: "2026-12-05 10:00:00", amount: 70, balance: 0, status: "redeemed",
    }));
    apiGetMock.mockImplementation(async (_path: string, params: { tab?: string }) => {
      const data = params.tab === "active" ? [] : vouchers;
      return { data, pagination: { total: data.length, page: 1, per_page: 25, total_pages: 1 }, summary: { counts: { active: 0, redeemed: 4 } } };
    });
    render(<Harness path="/sales/shifts?view=vouchers"><Routes><Route path="/sales/shifts" element={<Shifts />} /></Routes></Harness>);
    await waitFor(() => expect(apiGetMock).toHaveBeenCalledWith("/vouchers", expect.objectContaining({ tab: "active" })));
    const all = screen.getByRole("tab", { name: "All" });
    fireEvent.click(all);

    expect(await screen.findAllByText(/^CV-USED/)).toHaveLength(4);
    expect(all).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("loc")).toHaveTextContent("/sales/shifts?view=vouchers&tab=all");
    // "tab" has its own default (active), so All is sent as tab=all; the API reads it as every voucher.
    expect(apiGetMock).toHaveBeenLastCalledWith("/vouchers", expect.objectContaining({ tab: "all" }));
  });

  it("SL-03 Dispatch & Collections groups Dispatch/Collections, keeps desk location rule & hostel button, and isolates cashier", async () => {
    const { container } = render(
      <Harness path="/sales/dispatch">
        <Routes>
          <Route path="/sales/dispatch" element={<Dispatch />} />
          <Route path="/sales/collections" element={<Collections />} />
        </Routes>
      </Harness>,
    );

    const groups = [...container.querySelectorAll("[data-list-tab-group-label]")].map((el) => el.textContent);
    expect(groups).toEqual(["Dispatch & deliveries", "Collection desk"]);
    expect(screen.getByRole("button", { name: /Pick & pack an order/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Transporters/ })).not.toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("button", { name: "More dispatches actions" }), { key: "Enter" });
    const transportersMenuItem = await screen.findByRole("menuitem", { name: /Transporters/ });
    fireEvent.click(transportersMenuItem);
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/transporters", { per_page: 200 });
      expect(screen.getByRole("dialog", { name: "Transporters" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Close" }).at(-1)!);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Transporters" })).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("tab", { name: "Collection desk" }));
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/collections", expect.objectContaining({ location_id: "2" }));
      expect(screen.getByTestId("loc").textContent).toBe("/sales/dispatch?view=collections&location_id=2");
      expect(document.title).toBe("Collection Desk — RV Clothing");
    });
    expect(screen.getByRole("button", { name: /Book hostel items/ })).toBeInTheDocument();

    // Legacy `/sales/collections?loc=2&tab=stitching` enters Collections on Dhobi marking with desk 2 preserved.
    cleanup();
    render(
      <Harness path="/sales/collections?loc=2&tab=stitching">
        <Routes>
          <Route path="/sales/dispatch" element={<Dispatch />} />
          <Route path="/sales/collections" element={<Collections />} />
        </Routes>
      </Harness>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("loc").textContent).toMatch(/^\/sales\/dispatch\?loc=2&tab=stitching&view=collections(&location_id=2)?$/);
      expect(apiGetMock).toHaveBeenCalledWith("/stitch-jobs", expect.objectContaining({ location_id: 2 }));
    });

    // Cashier (`pos.use` without `sales.view`) never calls /dispatches or /sales-returns.
    cleanup();
    apiGetMock.mockClear();
    render(
      <Harness path="/sales/dispatch?tab=collections" perms={["pos.use"]}>
        <Routes>
          <Route path="/sales/dispatch" element={<Dispatch />} />
        </Routes>
      </Harness>,
    );
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/collections", expect.objectContaining({ location_id: "2" }));
      expect(screen.getByTestId("loc").textContent).toMatch(/^\/sales\/dispatch\?view=collections(&location_id=2)?$/);
    });
    expect(apiGetMock.mock.calls.some(([p]) => p === "/dispatches" || p === "/sales-returns")).toBe(false);
  });

  it("MD-05 Pricing groups Price rules, Offers & Sets, redirects /sales/offers & /sales/sets, and gates masters.view roles", async () => {
    const { container } = render(
      <Harness path="/sales/prices">
        <Routes>
          <Route path="/sales/prices" element={<PriceRules />} />
          <Route path="/sales/offers" element={<Offers />} />
          <Route path="/sales/sets" element={<Sets />} />
        </Routes>
      </Harness>,
    );

    const groups = [...container.querySelectorAll("[data-list-tab-group-label]")].map((el) => el.textContent);
    expect(groups).toEqual(["Pricing", "Bundles"]);
    expect(screen.getByRole("button", { name: /New price/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Offers" }));
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/promotions", expect.any(Object));
      expect(screen.getByTestId("loc").textContent).toBe("/sales/prices?tab=offers");
      expect(document.title).toBe("Offers — RV Clothing");
    });
    expect(screen.getByRole("button", { name: /Try a bill/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /New offer/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Sets & packages" }));
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/bundles", expect.any(Object));
      expect(screen.getByTestId("loc").textContent).toBe("/sales/prices?tab=sets");
      expect(document.title).toBe("Sets & Packages — RV Clothing");
    });
    expect(screen.getByRole("button", { name: /New set or package/ })).toBeInTheDocument();

    // Warehouse / Production roles with masters.view only land on Sets & packages with zero /price-rules or /promotions fetches.
    cleanup();
    apiGetMock.mockClear();
    render(
      <Harness path="/sales/sets" perms={["masters.view"]}>
        <Routes>
          <Route path="/sales/prices" element={<PriceRules />} />
          <Route path="/sales/sets" element={<Sets />} />
        </Routes>
      </Harness>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("loc").textContent).toBe("/sales/prices?tab=sets");
      expect(apiGetMock).toHaveBeenCalledWith("/bundles", expect.any(Object));
    });
    expect(apiGetMock.mock.calls.some(([p]) => p === "/price-rules" || p === "/promotions")).toBe(false);

    cleanup();
    render(
      <Harness path="/sales/offers">
        <Routes>
          <Route path="/sales/prices" element={<PriceRules />} />
          <Route path="/sales/offers" element={<Offers />} />
        </Routes>
      </Harness>,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("loc").at(-1)?.textContent).toBe("/sales/prices?tab=offers");
    });
  });
});
