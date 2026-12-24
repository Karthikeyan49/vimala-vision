import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGetMock = vi.fn();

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
    post: vi.fn(),
  },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) =>
    apiGetMock(path, { ...fixed, ...params }),
}));

import { OrderTrackingPanel } from "./OrderTracking";

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

function renderTracking(path: string) {
  const user = { ...scopeUser, permissions: [...PERMISSIONS] };
  return render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user,
          permissions: [...PERMISSIONS],
          can: (req) => hasPermission([...PERMISSIONS], req),
        }}
      >
        <ScopeProvider>
          <LocationEcho />
          <OrderTrackingPanel />
        </ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("OrderTrackingPanel sort persistence", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    apiGetMock.mockReset();
    apiGetMock.mockImplementation(async (path: string) => {
      if (path === "/sales-orders/tracking") {
        return {
          data: {
            counts: { Purchasing: 2 },
            pagination: { total: 2, page: 1, per_page: 50, total_pages: 1 },
            rows: [
              {
                id: 1,
                so_no: "SO-EARLY",
                status: "confirmed",
                channel: "school",
                order_date: "2026-12-01",
                required_date: "2026-12-10",
                total: 1000,
                customer_name: "Alpha School",
                school_name: "Alpha School",
                person_name: null,
                days_late: 0,
                stage: "Purchasing",
                with: ["Vendor A"],
                pending_qty: 10,
                open_cards: 0,
                methods: ["buy"],
                ordered_qty: 10,
                people: 0,
                measured: false,
              },
              {
                id: 2,
                so_no: "SO-LATE",
                status: "confirmed",
                channel: "school",
                order_date: "2026-12-02",
                required_date: "2026-12-25",
                total: 1200,
                customer_name: "Beta School",
                school_name: "Beta School",
                person_name: null,
                days_late: 0,
                stage: "Purchasing",
                with: ["Vendor B"],
                pending_qty: 5,
                open_cards: 0,
                methods: ["buy"],
                ordered_qty: 5,
                people: 0,
                measured: false,
              },
            ],
          },
        };
      }
      return { data: [] };
    });
  });

  afterEach(cleanup);

  it("QA1-D17: preserves selected sort column and Newest first direction across reload", async () => {
    const first = renderTracking("/sales/orders?view=tracking");
    await waitFor(() => expect(screen.getByText("SO-EARLY")).toBeInTheDocument());

    // Toggle from default Oldest first to Newest first
    const toggleBtn = screen.getByRole("button", { name: /Change to Newest first/i });
    fireEvent.click(toggleBtn);

    await waitFor(() => expect(screen.getByTestId("loc").textContent).toContain("dir=desc"));
    const urlAfterClick = screen.getByTestId("loc").textContent!;
    expect(urlAfterClick).toContain("sort=required_date");

    // Simulate page reload at the updated URL
    first.unmount();
    renderTracking(urlAfterClick);
    await waitFor(() => expect(screen.getByText("SO-LATE")).toBeInTheDocument());

    expect(screen.getByRole("button", { name: /Order: Newest first/i })).toBeInTheDocument();
    const orderNos = screen.getAllByText(/^SO-(EARLY|LATE)$/).map((n) => n.textContent);
    expect(orderNos).toEqual(["SO-LATE", "SO-EARLY"]);
  });
});
