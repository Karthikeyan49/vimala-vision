// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { ReactNode } from "react";

const apiGetMock = vi.fn();

vi.mock("@/lib/api/admin", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/admin")>("@/lib/api/admin");
  return {
    ...actual,
    api: {
      ...actual.api,
      get: (...args: unknown[]) => apiGetMock(...args),
      post: vi.fn().mockResolvedValue({ data: {} }),
      put: vi.fn().mockResolvedValue({ data: {} }),
      patch: vi.fn().mockResolvedValue({ data: {} }),
      delete: vi.fn().mockResolvedValue({ data: {} }),
    },
    listFetcher: (path: string, fixed: Record<string, unknown> = {}) => (p: Record<string, string>) =>
      apiGetMock(path, { ...fixed, ...p }),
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

vi.mock("@/contexts/ReferenceDataContext", async () => {
  const actual = await vi.importActual<typeof import("@/contexts/ReferenceDataContext")>("@/contexts/ReferenceDataContext");
  const locations = [
    { id: 1, code: "KRR-WH", name: "Karur Warehouse", type: "warehouse", is_active: true, tracks_stock: true },
    { id: 2, code: "KRR-SHOP", name: "Karur Shop", type: "shop", is_active: true, tracks_stock: true },
  ];
  const schools = [{ id: 1, code: "SCH-1", name: "Green Park", season: "2026-27", is_active: true }];
  return {
    ...actual,
    useReference: () => ({
      data: { locations, schools, options: {} },
      loading: false,
      error: null,
      loadedAt: 1,
      refresh: vi.fn().mockResolvedValue(undefined),
      locations,
      locationById: (id: number | null | undefined) => locations.find((l) => l.id === Number(id)),
      stockLocations: locations,
      schools,
      schoolById: (id: number | null | undefined) => schools.find((s) => s.id === Number(id)),
      itemCategories: ["Uniform", "Fabric"],
      sizes: ["30", "32"],
      label: (_list: string, v: string | null | undefined) => v ?? "",
      options: () => [],
      business: null,
      policy: null,
    }),
  };
});

import SalesOrders from "@/pages/sales/SalesOrders";
import Shifts from "@/pages/sales/Shifts";
import Vouchers from "@/pages/sales/Vouchers";
import Dispatch from "@/pages/sales/Dispatch";
import Customers from "@/pages/sales/Customers";

function LocationProbe() {
  const loc = useLocation();
  return <span data-testid="loc">{`${loc.pathname}${loc.search}`}</span>;
}

function Harness({ path, children }: { path: string; children: ReactNode }) {
  return (
    <MemoryRouter initialEntries={[path]}>
      <LocationProbe />
      {children}
    </MemoryRouter>
  );
}

function emptyListResponse(sort: string, dir: "asc" | "desc", extra: Record<string, unknown> = {}) {
  return {
    data: [],
    meta: { page: 1, per_page: 25, total: 0, total_pages: 1, sort, dir },
    summary: { counts: {}, ...extra },
  };
}

describe("DS-1 rendered date column sort headers", () => {
  beforeEach(() => {
    cleanup();
    apiGetMock.mockReset();
    localStorage.clear();
    apiGetMock.mockImplementation((path: string, params?: Record<string, string>) => {
      const sort = params?.sort ?? (path === "/customers" || path === "/students" ? "name" : path === "/dispatches" && params?.tab === "ready" ? "required" : "date");
      const dir = (params?.dir === "asc" || params?.dir === "desc" ? params.dir : sort === "name" || sort === "required" ? "asc" : "desc") as "asc" | "desc";
      return Promise.resolve(emptyListResponse(sort, dir));
    });
  });

  it("renders SalesOrders with Order active desc and toggles sort/dir params on header clicks", async () => {
    render(
      <Harness path="/sales/orders">
        <Routes>
          <Route path="/sales/orders" element={<SalesOrders />} />
        </Routes>
      </Harness>,
    );

    await waitFor(() =>
      expect(apiGetMock).toHaveBeenCalledWith(
        "/sales-orders",
        expect.objectContaining({ sort: "date", dir: "desc" }),
      ),
    );

    const orderDateBtn = await screen.findByRole("button", { name: "Order" });
    expect(orderDateBtn).toHaveAttribute("aria-sort", "descending");

    fireEvent.click(orderDateBtn);
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenLastCalledWith(
        "/sales-orders",
        expect.objectContaining({ sort: "date", dir: "asc" }),
      ),
    );
    expect(orderDateBtn).toHaveAttribute("aria-sort", "ascending");

    const requiredByBtn = screen.getByRole("button", { name: "Required by" });
    expect(requiredByBtn).toHaveAttribute("aria-sort", "none");

    fireEvent.click(requiredByBtn);
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenLastCalledWith(
        "/sales-orders",
        expect.objectContaining({ sort: "required", dir: "asc" }),
      ),
    );
    expect(requiredByBtn).toHaveAttribute("aria-sort", "ascending");
    expect(orderDateBtn).toHaveAttribute("aria-sort", "none");

    fireEvent.click(requiredByBtn);
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenLastCalledWith(
        "/sales-orders",
        expect.objectContaining({ sort: "required", dir: "desc" }),
      ),
    );
    expect(requiredByBtn).toHaveAttribute("aria-sort", "descending");
  });

  it("renders Vouchers with Issued active desc and toggles Issued and Valid till date columns", async () => {
    render(
      <Harness path="/sales/vouchers">
        <Routes>
          <Route path="/sales/shifts" element={<Shifts />} />
          <Route path="/sales/vouchers" element={<Vouchers />} />
        </Routes>
      </Harness>,
    );

    await waitFor(() =>
      expect(apiGetMock).toHaveBeenCalledWith(
        "/vouchers",
        expect.objectContaining({ sort: "issued", dir: "desc" }),
      ),
    );

    const issuedBtn = await screen.findByRole("button", { name: "Issued" });
    expect(issuedBtn).toHaveAttribute("aria-sort", "descending");

    fireEvent.click(issuedBtn);
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenLastCalledWith(
        "/vouchers",
        expect.objectContaining({ sort: "issued", dir: "asc" }),
      ),
    );
    expect(issuedBtn).toHaveAttribute("aria-sort", "ascending");

    const expiresBtn = screen.getByRole("button", { name: "Valid till" });
    fireEvent.click(expiresBtn);
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenLastCalledWith(
        "/vouchers",
        expect.objectContaining({ sort: "expires", dir: "asc" }),
      ),
    );
  });

  it("adapts Dispatch sort defaults across To pack (required asc) and In transit (date desc) and allows Shipped / Checked sort", async () => {
    render(
      <Harness path="/sales/dispatch">
        <Routes>
          <Route path="/sales/dispatch" element={<Dispatch />} />
        </Routes>
      </Harness>,
    );

    await waitFor(() =>
      expect(apiGetMock).toHaveBeenCalledWith(
        "/dispatches",
        expect.objectContaining({ tab: "ready", sort: "required", dir: "asc" }),
      ),
    );

    const reqBtn = await screen.findByRole("button", { name: "Required by" });
    expect(reqBtn).toHaveAttribute("aria-sort", "ascending");

    fireEvent.click(reqBtn);
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenLastCalledWith(
        "/dispatches",
        expect.objectContaining({ tab: "ready", sort: "required", dir: "desc" }),
      ),
    );

    fireEvent.click(screen.getByRole("tab", { name: /In transit/ }));
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenCalledWith(
        "/dispatches",
        expect.objectContaining({ tab: "in_transit", sort: "date", dir: "desc" }),
      ),
    );

    const createdBtn = await screen.findByRole("button", { name: "Created" });
    expect(createdBtn).toHaveAttribute("aria-sort", "descending");

    const shippedBtn = screen.getByRole("button", { name: "Shipped / Checked" });
    fireEvent.click(shippedBtn);
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenLastCalledWith(
        "/dispatches",
        expect.objectContaining({ tab: "in_transit", sort: "dispatch_date", dir: "asc" }),
      ),
    );
  });

  it("renders Students Last bought column sortable via sort=last", async () => {
    render(
      <Harness path="/sales/customers?view=people">
        <Routes>
          <Route path="/sales/customers" element={<Customers />} />
        </Routes>
      </Harness>,
    );

    await waitFor(() =>
      expect(apiGetMock).toHaveBeenCalledWith(
        "/students",
        expect.objectContaining({ sort: "name", dir: "asc" }),
      ),
    );

    const lastBtn = await screen.findByRole("button", { name: "Last bought" });
    fireEvent.click(lastBtn);
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenLastCalledWith(
        "/students",
        expect.objectContaining({ sort: "last" }),
      ),
    );
  });
});
