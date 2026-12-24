import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** PB1 — the piece-rate pay type, the seven teams, the weekly wage run, piece wages, pending overtime and the advance return. */

const state = vi.hoisted(() => ({
  run: null as Record<string, unknown> | null,
  advance: null as Record<string, unknown> | null,
  posts: [] as { url: string; body: Record<string, unknown> }[],
}));

vi.mock("@/lib/confirm", () => ({ confirmAction: vi.fn().mockResolvedValue(true) }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ can: () => true, user: { user_id: 1, role: "owner" } }),
}));
vi.mock("@/hooks/useRecord", () => ({
  useFetch: (path: string | null) => {
    if (!path) return { data: null, loading: false, error: null, reload: vi.fn() };
    if (path.startsWith("/payroll/runs/")) return { data: state.run, loading: false, error: null, reload: vi.fn() };
    if (path.startsWith("/salary-advances/")) return { data: state.advance, loading: false, error: null, reload: vi.fn() };
    if (path === "/payroll/accounts") return { data: [{ id: 1, code: "CASH", name: "Cash in hand", type: "cash" }], loading: false, error: null, reload: vi.fn() };
    return { data: [], loading: false, error: null, reload: vi.fn() };
  },
  useRecord: () => ({ data: null, loading: false, error: null, reload: vi.fn() }),
}));
vi.mock("@/lib/api/admin", () => ({
  api: {
    get: async () => ({ data: [], message: "" }),
    post: async (url: string, body: Record<string, unknown>) => {
      state.posts.push({ url, body });
      return { data: {}, message: "ok" };
    },
    put: async () => ({ data: {}, message: "ok" }),
    delete: async () => ({ data: {}, message: "ok" }),
  },
  listFetcher: () => async () => ({ data: [], meta: {} }),
}));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ data: {}, loading: false, locations: [], stockLocations: [], posLocations: [], schools: [], options: () => [], label: (_: string, v: string) => v }),
}));

import { AdvanceDrawer, RunDrawer } from "./Payroll";
import { StaffForm, newStaff } from "./Staff";

const line = {
  id: 7, staff_id: 3, staff_code: "ST-3", staff_name: "Murugan", designation: "Tailor", salary_type: "piece_rate", monthly_salary: 0, daily_rate: 0, days_in_month: 30,
  present: 0, half_days: 0, paid_leave: 0, holidays: 0, week_offs: 0, absent: 0, lop_days: 0, paid_days: 0, gross_earned: 0, piece_wages: 1250, piece_count: 250,
  commission: 0, overtime_minutes: 0, pending_overtime_minutes: 90, overtime_amount: 0, other_earnings: 0, advance_recovery: 0, pf_pct: 0, pf: 0, esi_pct: 0, esi: 0,
  other_deductions: 0, net_pay: 1250, paid: false, paid_at: null, paid_via: null, account_name: null, notes: null, outstanding: 0, bank_account: null, bank_ifsc: null,
};

function weeklyRun(over: Record<string, unknown> = {}) {
  return {
    id: 4, run_no: "WGR-0004", month: "2026-11", month_label: "November 2026", pay_cycle: "weekly", period_from: "2026-11-09", period_to: "2026-11-14", status: "draft",
    staff_count: 1, total_earnings: 1250, total_deductions: 0, total_net: 1250, created_by_name: "Owner", created_at: "2026-11-16 10:00:00", generated_at: "2026-11-16 10:00:00",
    lines: [line], paid_count: 0, unpaid_net: 1250, attendance_changed: 0, has_missing_bank: false, finalised_by_name: null, finalised_at: null, paid_by_name: null, ...over,
  };
}

const advance = (over: Record<string, unknown> = {}) => ({
  id: 9, adv_no: "SA-0009", staff_id: 3, staff_name: "Murugan", staff_code: "ST-3", amount: 5000, instalment: 1000, recovered_amount: 1000, outstanding: 4000,
  given_on: "2026-10-01", method: "cash", status: "active", reason: "Medical", can_return: true, can_decide: false, recoveries: [], returns: [], ...over,
});

beforeEach(() => { state.posts = []; });
afterEach(cleanup);

describe("Staff — pay type and teams", () => {
  it("offers all seven teams and the piece-rate pay type, and says what piece rate means", async () => {
    render(<MemoryRouter><StaffForm start={newStaff({ name: "Asha" })} onClose={() => {}} onDone={() => {}} /></MemoryRouter>);
    const team = await screen.findByRole("radiogroup", { name: "Team" });
    for (const t of ["Sales", "Operations", "Production", "Marketing", "Design", "Accounts", "Other"]) expect(within(team).getByText(t)).toBeTruthy();
    fireEvent.click(screen.getByText("Piece rate (stage wages)"));
    expect(await screen.findByText(/paid for the pieces they finish at work card stages/i)).toBeTruthy();
    expect(screen.queryByText(/monthly salary \(/i)).toBeNull();
    expect(screen.queryByText(/daily wage \(/i)).toBeNull();
  });
});

describe("Payroll — a weekly wage run", () => {
  it("shows the days of the week, piece wages and the overtime that is waiting for approval", async () => {
    state.run = weeklyRun();
    render(<MemoryRouter><RunDrawer id={4} onClose={() => {}} onChanged={() => {}} /></MemoryRouter>);
    expect(await screen.findByText(/wage run/i)).toBeTruthy();
    expect(screen.getByText(/WGR-0004 · Weekly/)).toBeTruthy();
    expect(screen.getByText(/piece wages \(250 pcs\)/i)).toBeTruthy();
    expect(screen.getAllByText(/1,250/).length).toBeGreaterThan(0);
    expect(screen.getByText(/90 min of overtime \(1 person\) waits for approval and is not paid/i)).toBeTruthy();
  });

  it("does not warn about overtime once the run is finalised", async () => {
    state.run = weeklyRun({ status: "finalised", lines: [line] });
    render(<MemoryRouter><RunDrawer id={4} onClose={() => {}} onChanged={() => {}} /></MemoryRouter>);
    await screen.findByText(/wage run/i);
    expect(screen.queryByText(/waits for approval and is not paid/i)).toBeNull();
  });
});

describe("Salary advances — recording a return", () => {
  it("offers Record return (not Cancel) for an advance that was paid out, and posts the return", async () => {
    state.advance = advance();
    render(<MemoryRouter><AdvanceDrawer id={9} onClose={() => {}} onChanged={() => {}} /></MemoryRouter>);
    const open = await screen.findByRole("button", { name: /record return/i });
    expect(screen.queryByRole("button", { name: /^cancel$/i })).toBeNull();
    fireEvent.click(open);
    fireEvent.change(await screen.findByLabelText(/amount returned/i), { target: { value: "1500" } });
    fireEvent.change(screen.getByLabelText(/^reason/i), { target: { value: "Handed back in cash" } });
    fireEvent.click(screen.getByRole("button", { name: /record the return/i }));
    await waitFor(() => expect(state.posts.length).toBe(1));
    expect(state.posts[0].url).toBe("/salary-advances/9/return");
    expect(state.posts[0].body).toMatchObject({ amount: "1500", method: "cash", reason: "Handed back in cash" });
  });

  it("shows no Record return for an advance that is fully settled, and lists what was paid back", async () => {
    state.advance = advance({ status: "recovered", can_return: false, outstanding: 0, returns: [{ id: 1, amount: 4000, returned_on: "2026-11-10", method: "cash", reason: "Left the job", account_name: "Cash in hand", returned_by_name: "Owner" }] });
    render(<MemoryRouter><AdvanceDrawer id={9} onClose={() => {}} onChanged={() => {}} /></MemoryRouter>);
    await screen.findByText("SA-0009");
    expect(screen.queryByRole("button", { name: /record return/i })).toBeNull();
    expect(screen.getByText("Paid back directly")).toBeTruthy();
    expect(screen.getByText("Left the job")).toBeTruthy();
  });
});
