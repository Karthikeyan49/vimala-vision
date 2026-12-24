import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import Invoices from "./accounts/Invoices";
import Payments from "./accounts/Payments";
import StaffVisits from "./teams/StaffVisits";
import { MyHr } from "./teams/StaffHr";
import { RequestDrawer } from "./teams/Leave";
import TasksPage from "./teams/Tasks";

const state = vi.hoisted(() => ({
  allowed: true,
  invoices: [] as Record<string, any>[],
  payments: [] as Record<string, any>[],
  requests: [] as Record<string, any>[],
  fieldMe: null as Record<string, any> | null,
  leaveMe: null as Record<string, any> | null,
  leaveDetail: null as Record<string, any> | null,
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ can: () => state.allowed, user: { user_id: 1, role: "owner", all_locations: true }, role: "owner" }),
}));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ stockLocations: [], locations: [], options: () => [], refresh: vi.fn() }),
}));
vi.mock("@/contexts/ScopeContext", () => {
  // One value, like the real provider: a new `scope` object on every render made useServerList's filters change on every render,
  // so the Invoices and Payments lists refetched forever and the tests never ended.
  const value = { scope: { location_id: "", school_id: "" }, set: () => undefined, setMany: () => undefined, clear: () => undefined, active: false, locationTypes: {} };
  return { useScope: () => value };
});
vi.mock("@/lib/workspaceTabs", () => ({ setTabTitle: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/components/UnsavedChangesGuard", () => ({
  useUnsavedChanges: () => ({ markClean: vi.fn() }),
  useDiscardConfirm: () => (fn: () => void) => fn(),
}));
vi.mock("@/components/erp/Screen", () => ({
  Screen: ({ actions, children }: { actions?: ReactNode; children: ReactNode }) => <div>{actions}{children}</div>,
  TabbedList: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FigureRow: () => null,
}));
vi.mock("@/components/raymond/ListExport", () => ({ ListExport: () => null }));
vi.mock("@/hooks/useRecord", () => {
  // Stable results per path and data, like the real hook between renders: a fresh object (and a fresh reload) on every render kept
  // the list pages' effects re-running, so the Invoices and Payments tests never finished.
  const cache = new Map<string, { data: unknown; result: Record<string, unknown> }>();
  const reload = () => undefined;
  const people = [{ id: 1, user_id: 1, name: "Owner" }];
  const stable = (key: string, data: unknown) => {
    const hit = cache.get(key);
    if (hit && hit.data === data) return hit.result;
    const result = { data, loading: false, error: null, reload };
    cache.set(key, { data, result });
    return result;
  };
  return {
    useFetch: (path: string | null) => {
      if (path === "/field/me") return stable(path, state.fieldMe);
      if (path === "/leave/me") return stable(path, state.leaveMe);
      if (path === "/leave/requests/9") return stable(path, state.leaveDetail);
      if (path === "/tasks/people") return stable(path, people);
      return stable(String(path), null);
    },
    useRecord: () => stable("record", null),
  };
});
vi.mock("@/lib/api/admin", async (original) => {
  const actual = await original<typeof import("@/lib/api/admin")>();
  const fetchers: Record<string, () => Promise<unknown>> = {};
  return {
    ...actual,
    // One fetcher per path, like a module-level constant: a new function on every render made the list refetch forever (the test never ended).
    listFetcher: (path: string) => (fetchers[path] ??= async () => {
      const rows = path === "/invoices" ? state.invoices : path === "/payments" ? state.payments : path === "/work-requests" ? state.requests : [];
      return { data: rows, pagination: { page: 1, per_page: 25, total: rows.length, total_pages: 1 }, summary: { counts: {}, totals: {} } };
    }),
    api: {
      get: vi.fn(async () => ({ data: {} })),
      post: vi.fn(async () => ({ data: { id: 1 }, message: "OK" })),
      put: vi.fn(async () => ({ data: { id: 1 }, message: "Saved" })),
    },
  };
});

function Destination() {
  return <output data-testid="destination">{useLocation().pathname}</output>;
}

beforeEach(() => {
  state.allowed = true;
  state.invoices = [];
  state.payments = [];
  state.requests = [];
  state.fieldMe = null;
  state.leaveMe = null;
  state.leaveDetail = null;
});

describe("Edit entry points on list row menus, requests and phone screens", () => {
  it("offers Edit notes in Invoices list row menu for live documents and hides it on cancelled ones", async () => {
    state.invoices = [
      { id: 11, invoice_no: "INV-011", doc_type: "sales", party_name: "School", source_type: "dispatch", source_no: "DP-1", so_no: null, invoice_date: "2026-11-15", due_date: null, total: 100, paid: 0, due: 100, status: "unpaid" },
      { id: 12, invoice_no: "INV-012", doc_type: "sales", party_name: "School", source_type: "dispatch", source_no: "DP-2", so_no: null, invoice_date: "2026-11-15", due_date: null, total: 100, paid: 0, due: 0, status: "cancelled" },
    ];
    render(<MemoryRouter initialEntries={["/accounts/invoices"]}><Routes><Route path="/accounts/invoices" element={<Invoices />} /><Route path="*" element={<Destination />} /></Routes></MemoryRouter>);
    const menus = await screen.findAllByRole("button", { name: /^Actions for/ });
    fireEvent.keyDown(menus[1], { key: "Enter" });
    expect(screen.queryByText("Edit notes")).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    fireEvent.keyDown(menus[0], { key: "Enter" });
    fireEvent.click(await screen.findByText("Edit notes"));
    await waitFor(() => expect(screen.getByTestId("destination")).toHaveTextContent("/accounts/invoices/11/edit"));
  });

  it("offers Edit references in Payments list row menu for posted payments only", async () => {
    state.payments = [
      { id: 21, payment_no: "PAY-021", direction: "in", payment_date: "2026-11-15", party_name: "School", method: "bank", reference: "NEFT-1", amount: 500, unallocated: 0, status: "posted", notes: null },
      { id: 22, payment_no: "PAY-022", direction: "in", payment_date: "2026-11-15", party_name: "School", method: "cash", reference: null, amount: 200, unallocated: 0, status: "void", notes: null },
    ];
    render(<MemoryRouter initialEntries={["/accounts/payments?tab=payments"]}><Routes><Route path="/accounts/payments" element={<Payments />} /><Route path="*" element={<Destination />} /></Routes></MemoryRouter>);
    expect(await screen.findByText("PAY-021")).toBeInTheDocument();
    const menus = screen.getAllByRole("button", { name: /^Actions for/ });
    expect(menus).toHaveLength(1);
    fireEvent.keyDown(menus[0], { key: "Enter" });
    fireEvent.click(await screen.findByText("Edit references"));
    await waitFor(() => expect(screen.getByTestId("destination")).toHaveTextContent("/accounts/payments/21/edit"));
  });

  it("links directly to trip edit on StaffVisits phone screen for an open trip", async () => {
    state.fieldMe = {
      me: { id: 1, name: "Agent", role_title: "Field" },
      trip: { id: 7, status: "open", trip_date: "2026-11-16", start_at: "2026-11-16 09:00:00", start_km: 120, start_lat: null, start_lng: null, vehicle: "Car" },
      visits: [],
      today: { km: 0, visits: 0, trips: 1 },
      month: { km: 0, visits: 0, days: 1 },
    };
    render(<MemoryRouter initialEntries={["/staff-app/visits"]}><StaffVisits /></MemoryRouter>);
    const edit = await screen.findByRole("link", { name: "Edit" });
    expect(edit).toHaveAttribute("href", "/staff-app/trips/7/edit");
  });

  it("reaches phone leave edit from StaffHr My Leave into RequestDrawer", async () => {
    state.leaveMe = {
      me: { id: 1 },
      year: 2026,
      balances: [],
      holidays: [],
      requests: [{ id: 9, req_no: "LV-009", type_name: "Casual", days: 1, from_date: "2026-11-20", to_date: "2026-11-20", status: "pending_approval" }],
    };
    state.leaveDetail = {
      id: 9, req_no: "LV-009", staff_id: 1, staff_name: "Staff", type_name: "Casual", paid: true,
      from_date: "2026-11-20", to_date: "2026-11-20", days: 1, half_day: false, reason: "Errand", status: "pending_approval",
      can_edit: true, can_decide: false, can_cancel: true, approval: null, created_at: "2026-11-16 09:00:00",
    };
    render(<MemoryRouter initialEntries={["/staff-app/me"]}><Routes><Route path="/staff-app/me" element={<MyHr />} /></Routes></MemoryRouter>);
    expect((await screen.findByText("Casual · 1 day")).closest("a")).toHaveAttribute("href", "/staff-app/leave/9");

    render(<MemoryRouter initialEntries={["/staff-app/leave/9"]}><Routes><Route path="/staff-app/leave/:id" element={<RequestDrawer id={9} onClose={() => undefined} onChanged={() => undefined} />} /></Routes></MemoryRouter>);
    const edit = await screen.findByRole("link", { name: "Edit" });
    expect(edit).toHaveAttribute("href", "/staff-app/leave/9/edit");
  });

  it("offers Edit on Work Requests list and navigates to /teams/tasks/requests/:id/edit", async () => {
    state.requests = [
      { id: 5, request_no: "WR-005", type: "material", type_label: "Material", title: "Need thread", reason: null, impact: null, task_id: null, task_no: null, task_title: null, job_card_no: null, work_order_id: null, raised_by_staff_id: 1, raised_by_name: "Owner", decision_staff_id: null, decided_by_name: null, decision_note: null, actions_taken: null, with: null, escalated: false, required_by: null, status: "pending", created_by: 1, created_at: "2026-11-16 09:00:00" },
    ];
    render(<MemoryRouter initialEntries={["/teams/tasks?tab=requests"]}><Routes><Route path="/teams/tasks" element={<TasksPage />} /><Route path="*" element={<Destination />} /></Routes></MemoryRouter>);
    const menu = await screen.findByRole("button", { name: "Actions for WR-005" });
    fireEvent.keyDown(menu, { key: "Enter" });
    fireEvent.click(await screen.findByText("Edit"));
    await waitFor(() => expect(screen.getByTestId("destination")).toHaveTextContent("/teams/tasks/requests/5/edit"));
  });

  it("opens Work Request detail page when clicking a row on Work Requests list", async () => {
    state.requests = [
      { id: 5, request_no: "WR-005", type: "material", type_label: "Material", title: "Need thread", reason: null, impact: null, task_id: null, task_no: null, task_title: null, job_card_no: null, work_order_id: null, raised_by_staff_id: 1, raised_by_name: "Owner", decision_staff_id: null, decided_by_name: null, decision_note: null, actions_taken: null, with: null, escalated: false, required_by: null, status: "pending", created_by: 1, created_at: "2026-11-16 09:00:00" },
    ];
    render(<MemoryRouter initialEntries={["/teams/tasks?tab=requests"]}><Routes><Route path="/teams/tasks" element={<TasksPage />} /><Route path="*" element={<Destination />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByText("WR-005"));
    await waitFor(() => expect(screen.getByTestId("destination")).toHaveTextContent("/teams/tasks/requests/5"));
  });
});
