import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { hasPermission } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGetMock = vi.fn();

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({
    data: { locations: scopeLocations, schools: scopeSchools, business: { name: "RV Clothing" } },
    loading: false,
    refresh: vi.fn(),
    business: { name: "RV Clothing" },
    locations: scopeLocations,
    stockLocations: scopeLocations,
    posLocations: scopeLocations,
    schools: scopeSchools,
    label: (_: string, v: string) => v,
  }),
}));

vi.mock("@/lib/api/admin", () => ({
  api: { get: (...args: unknown[]) => apiGetMock(...args), put: vi.fn(), post: vi.fn() },
  listFetcher: (path: string) => () => apiGetMock(path),
}));

import Integrations from "./Integrations";

describe("BC-8 Cost-code setting", () => {
  it("renders a 10-letter CodeInput with live preview (₹450 → EFA) on Business rules", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/settings") {
        return Promise.resolve({
          data: {
            settings: [
              {
                key: "label_cost_code_letters",
                type: "cost_code",
                label: "Sticker cost-code letters (10 unique letters for digits 0–9; empty = off)",
                value: "",
                group: "Stock",
              },
            ],
            versions: { label_cost_code_letters: 1 },
            oversell_policies: [],
            sequences: [],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    const perms = ["settings.manage"] as const;
    render(
      <MemoryRouter initialEntries={["/settings/integrations?tab=rules"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthContext.Provider
          value={{
            ...defaultAuthValue,
            isAuthenticated: true,
            user: { ...scopeUser, permissions: [...perms] },
            permissions: [...perms],
            can: (req) => hasPermission(perms, req),
          }}
        >
          <Routes>
            <Route path="/settings/integrations" element={<Integrations />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );

    const input = await screen.findByPlaceholderText("ABCDEFGHIJ");
    expect(input).toHaveAttribute("maxLength", "10");
    fireEvent.change(input, { target: { value: "abcdefghij" } });
    expect(await screen.findByText(/₹450 → EFA/)).toBeInTheDocument();
  });
});
