import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Link, Outlet, RouterProvider, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider, useScope } from "@/contexts/ScopeContext";
import { scopeUser } from "@/test/scopeFixtures";
import { routeTitle } from "@/lib/navigation";
import { TABS_STORAGE_KEY } from "@/lib/workspaceTabs";
import { AUTH_EXPIRED_EVENT } from "@/lib/api/session";
import { WorkspaceTabs } from "./WorkspaceTabs";
import { UnsavedChangesGuard, useDiscardConfirm, useUnsavedChanges } from "./UnsavedChangesGuard";
import { FormPage } from "./erp/FormPage";

const path = "/inventory/items/new";
function ScopeChoice() {
  const { set } = useScope();
  return <button onClick={() => set("location_id", "2")}>Change working location</button>;
}
function Shell() {
  return <AuthContext.Provider value={{ ...defaultAuthValue, user: scopeUser, can: () => true, homePath: "/other" }}><ScopeProvider>
    <UnsavedChangesGuard /><WorkspaceTabs /><ScopeChoice /><Outlet />
  </ScopeProvider></AuthContext.Provider>;
}
function Draft() {
  const navigate = useNavigate();
  const discard = useDiscardConfirm();
  return <><Link to="/other">Sidebar</Link><button onClick={() => discard(() => navigate("/login"))}>Sign out</button>
    <FormPage title="New item" backTo="/other" backLabel="Items" onCancel={() => navigate("/other")} onSubmit={async () => null}><input aria-label="Draft name" /></FormPage></>;
}
function renderDraft() {
  const router = createMemoryRouter([{ element: <Shell />, children: [{ path, element: <Draft /> }, { path: "/other", element: <p>Other screen</p> }] }, { path: "/login", element: <p>Signed out</p> }], { initialEntries: ["/other", path] });
  render(<RouterProvider router={router} />);
  fireEvent.change(screen.getByLabelText("Draft name"), { target: { value: "Half filled" } });
  return router;
}
beforeEach(() => {
  sessionStorage.clear(); localStorage.clear();
  sessionStorage.setItem(TABS_STORAGE_KEY, JSON.stringify([{ url: "/other", title: "Other", pinned: false }, { url: path, title: routeTitle(path), pinned: false }]));
});
describe("draft exits and header scope", () => {
  it("retains a label basket across its own query tabs but still guards leaving that screen", async () => {
    function Basket() {
      useUnsavedChanges(true, "test-label-basket", undefined, undefined, { allowSearchChanges: true });
      return <><UnsavedChangesGuard /><p>Basket still selected</p><Link to="/labels?tab=rolls">Roll labels</Link><Link to="/other">Other page</Link></>;
    }
    const router = createMemoryRouter([{ path: "/labels", element: <Basket /> }, { path: "/other", element: <p>Other screen</p> }], { initialEntries: ["/labels"] });
    render(<RouterProvider router={router} />); fireEvent.click(screen.getByText("Roll labels"));
    await waitFor(() => expect(router.state.location.search).toBe("?tab=rolls"));
    expect(screen.getByText("Basket still selected")).toBeInTheDocument(); expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(screen.getByText("Other page")); expect(await screen.findByText("Discard changes")).toBeInTheDocument();
  });
  it("keeps the active workspace tab when close is refused, then closes it and reaches its neighbour once", async () => {
    const router = renderDraft();
    const name = `Close ${routeTitle(path)}`;
    fireEvent.click(screen.getByRole("button", { name })); fireEvent.click(await screen.findByText("Keep editing"));
    expect(screen.getByRole("button", { name })).toBeInTheDocument(); expect(screen.getByLabelText("Draft name")).toHaveValue("Half filled");
    fireEvent.click(screen.getByRole("button", { name })); fireEvent.click(await screen.findByText("Discard changes"));
    expect(await screen.findByText("Other screen")).toBeInTheDocument(); expect(router.state.location.pathname).toBe("/other");
    expect(screen.queryByRole("button", { name })).toBeNull(); expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("changing header scope preserves the form without asking; browser Back still asks", async () => {
    const router = renderDraft(); fireEvent.click(screen.getByText("Change working location"));
    expect(screen.getByLabelText("Draft name")).toHaveValue("Half filled"); expect(screen.queryByRole("alertdialog")).toBeNull();
    await act(async () => { void router.navigate(-1); });
    fireEvent.click(await screen.findByText("Keep editing")); expect(router.state.location.pathname).toBe(path);
    await act(async () => { void router.navigate(-1); }); fireEvent.click(await screen.findByText("Discard changes"));
    expect(await screen.findByText("Other screen")).toBeInTheDocument();
    await act(async () => { void router.navigate(1); }); await waitFor(() => expect(router.state.location.pathname).toBe(path));
  });
  it("manual sign out asks once and forced session expiry bypasses the draft", async () => {
    const router = renderDraft(); fireEvent.click(screen.getByText("Sign out"));
    fireEvent.click(await screen.findByText("Keep editing")); expect(router.state.location.pathname).toBe(path);
    await act(async () => { window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT)); await router.navigate("/login"); });
    expect(await screen.findByText("Signed out")).toBeInTheDocument(); expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
