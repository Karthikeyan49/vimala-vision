import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ScopeProvider } from "@/contexts/ScopeContext";
import { hasPermission, PERMISSIONS, type PermissionKey } from "@/lib/permissions";
import { scopeLocations, scopeSchools, scopeUser } from "@/test/scopeFixtures";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
const apiPutMock = vi.fn();
const searchGlobalMock = vi.fn();
const notifListMock = vi.fn();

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
    refresh: vi.fn(),
  }),
}));

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
    put: (...args: unknown[]) => apiPutMock(...args),
  },
  listFetcher: (path: string, fixed?: Record<string, string>) => (params: Record<string, string>) =>
    apiGetMock(path, { ...fixed, ...params }),
}));

vi.mock("@/lib/api/search", () => ({
  SEARCH_MIN_CHARS: 2,
  searchApi: {
    global: (...args: unknown[]) => searchGlobalMock(...args),
  },
}));

vi.mock("@/lib/api/notifications", () => ({
  notificationsApi: {
    list: (...args: unknown[]) => notifListMock(...args),
    read: vi.fn().mockResolvedValue({}),
    readAll: vi.fn().mockResolvedValue({}),
    clearAll: vi.fn().mockResolvedValue({}),
  },
}));

import Dashboard from "@/pages/dashboard/Dashboard";
import { ApprovalDrawer, formatApprovalValue } from "@/pages/settings/Approvals";
import DataTools, { formatImportFieldValue, normalizeChanges } from "@/pages/settings/DataTools";
import SetupChecklist from "@/pages/settings/SetupChecklist";
import Integrations from "@/pages/settings/Integrations";
import UsersAccess from "@/pages/settings/UsersAccess";
import { GlobalSearch } from "@/components/GlobalSearch";
import { NotificationBell } from "@/components/NotificationBell";

function Harness({
  children,
  path = "/",
  perms = [...PERMISSIONS],
  role = "owner",
}: {
  children: ReactNode;
  path?: string;
  perms?: PermissionKey[];
  role?: typeof scopeUser.role;
}) {
  const user = { ...scopeUser, role, permissions: perms };
  return (
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          isAuthenticated: true,
          user,
          role,
          permissions: perms,
          can: (req) => hasPermission(perms, req),
        }}
      >
        <ScopeProvider>{children}</ScopeProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

describe("P14 Owner dashboard, setup, audit & workspace screens", () => {
  beforeEach(() => {
    cleanup();
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    apiPutMock.mockReset();
    searchGlobalMock.mockReset();
    notifListMock.mockReset();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("Dashboard renders non-clickable metrics when open is null and renders accessible links & approval alerts", async () => {
    apiGetMock.mockResolvedValue({
      data: {
        period: { from: "2026-11-01", to: "2026-11-21", prev_from: "2026-10-01", prev_to: "2026-10-21" },
        metrics: [
          { key: "sales", label: "Sales (counter + orders)", value: 2000, previous: 1000, format: "money", open: "/sales/pos?tab=bills" },
          { key: "counter_cash_upi", label: "Counter cash / UPI", value: 1200, previous: 400, format: "money", detail: "Cash 900.00 · UPI 300.00", open: null },
        ],
        alerts: [{ tone: "danger", text: "2 approval requests waiting for your decision (1 waiting 2+ business days)", open: "/settings/approvals?box=mine" }],
        low_stock: [],
        low_stock_open: "/inventory/stock?location_id=2",
        sales: { current: { total: 2000, counter: 2000, counter_bills: 3, orders: 0, invoices: 0, cash: 900, upi: 300, other_tenders: 800, counter_returns: 0 } },
      },
    });
    render(<Harness perms={["dashboard.view", "pos.use", "stock.view"]}><Dashboard /></Harness>);
    expect(await screen.findByText(/2 approval requests waiting/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /2 approval requests waiting/ })).toHaveAttribute("href", "/settings/approvals?box=mine");
    expect(screen.getByRole("link", { name: /₹2,000/ })).toHaveAttribute("href", "/sales/pos?tab=bills");
    // Counter cash and UPI has open: null, so it is a plain card (not a link or a button).
    expect(screen.getByText("Counter cash and UPI")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Counter cash and UPI/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Counter cash and UPI/ })).toBeNull();
  });

  it("Approvals formats leave days, school job card pieces, source link, and stall close diffs cleanly (GA4C-09)", async () => {
    expect(formatApprovalValue({ kind: "leave", amount: 2.5, payload: null })).toEqual({ label: "Duration", value: "2.5 days" });
    expect(formatApprovalValue({ kind: "production_plan", amount: null, payload: { revision: 1, total: 982 } })).toEqual({ label: "Planned qty", value: "982 pcs" });

    apiGetMock.mockResolvedValue({
      data: {
        id: 5, request_no: "APR-00005", kind: "production_plan", kind_label: "School job card",
        ref_type: "school_production_plan", ref_id: 12, ref_label: "SPP-0012",
        amount: null, reason: "Season 2026-27 quota", payload: { revision: 1, total: 982 },
        status: "pending_approval", requested_by_name: "Meena", decided_by_name: null, decided_at: null, decision_note: null,
        location_name: null, created_at: "2026-11-20 10:00:00", can_decide: true, age_hours: 3, asked_by_me: false,
      },
    });
    render(<Harness><ApprovalDrawer id={5} onClose={() => {}} /></Harness>);
    const link = await screen.findByRole("link", { name: /Open school job card/ });
    expect(link).toHaveAttribute("href", "/production/plans/12");
    expect(screen.getAllByText("982 pcs").length).toBeGreaterThanOrEqual(1);
  });

  it("DataTools formats import field changes explicitly without [object Object] and shows honest SQL-only backup scope (GA4C-13, GA4C-15)", async () => {
    expect(formatImportFieldValue("credit_limit", 500000)).toContain("5,00,000");
    expect(normalizeChanges([{ field: "credit_limit", from: "50000.00", to: 500000 }])[0]).toEqual({
      field: "credit_limit", from: "50000.00", to: 500000, label: undefined,
    });

    apiGetMock.mockImplementation((path: string) => {
      if (path === "/backup/log") {
        return Promise.resolve({
          data: {
            backups: [],
            min_gap_minutes: 10,
            scope: {
              format: "sql.gz", database_only: true, includes: [], excludes_rows: ["refresh_tokens"],
              not_included: [], uploads_count: 14, uploads_bytes: 204800, has_logo: true,
              encrypted_secrets_present: true, retention_days_recommended: 30,
            },
          },
        });
      }
      return Promise.resolve({ data: { entities: [], max_rows: 2000, jobs: [] } });
    });

    render(<Harness path="/settings/data?tab=backup"><Routes><Route path="/settings/data" element={<DataTools />} /></Routes></Harness>);
    expect(await screen.findByText("Download database backup (SQL)")).toBeInTheDocument();
    expect(screen.getByText(/Not included in the SQL download/)).toBeInTheDocument();
    expect(screen.getByText(/14 file\(s\)/)).toBeInTheDocument();
    expect(screen.getByText(/Full recovery checklist/)).toBeInTheDocument();
  });

  it.each([
    [true, "Encrypted credentials are saved in the database."],
    [false, "No encrypted credentials are saved in the database."],
  ])("reports the saved credentials status (%s) in the full recovery checklist", async (present, message) => {
    apiGetMock.mockResolvedValue({
      data: {
        backups: [],
        min_gap_minutes: 10,
        scope: {
          format: "sql.gz", database_only: true, includes: [], excludes_rows: [], not_included: [],
          uploads_count: 0, uploads_bytes: 0, has_logo: false,
          encrypted_secrets_present: present, retention_days_recommended: 30,
        },
      },
    });
    render(<Harness path="/settings/data?tab=backup"><Routes><Route path="/settings/data" element={<DataTools />} /></Routes></Harness>);
    const checklist = await screen.findByRole("region", { name: "Full recovery checklist" });
    expect(await within(checklist).findByText(message)).toBeInTheDocument();
  });

  it("SetupChecklist switches readiness profiles and shows blockers vs coverage warnings (GA4C-10)", async () => {
    apiGetMock.mockImplementation((_path: string, params?: Record<string, string>) => {
      const prof = params?.profile ?? "all";
      return Promise.resolve({
        data: {
          profile: prof,
          done: prof === "manufacturing" ? 0 : 1,
          total: 1,
          blockers_count: prof === "manufacturing" ? 1 : 0,
          warnings_count: 1,
          ready: prof !== "manufacturing",
          steps: [
            {
              key: "standards", title: "Cutting Standards & Patterns", where: "Manufacturing → Cutting Standards",
              url: "/production/bom", count: prof === "manufacturing" ? 0 : 3, missing: 1,
              done: prof !== "manufacturing", required: true, detail: "3 active cutting standards",
              warnings: ["1 active pattern(s) have no class/gender groups"],
            },
          ],
        },
      });
    });

    render(<Harness path="/settings/setup"><Routes><Route path="/settings/setup" element={<SetupChecklist />} /></Routes></Harness>);
    expect(await screen.findByText("1 warning")).toBeInTheDocument();
    expect(screen.getByText(/1 active pattern\(s\) have no class\/gender groups/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Manufacturing" }));
    await waitFor(() => expect(apiGetMock).toHaveBeenCalledWith("/setup/checklist", { profile: "manufacturing" }));
    expect(await screen.findByText("Blocker")).toBeInTheDocument();
  });

  it("Integrations Business Rules excludes Business Profile fields and links to Business Profile (GA4C-11)", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/settings") {
        return Promise.resolve({
          data: {
            settings: [
              { key: "business_gstin", type: "gstin", label: "GSTIN", value: "33ABCDE1234F1Z5", group: "profile" },
              { key: "po_approval_amount", type: "money", label: "PO approval amount", value: "50000", group: "Purchase" },
            ],
            versions: { business_gstin: 1, po_approval_amount: 1 },
            oversell_policies: [],
            sequences: [],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    render(<Harness path="/settings/integrations?tab=rules"><Routes><Route path="/settings/integrations" element={<Integrations />} /></Routes></Harness>);
    expect(await screen.findByRole("link", { name: "Open Business Profile" })).toHaveAttribute("href", "/settings/business");
    expect(screen.getByText("PO approval amount")).toBeInTheDocument();
    expect(screen.queryByText("GSTIN")).toBeNull();
  });

  it("UsersAccess lets an audit.view-only user view filtered audit log without loading /users (GA4C-16)", async () => {
    apiGetMock.mockImplementation((path: string) => {
      if (path === "/audit-log") {
        return Promise.resolve({
          data: [
            {
              id: 77, created_at: "2026-11-21 12:00:00", user_id: 5, user_name: "Priya",
              action: "login", entity: "users", entity_id: 5, old_value: null, new_value: null,
              changes: [{ field: "api_secret", from: "[REDACTED]", to: "[REDACTED]" }], ip_address: "127.0.0.1",
            },
          ],
          pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
          summary: { facets: { entities: ["users", "settings"], actions: ["login"], users: [{ id: 5, name: "Priya" }] } },
        });
      }
      return Promise.resolve({ data: [], pagination: { page: 1, per_page: 25, total: 0, total_pages: 1 } });
    });

    render(<Harness path="/settings/users" perms={["audit.view"]}><Routes><Route path="/settings/users" element={<UsersAccess />} /></Routes></Harness>);
    expect(await screen.findByText("Priya")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Export CSV/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Invite user/ })).toBeNull();
    expect(apiGetMock).not.toHaveBeenCalledWith("/users", expect.anything());
  });

  it("GlobalSearch displays supported document prefixes and exact-match badge (GA4C-19)", async () => {
    searchGlobalMock.mockResolvedValue([
      { group: "Approvals", title: "APR-00001", subtitle: "Leave request · pending approval", url: "/settings/approvals/1", exact: true },
    ]);
    render(<Harness><GlobalSearch /></Harness>);
    fireEvent.click(screen.getByRole("button", { name: "Search everything" }));
    expect(await screen.findByText(/APR-, TSK-/)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/^Search items/), { target: { value: "APR-00001" } });
    expect(await screen.findByText("APR-00001")).toBeInTheDocument();
    expect(screen.getByText("Exact")).toBeInTheDocument();
  });

  it("NotificationBell renders approval alerts with parseable ISO timestamps (GA4C-08, GA4C-21)", async () => {
    notifListMock.mockResolvedValue({
      data: [
        {
          key: "apr_pending:1", type: "approval_pending", title: "Leave request waiting",
          message: "APR-00001 · asked by Meena", link: "/settings/approvals/1",
          time: new Date(Date.now() - 10 * 60_000).toISOString(), read: false,
        },
      ],
    });
    render(<Harness><NotificationBell /></Harness>);
    const trigger = await screen.findByRole("button", { name: /1 unread/ });
    fireEvent.click(trigger);
    expect(await screen.findByText("Leave request waiting")).toBeInTheDocument();
    expect(screen.getByText("10 min ago")).toBeInTheDocument();
  });

  it("QA2-D12: ApprovalDrawer renders stall_close diffs using label, book_qty, counted_qty and diff_qty", async () => {
    apiGetMock.mockResolvedValue({
      data: {
        id: 22,
        request_no: "APR-00022",
        kind: "stall_close",
        kind_label: "Stall close with a difference",
        ref_type: "stall_event",
        ref_id: 4,
        ref_label: "STL-0004",
        amount: null,
        reason: "Short by 1 shirt at stall count",
        payload: {
          diffs: [
            {
              variant_id: 6,
              label: "Uniform Shirt · 30",
              uom: "pc",
              book_qty: 6,
              counted_qty: 5,
              diff_qty: -1,
            },
          ],
          note: "Missing 1 piece",
          book: { "6": 6 },
        },
        status: "pending_approval",
        requested_by_name: "Store Manager",
        decided_by_name: null,
        decided_at: null,
        decision_note: null,
        location_name: "Vidya Stall",
        created_at: "2026-11-20 10:00:00",
        can_decide: true,
        age_hours: 1,
        asked_by_me: false,
      },
    });

    render(<Harness><ApprovalDrawer id={22} onClose={() => {}} /></Harness>);

    expect(await screen.findByText("Uniform Shirt · 30")).toBeInTheDocument();
    expect(screen.queryByText(/Variant #6/)).toBeNull();
    expect(screen.getByText("6")).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();
    expect(screen.getByText("-1")).toBeInTheDocument();
  });

  it("OA-4: ApprovalDrawer enables Approve/Reject on owner's own request and shows block message for non-owner", async () => {
    const baseRow = {
      id: 31, request_no: "APR-00031", kind: "po_approval", kind_label: "Purchase order above the limit",
      ref_type: "purchase_order", ref_id: 9, ref_label: "PO-0009", amount: 25000, reason: "Season order",
      payload: {}, status: "pending_approval", requested_by_name: "Karthi Owner", decided_by_name: null,
      decided_at: null, decision_note: null, location_name: "Karur Warehouse", created_at: "2026-12-06 10:00:00",
      age_hours: 1, asked_by_me: true,
    };

    apiGetMock.mockResolvedValueOnce({ data: { ...baseRow, can_decide: true } });
    render(<Harness role="owner"><ApprovalDrawer id={31} onClose={() => {}} /></Harness>);
    expect(await screen.findByRole("button", { name: "Approve" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
    expect(screen.queryByText(/someone else decides/)).toBeNull();

    cleanup();
    apiGetMock.mockResolvedValueOnce({ data: { ...baseRow, can_decide: false } });
    render(<Harness role="store_manager"><ApprovalDrawer id={31} onClose={() => {}} /></Harness>);
    expect(await screen.findByText(/You asked for this — someone else decides\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });
});
