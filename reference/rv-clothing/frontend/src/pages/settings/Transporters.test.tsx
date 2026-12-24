import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { HUBS } from "@/lib/hubs";
import { canOpenPath } from "@/lib/navigation";
import { hasPermission, PERMISSIONS, type PermissionKey } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
const apiPutMock = vi.fn();
const apiDeleteMock = vi.fn();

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
    put: (...args: unknown[]) => apiPutMock(...args),
    delete: (...args: unknown[]) => apiDeleteMock(...args),
  },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) =>
    apiGetMock(path, { ...fixed, ...params }),
}));

import Transporters from "./Transporters";
import SetupChecklist from "./SetupChecklist";
import Dispatch from "@/pages/sales/Dispatch";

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
        <ScopeProvider>{children}</ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

describe("Transporters master home (ST-11) and Dispatch menu access", () => {
  beforeEach(() => {
    cleanup();
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    apiPutMock.mockReset();
    apiDeleteMock.mockReset();
    localStorage.clear();

    apiGetMock.mockImplementation((path: string) => {
      if (path === "/transporters") {
        return Promise.resolve({
          data: [
            {
              id: 7,
              name: "KPN Parcel",
              gstin_or_transin: "33AABCK1234L1Z5",
              phone: "9876543210",
              default_vehicle: "TN47AB1234",
              is_active: true,
              used: 2,
              version: 1,
            },
          ],
          meta: { total: 1, page: 1, per_page: 25, total_pages: 1 },
          summary: { counts: {} },
        });
      }
      if (path === "/setup/checklist") {
        return Promise.resolve({
          data: {
            done: 1,
            total: 1,
            steps: [
              {
                key: "transporters",
                title: "Transporters",
                where: "Settings → Transporters",
                url: "/settings/transporters",
                count: 1,
                missing: 0,
                done: true,
                required: false,
                detail: "1 carriers and GSTIN / TRANSIN numbers for dispatch and e-way bills",
              },
            ],
          },
        });
      }
      return Promise.resolve({ data: [], meta: { total: 0, page: 1, per_page: 25, total_pages: 1 }, summary: { counts: {} } });
    });
  });

  it("registers ST-11 Transporters under Settings and Setup Checklist links there", async () => {
    const tab = HUBS.settings.tabs.find((t) => t.url === "/settings/transporters");
    expect(tab).toBeDefined();
    expect(tab?.code).toBe("ST-11");
    expect(canOpenPath(["sales.dispatch"], "/settings/transporters")).toBe(true);
    expect(canOpenPath(["sales.manage"], "/settings/transporters")).toBe(true);
    expect(canOpenPath(["pos.use"], "/settings/transporters")).toBe(false);

    render(
      <Harness path="/settings/setup">
        <Routes>
          <Route path="/settings/setup" element={<SetupChecklist />} />
          <Route path="/settings/transporters" element={<Transporters />} />
        </Routes>
      </Harness>,
    );

    const openLink = await screen.findByRole("link", { name: "Open" });
    expect(openLink).toHaveAttribute("href", "/settings/transporters");
    fireEvent.click(openLink);

    expect(await screen.findByText("KPN Parcel")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Add transporter/ })).toBeInTheDocument();

    apiPostMock.mockResolvedValue({ data: { id: 8 }, message: "Transporter added" });
    fireEvent.click(screen.getByRole("button", { name: /Add transporter/ }));
    expect(await screen.findByRole("dialog", { name: "Add transporter" })).toBeInTheDocument();
  });

  it("keeps Dispatch header free of a Transporters button and opens it from the more menu with permission gate", async () => {
    render(
      <Harness path="/sales/dispatch" perms={["sales.view", "sales.dispatch"]}>
        <Routes>
          <Route path="/sales/dispatch" element={<Dispatch />} />
        </Routes>
      </Harness>,
    );

    expect(screen.queryByRole("button", { name: /Transporters/ })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("button", { name: "More dispatches actions" }), { key: "Enter" });
    const menuItem = await screen.findByRole("menuitem", { name: /Transporters/ });
    fireEvent.click(menuItem);

    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/transporters", { per_page: 200 });
      expect(screen.getByRole("dialog", { name: "Transporters" })).toBeInTheDocument();
    });
    expect(await screen.findByText("KPN Parcel")).toBeInTheDocument();

    // Without sales.dispatch or sales.manage, the menu item is omitted.
    cleanup();
    render(
      <Harness path="/sales/dispatch" perms={["sales.view"]}>
        <Routes>
          <Route path="/sales/dispatch" element={<Dispatch />} />
        </Routes>
      </Harness>,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "More dispatches actions" }), { key: "Enter" });
    await waitFor(() => {
      expect(screen.queryByRole("menuitem", { name: /Transporters/ })).not.toBeInTheDocument();
    });
  });
});
