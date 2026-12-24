import { act, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { scopeUser } from "@/test/scopeFixtures";
import { DashboardLayout } from "./DashboardLayout";

vi.mock("@/components/TopNavbar", () => ({ TopNavbar: () => <header /> }));
const install = vi.hoisted(() => vi.fn(() => () => {}));
vi.mock("@/lib/keyboard/engine", () => ({ installKeyboard: install }));

function start() {
  const router = createMemoryRouter([{
    element: <AuthContext.Provider value={{ ...defaultAuthValue, user: scopeUser, permissions: ["dashboard.view", "pos.use", "sales.view"], can: () => true }}><DashboardLayout><Outlet /></DashboardLayout></AuthContext.Provider>,
    children: [{ path: "/sales/pos", element: <p>Counter</p> }, { path: "*", element: <p>Page</p> }],
  }], { initialEntries: ["/sales/orders"] });
  render(<RouterProvider router={router} />);
  return (to: string) => act(async () => { await router.navigate(to); });
}
const toggle = () => screen.getByRole("button", { name: /(Expand|Collapse) sidebar/ });
beforeEach(() => { localStorage.clear(); install.mockClear(); });

describe("the menu at the counter", () => {
  it("folds by itself and comes back as the person had it, open or folded", async () => {
    const go = start();
    expect(toggle()).toHaveAccessibleName("Collapse sidebar");
    await go("/sales/pos");
    expect(toggle()).toHaveAccessibleName("Expand sidebar");
    fireEvent.click(toggle()); // opened by hand at the counter
    expect(toggle()).toHaveAccessibleName("Collapse sidebar");
    await go("/sales/orders");
    expect(toggle()).toHaveAccessibleName("Collapse sidebar");
    fireEvent.click(toggle()); // the person's own choice: folded
    await go("/sales/pos");
    await go("/sales/orders");
    expect(toggle()).toHaveAccessibleName("Expand sidebar");
  });
  it("switches the page shortcuts off there and on again after", async () => {
    const go = start();
    expect(install).toHaveBeenCalledTimes(1);
    await go("/sales/pos");
    expect(install).toHaveBeenCalledTimes(1);
    // …except the search, which answers once.
    const search = vi.fn();
    window.addEventListener("erp-keyboard-search", search);
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    window.removeEventListener("erp-keyboard-search", search);
    expect(search).toHaveBeenCalledTimes(1);
    await go("/sales/orders");
    expect(install).toHaveBeenCalledTimes(2);
  });
});
