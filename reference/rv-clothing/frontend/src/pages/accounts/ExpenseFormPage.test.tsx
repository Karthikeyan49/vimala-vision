import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import type { Role } from "@/types/common";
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
    put: vi.fn(),
  },
  listFetcher: (path: string) => (params: Record<string, string>) => apiGetMock(path, params),
}));

import ExpenseFormPage from "./ExpenseFormPage";

describe("ExpenseFormPage (QA2-D8)", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
  });

  it("loads /money-accounts?active=1 and prefills ref_type & ref_id from query params", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/expense-categories") {
        return Promise.resolve({ data: [{ id: 3, name: "Travel", is_active: true }] });
      }
      if (url === "/money-accounts") {
        return Promise.resolve({ data: [{ id: 1, code: "CASH-KRR", name: "Karur Cash", kind: "cash" }] });
      }
      if (url === "/expenses") {
        return Promise.resolve({ data: [], summary: { approval_limit: 5000 } });
      }
      if (url === "/expense-refs") {
        return Promise.resolve({
          data: [{ id: 101, label: "Cheran School · 2026-05-12 · Karthi" }],
          meta: { page: 1, total_pages: 1, total: 1, per_page: 25 },
        });
      }
      return Promise.resolve({ data: [], meta: { page: 1, total_pages: 1, total: 0, per_page: 25 } });
    });

    const perms: PermissionKey[] = ["expenses.record", "staff.manage", "masters.view"];
    render(
      <MemoryRouter initialEntries={["/accounts/expenses/new?ref_type=visit&ref_id=101"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider
          value={{
            ...defaultAuthValue,
            isAuthenticated: true,
            user: { ...scopeUser, role: "supervisor" as unknown as Role, permissions: perms },
            permissions: perms,
            can: (req) => hasPermission(perms, req),
          }}
        >
          <ScopeProvider>
            <Routes>
              <Route path="/accounts/expenses/new" element={<ExpenseFormPage />} />
            </Routes>
          </ScopeProvider>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/money-accounts", { active: 1 });
    });

    expect(await screen.findByText("Field visit")).toBeInTheDocument();
  });
});
