import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { hasPermission } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGet = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: { get: (...args: unknown[]) => apiGet(...args), post: vi.fn() },
  listFetcher: (path: string) => (params: Record<string, string>) => apiGet(path, params),
}));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    locations: scopeLocations,
    stockLocations: scopeLocations.filter((l) => l.tracks_stock && l.is_active),
    schools: scopeSchools,
    business: { name: "RV Clothing", address: "Karur" },
    options: (list: string) => {
      if (list === "item_types") return [{ value: "garment", label: "Uniform" }, { value: "fabric", label: "Fabric" }];
      if (list === "order_channels") return [{ value: "retail", label: "Retail" }];
      if (list === "payment_methods") return [{ value: "cash", label: "Cash" }, { value: "upi", label: "UPI" }];
      return [];
    },
  }),
}));

import ReportView from "./ReportView";

describe("Accounts cascading controls", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiGet.mockImplementation((path: string) => {
      if (path.startsWith("/reports/")) {
        return Promise.resolve({
          data: {
            key: "sales_summary",
            title: "Sales Summary",
            supported_filters: ["from", "to", "location_ids", "device_id", "school_id", "item_id", "category", "staff_id"],
            columns: [],
            rows: [],
            totals: {},
          },
        });
      }
      if (path === "/pos/devices") {
        return Promise.resolve({
          data: [
            { id: 10, name: "Karur Counter 1", location_id: 1, location_name: "Karur Warehouse" },
            { id: 20, name: "Shop Counter 1", location_id: 2, location_name: "Karur Shop" },
          ],
        });
      }
      return Promise.resolve({ data: [], pagination: { total: 0, page: 1, per_page: 30, total_pages: 1 } });
    });
  });

  it("filters counters by chosen Location and clears invalid Counter selection", async () => {
    render(
      <MemoryRouter initialEntries={["/reports/sales_summary?location_ids=1&device_id=10"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider
          value={{
            ...defaultAuthValue,
            isAuthenticated: true,
            user: { ...scopeUser, all_locations: true },
            can: (req) => hasPermission(["accounts.view", "reports.view"], req),
          }}
        >
          <Routes>
            <Route path="/reports/:key" element={<ReportView />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    // Location stands beside the dates; the counter is behind the Filters button.
    fireEvent.click(await screen.findByRole("button", { name: "Filters, 1 on" }));
    const counterBtn = await screen.findByRole("combobox", { name: /Counter/ });
    fireEvent.click(counterBtn);
    const karurCounter = await screen.findByRole("option", { name: /Karur Counter 1/ });
    expect(karurCounter).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Shop Counter 1/ })).not.toBeInTheDocument();
    fireEvent.click(karurCounter);

    // Changing location to Karur Shop (id=2) clears device_id=10 and filters /staff/options to location_id=2
    fireEvent.click(screen.getByRole("combobox", { name: /Location/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Karur Shop/ }));
    await screen.findByRole("button", { name: "Filters" });
    if (!screen.queryByRole("combobox", { name: /Counter/ })) fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: /Counter/ })).not.toHaveTextContent("Karur Counter 1"));
    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith(
        "/staff/options",
        expect.objectContaining({ location_id: 2 }),
      ),
    );
  });
});
