import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSIONS, type PermissionKey } from "@/lib/permissions";
import { SESSION_STORAGE_KEY } from "@/lib/api/session";
import type { Role, User } from "@/types/common";

/**
 * The shell, end to end in jsdom: providers, route registry, guards and
 * layouts, against a mocked API. Record endpoints answer 503, so this checks
 * wiring and each page's error state, not screens.
 */

function jwt(): string {
  const enc = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, "");
  return `${enc({ alg: "HS256" })}.${enc({ sub: 1, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}

function makeUser(role: Role, permissions: PermissionKey[], extra: Partial<User> = {}): User {
  return {
    user_id: 7, name: `Test ${role}`, email: `${role}@rvclothing.local`, phone: null, role, role_label: role,
    all_locations: role === "owner", pos_allowed: role === "owner" || role === "cashier", approver_level: 0,
    locations: [{ id: 2, code: "KRR-SHOP", name: "Karur Shop", type: "shop", pos_enabled: true }], permissions, ...extra,
  };
}

// As backend/helpers/Permission.php grants them.
const OWNER = makeUser("owner", [...PERMISSIONS]);
const CASHIER = makeUser("cashier", ["dashboard.view", "pos.use", "stock.view", "ai.use"]);
const JOB_WORKER = makeUser("job_worker", ["production.view", "production.receive", "production.stage"]);

let signedIn: User | null = null;

function signIn(user: User): void {
  signedIn = user;
  localStorage.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({ token: jwt(), refresh_token: "r", user, expires_at: Date.now() + 3_600_000 }),
  );
}

async function renderAt(path: string) {
  window.history.pushState({}, "", path);
  vi.resetModules();
  const { default: App } = await import("@/App");
  return render(<App />);
}

beforeEach(() => {
  signedIn = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/auth/me")) return json(200, { success: true, data: signedIn });
      // Reference data not built yet on the server: the shell must cope.
      if (url.includes("/reference")) return json(404, { success: false, message: "Not found", code: "not_found" });
      if (url.includes("/reports")) return json(200, { success: true, data: [], pagination: { page: 1, per_page: 25, total: 0, total_pages: 1 } });
      return json(503, { success: false, message: "Service unavailable in test", code: "server_error" });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("App shell", () => {
  it("sends a signed-out visitor to the login page", async () => {
    await renderAt("/sales/orders");
    expect(await screen.findByText("Sign in to RV Clothing", {}, { timeout: 8000 })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/login");
  });

  it("opens the dashboard for the owner with the module switcher", async () => {
    signIn(OWNER);
    await renderAt("/");
    expect(await screen.findByRole("heading", { level: 1, name: /^Good (morning|afternoon|evening)/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Switch module — currently Purchase/ })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Suppliers/ }).length).toBeGreaterThan(0);
  });

  it("sends an old Master Data address to the module that owns the page", async () => {
    signIn(OWNER);
    await renderAt("/masters/items?q=SHIRT");
    expect(await screen.findByRole("button", { name: /Switch module — currently Inventory/ }, { timeout: 8000 })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/inventory/items");
    expect(window.location.search).toBe("?q=SHIRT");
    expect((await screen.findAllByRole("link", { name: /Items & Variants/ })).length).toBeGreaterThan(0);
  });

  it("switches the sidebar to the module of the page that is open", async () => {
    signIn(OWNER);
    await renderAt("/inventory/transfers");
    expect(await screen.findByRole("button", { name: /Switch module — currently Inventory/ }, { timeout: 8000 })).toBeInTheDocument();
    expect((await screen.findAllByRole("link", { name: /Stock Overview/ })).length).toBeGreaterThan(0);
  });

  it("keeps a cashier out of the contacts and finance", async () => {
    signIn(CASHIER);
    await renderAt("/masters/contacts");
    expect(await screen.findByRole("heading", { name: "No access" }, { timeout: 8000 })).toBeInTheDocument();
  });

  it("shows a cashier the POS in the Sales module", async () => {
    signIn(CASHIER);
    await renderAt("/sales/pos");
    expect(await screen.findByRole("button", { name: /Switch module — currently Sales/ }, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.queryAllByRole("link", { name: /Sales Orders/ })).toHaveLength(0);
    // A computer that is no counter yet asks which one it is; the bill comes after that.
    expect(await screen.findByRole("heading", { level: 1, name: "Retail Bill" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Which counter is this?" })).toBeInTheDocument();
  });

  // Meeting 2: a job-work unit works from its phone app (its job cards), not the ERP's menus.
  it("lands a job-work unit user on the Unit app, without the dashboard", async () => {
    signIn(JOB_WORKER);
    await renderAt("/");
    await waitFor(() => expect(window.location.pathname).toBe("/unit-app"), { timeout: 8000 });
    expect(screen.queryByRole("link", { name: /Stock Overview/ })).not.toBeInTheDocument();
  });

  it("renders a print route without the sidebar and header", async () => {
    signIn(OWNER);
    await renderAt("/print/invoices/5");
    expect(await screen.findByRole("button", { name: /Print/ })).toBeDisabled();
    expect(screen.queryByRole("link", { name: /Stock Overview/ })).not.toBeInTheDocument();
  });

  it("shows the in-shell 404 for an unknown address", async () => {
    signIn(OWNER);
    await renderAt("/no/such/page");
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
  });

  it("exposes the 8 consolidated Sales sidebar items for owner without the 7 folded pages", async () => {
    signIn(OWNER);
    const { container } = await renderAt("/sales/targets");
    expect(await screen.findByRole("button", { name: /Switch module — currently Sales/ }, { timeout: 8000 })).toBeInTheDocument();
    // The sidebar renders a moment after the module switcher; under a full parallel run it was read before its links existed.
    await waitFor(() => expect(container.querySelectorAll('a[href^="/sales/"]').length).toBeGreaterThanOrEqual(8), { timeout: 8000 });

    const salesLinks = [...container.querySelectorAll('a[href^="/sales/"]')];
    const titles = salesLinks.map((el) => el.textContent?.replace(/\s+/g, " ").trim() ?? "");
    for (const label of [
      "Sales Orders",
      "Customers",
      "Retail Bill",
      "Counter & Cash",
      "Dispatch & Collections",
      "Pricing",
      "Sales Targets",
      "Measurements",
    ]) {
      expect(titles.some((t) => t.includes(label))).toBe(true);
    }
    for (const folded of ["Order Tracking", "Credit Vouchers", "Advances & Refunds", "Sets & Packages"]) {
      expect(titles.some((t) => t === folded)).toBe(false);
    }
  });

  it.each([
    ["/sales/tracking", "/sales/orders", "?view=tracking"],
    ["/sales/students", "/sales/customers", "?view=people"],
    ["/sales/vouchers", "/sales/shifts", "?view=vouchers"],
    ["/sales/advances", "/sales/shifts", "?view=advances"],
    ["/sales/collections?loc=2", "/sales/dispatch", "?loc=2&view=collections"],
    ["/sales/offers", "/sales/prices", "?tab=offers"],
    ["/sales/sets", "/sales/prices", "?tab=sets"],
  ])("redirects legacy route %s to %s%s", async (legacy, targetPath, targetSearch) => {
    signIn(OWNER);
    await renderAt(legacy);
    await waitFor(() => {
      expect(window.location.pathname).toBe(targetPath);
      expect(window.location.search).toBe(targetSearch);
    }, { timeout: 10000 });
  }, 25000);

  it("lets a cashier open consolidated Customers and Collection desk without hitting No access", async () => {
    const fullCashier = makeUser("cashier", [
      "dashboard.view",
      "pos.use",
      "stock.view",
      "students.view",
      "advances.collect",
      "measurements.view",
      "settlements.close",
      "ai.use",
    ]);
    signIn(fullCashier);

    const first = await renderAt("/sales/students");
    expect(await screen.findByRole("heading", { level: 1, name: "Customers" }, { timeout: 8000 })).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname).toBe("/sales/customers"), { timeout: 8000 });
    expect(screen.queryByRole("heading", { name: "No access" })).not.toBeInTheDocument();
    first.unmount();

    await renderAt("/sales/collections");
    expect(await screen.findByRole("heading", { level: 1, name: "Dispatch & Collections" }, { timeout: 8000 })).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname).toBe("/sales/dispatch"), { timeout: 8000 });
    expect(screen.queryByRole("heading", { name: "No access" })).not.toBeInTheDocument();
  });
});
