import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { scopeLocations, scopeUser } from "@/test/scopeFixtures";
import { blankUserForm, UserForm } from "./UsersAccess";

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ locations: scopeLocations }),
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: async () => ({
      data: {
        roles: [
          { role: "staff", label: "Shop staff", permissions: ["dashboard.view"] },
          { role: "owner", label: "Owner", permissions: ["users.manage", "dashboard.view"] },
          { role: "accounts", label: "Accounts", permissions: ["accounts.manage"] },
        ],
        permissions: [],
      },
    }),
  },
}));

it("offers only in-scope roles and locations to delegated user managers", async () => {
  const allowed = scopeLocations.find((location) => location.is_active && location.type === "shop")!;
  const outside = scopeLocations.find((location) => location.is_active && location.type === "warehouse")!;
  const user = { ...scopeUser, role: "store_manager" as const, all_locations: false, locations: [allowed], permissions: ["users.manage", "dashboard.view"] as const };
  render(<MemoryRouter>
    <AuthContext.Provider value={{ ...defaultAuthValue, user: { ...user, permissions: [...user.permissions] } }}>
      <UserForm form={blankUserForm()} setForm={() => {}} onDone={() => {}} />
    </AuthContext.Provider>
  </MemoryRouter>);
  expect(screen.queryByText("Approver level")).not.toBeInTheDocument();
  expect(screen.queryByText("All locations (head office)")).not.toBeInTheDocument();
  expect(screen.getByText(allowed.name)).toBeInTheDocument();
  expect(screen.queryByText(outside.name)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("combobox", { name: /^Role/ }));
  expect(await screen.findByRole("option", { name: "Shop staff" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Owner" })).not.toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Accounts" })).not.toBeInTheDocument();
});
