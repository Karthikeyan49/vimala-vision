import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Link, Outlet, RouterProvider, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { UnsavedChangesGuard } from "@/components/UnsavedChangesGuard";
import { WorkspaceTabs } from "@/components/WorkspaceTabs";
import { MAX_TABS, openTab, readStoredTabs, tabHref, TABS_STORAGE_KEY, togglePin } from "@/lib/workspaceTabs";
import { scopeUser } from "@/test/scopeFixtures";

function CurrentAddress() {
  const loc = useLocation();
  return <p data-testid="loc">{`${loc.pathname}${loc.search}${loc.hash}`}</p>;
}

function Shell() {
  return (
    <AuthContext.Provider value={{ ...defaultAuthValue, user: scopeUser, can: () => true, homePath: "/" }}>
      <ScopeProvider>
        <UnsavedChangesGuard />
        <WorkspaceTabs />
        <CurrentAddress />
        <Outlet />
      </ScopeProvider>
    </AuthContext.Provider>
  );
}

describe("WorkspaceTabs — query & hash persistence (GA4C-20)", () => {
  beforeEach(() => {
    cleanup();
    sessionStorage.clear();
    localStorage.clear();
  });

  it("remembers query and hash per tab pathname and restores them when switching back", async () => {
    const router = createMemoryRouter(
      [
        {
          element: <Shell />,
          children: [
            {
              path: "/settings/data",
              element: (
                <div>
                  <Link to="/settings/data?tab=backup#checklist">Switch to Backup</Link>
                  <Link to="/settings/business">Go to Business Profile</Link>
                </div>
              ),
            },
            { path: "/settings/business", element: <p>Business Profile page</p> },
          ],
        },
      ],
      { initialEntries: ["/settings/data"] },
    );
    render(<RouterProvider router={router} />);

    // Select ?tab=backup#checklist on Data Import & Backup, then navigate to Business Profile.
    fireEvent.click(screen.getByText("Switch to Backup"));
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/settings/data?tab=backup#checklist"));
    fireEvent.click(screen.getByText("Go to Business Profile"));
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/settings/business"));

    // Clicking the Data Import & Backup tab restores ?tab=backup#checklist rather than bare /settings/data.
    fireEvent.click(screen.getByRole("button", { name: "Data Import & Backup" }));
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/settings/data?tab=backup#checklist"));

    // Stored tabs preserve search and hash cleanly.
    const stored = readStoredTabs(sessionStorage.getItem(TABS_STORAGE_KEY));
    const dataTab = stored.find((t) => t.url === "/settings/data");
    expect(dataTab?.search).toBe("?tab=backup");
    expect(dataTab?.hash).toBe("#checklist");
    expect(tabHref(dataTab!)).toBe("/settings/data?tab=backup#checklist");
  });

  it("preserves pinning, tab limits and backward-compatible stored tabs without search/hash", () => {
    let tabs = readStoredTabs(JSON.stringify([{ url: "/a", title: "A" }]));
    expect(tabs[0].search).toBe("");
    expect(tabs[0].hash).toBe("");
    tabs = togglePin(tabs, "/a");
    for (let i = 1; i <= MAX_TABS + 2; i++) {
      tabs = openTab(tabs, { url: `/p${i}`, search: `?p=${i}`, title: `P${i}` }, i * 100);
    }
    expect(tabs.some((t) => t.url === "/a" && t.pinned)).toBe(true);
    expect(tabs.filter((t) => !t.pinned)).toHaveLength(MAX_TABS);
    expect(tabHref(tabs[tabs.length - 1])).toBe(`/p${MAX_TABS + 2}?p=${MAX_TABS + 2}`);
  });
});
