import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addDaysIso, monthStartIso, todayIso } from "@/lib/format";
import Dashboard from "./Dashboard";
import type { DashboardData, Metric } from "./dashboardData";

const h = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), perms: new Set<string>(), scope: { location_id: "", school_id: "" }, user: { name: "Anitha Devi", all_locations: true, locations: [] as { id: number; name: string }[] } }));
vi.mock("@/lib/api/admin", () => ({ api: { get: h.get } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: h.user, can: (p: string) => h.perms.has(p) }) }));
vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => ({ options: () => [{ value: "wholesale", label: "Wholesale" }], locations: [{ id: 2, name: "Karur Shop", is_active: true }], schools: [{ id: 5, name: "Green Park", is_active: true }] }) }));
vi.mock("@/contexts/ScopeContext", () => ({ useScope: () => ({ scope: h.scope, set: h.set }) }));

const t = todayIso();
const m = (key: string, value: number, over: Partial<Metric> = {}): Metric => ({ key, label: key, value, format: "count", open: `/list/${key}`, ...over });
const sum = { cash: 700, upi: 300, other_tenders: 200, cash_refunds: 50, counter: 1200, counter_bills: 3, counter_returns: 100, counter_net_sales: 1100, invoices: 1, total: 3200 };
const base: DashboardData = {
  period: { from: t, to: t, prev_from: t, prev_to: t }, alerts: [], todo: [],
  metrics: [m("sales", 3200, { format: "money", previous: 1000 }), m("counter_cash_upi", 1000, { format: "money", previous: 0 }), m("low_stock", 7), m("transfers", 4)],
  sales: { current: sum, previous: { ...sum, total: 1000 } },
  trend: [{ day: addDaysIso(t, -1)!, counter: 1000, orders: 0, bills: 2, invoices: 0 }, { day: t, counter: 1200, orders: 2000, bills: 3, invoices: 1 }],
};
const owner: DashboardData = {
  ...base,
  metrics: [...base.metrics, m("pending_po", 13, { detail: "4 past ETA" }), m("jobs", 6, { detail: "2 late" }), m("orders_due", 2, { detail: "9 open orders" }),
    m("outstanding", 5300, { format: "money", documents: 6, to_pay: 900, to_pay_open: "/list/to_pay" })],
  trend_open: "/reports/trend", stock_totals: [{ uom: "m", q: 13521.9 }],
  collected: { value: 2500, previous: 100, given_back: 150, open: "/reports/collected", sources: [{ key: "counter", label: "At the counter", value: 1500, open: "/reports/tenders" }, { key: "payments", label: "On orders and invoices", value: 1000, open: "/list/payments" }, { key: "advances", label: "Student advances", value: 0, open: "/x" }] },
  modes: [{ mode: "cash", label: "Cash", value: 1500 }, { mode: "bank", label: "Bank transfer", value: 1000 }],
  by_location: { rows: [{ name: "Karur Shop", value: 3100, documents: 4, open: "/reports/shop-2" }], count: 1, total: 3100, returns: 100, open: "/reports/shops" },
  top_items: { rows: [{ name: "White shirt", sku: "S", uom: "pc", qty: 8, value: 3100, open: "/reports/item-9" }], count: 1, total: 3100, open: "/reports/items" },
  by_school: { rows: [{ id: 5, name: "Green Park", value: 800, open: "/reports/school-5" }], count: 1, total: 800, open: "/reports/schools" },
};

const Where = () => <output data-testid="where">{useLocation().pathname + useLocation().search}</output>;
const show = (data: DashboardData, path = "/") => {
  h.get.mockResolvedValue({ data });
  return render(<MemoryRouter initialEntries={[path]}><Dashboard /><Where /></MemoryRouter>);
};
const asked = () => h.get.mock.lastCall?.[1] as Record<string, string | undefined>;
const link = (name: RegExp) => screen.getByRole("link", { name });

beforeEach(() => {
  h.get.mockReset(); h.set.mockReset();
  h.perms = new Set(["pos.use", "sales.manage", "purchase.manage", "purchase.receive"]);
  h.scope = { location_id: "", school_id: "" };
  h.user = { name: "Anitha Devi", all_locations: true, locations: [] };
});
afterEach(() => vi.useRealTimers());

it("opens on today and shows the four figures, each opening its list", async () => {
  show(owner);
  expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(/^Good (morning|afternoon|evening), Anitha$/);
  expect(asked()).toMatchObject({ from: t, to: t });
  expect(await screen.findByText("Sales")).toBeInTheDocument();
  const cards = [...document.querySelectorAll("[data-stat-card]")];
  expect(cards.map((c) => c.getAttribute("href"))).toEqual(["/list/sales", "/reports/collected", "/list/outstanding", "/list/low_stock"]);
  expect(cards[0]).toHaveTextContent("₹3,200"); expect(cards[0]).toHaveTextContent("3 bills, 1 invoice"); expect(cards[0]).toHaveTextContent("₹3,100 after returns");
  // Today is not over: yesterday is named, not compared in per cent.
  expect(cards[0]).toHaveTextContent("Yesterday, the whole day: ₹1,000"); expect(cards[0]).not.toHaveTextContent("%");
  expect(cards[1]).toHaveTextContent("After ₹150 given back");
  expect(cards[2]).toHaveTextContent("6 invoices not fully paid");
});

it("keeps the other figures of the old dashboard under Open work, with their lists", async () => {
  show(owner);
  await screen.findByText("Open work");
  // Read once: asking for a link by its role goes through the whole page every time.
  const links = screen.getAllByRole("link");
  const link = (name: RegExp) => { const hit = links.filter((a) => name.test(a.textContent ?? "")); expect(hit, String(name)).toHaveLength(1); return hit[0]; };
  for (const [name, to] of [[/Orders due in 7 days.*9 open orders.*2/, "/list/orders_due"], [/Open work cards.*2 late.*6/, "/list/jobs"], [/Orders waiting for goods.*4 late.*13/, "/list/pending_po"], [/Transfers on the way.*4/, "/list/transfers"], [/To pay to suppliers.*₹900/, "/list/to_pay"], [/Stock on hand.*13,521\.9 m/, "/inventory/stock"]] as const)
    expect(link(name)).toHaveAttribute("href", to);
  expect(link(/At the counter.*₹1,500/)).toHaveAttribute("href", "/reports/tenders");
  expect(screen.queryByText("Student advances")).toBeNull();
  expect(link(/Karur Shop/)).toHaveAttribute("href", "/reports/shop-2");
  expect(link(/White shirt.*8 pcs/)).toHaveAttribute("href", "/reports/item-9");
  expect(link(/Green Park/)).toHaveAttribute("href", "/reports/school-5");
});

it("shows a cashier only the counter's own figures and buttons", async () => {
  h.perms = new Set(["pos.use"]);
  h.user = { name: "Karur Cashier", all_locations: false, locations: [{ id: 2, name: "Karur Shop" }] };
  show(base);
  await screen.findByText("Counter cash and UPI");
  expect(screen.getByRole("button", { name: "New bill" })).toBeInTheDocument();
  for (const b of ["New sales order", "New purchase order", "Receive goods"]) expect(screen.queryByRole("button", { name: b })).toBeNull();
  for (const x of ["Collected", "To collect", "Sales by shop", "Top items", "Sales by school"]) expect(screen.queryByText(x)).toBeNull();
  expect(screen.getByText(/· Karur Shop$/)).toBeInTheDocument();
  expect(screen.getByText("Card, voucher, on account")).toBeInTheDocument();
  expect(link(/Counter sales after returns ?₹1,100/)).toHaveAttribute("href", "/list/counter_cash_upi");
});

it("works for a person with no sales at all", async () => {
  h.perms = new Set();
  show({ ...base, sales: undefined, trend: undefined, metrics: [m("low_stock", 0), m("transfers", 1)] });
  expect(await screen.findByText("Nothing is waiting for you.")).toBeInTheDocument();
  expect(screen.queryByText("Sales by day")).toBeNull();
  expect(screen.queryByText("How customers paid")).toBeNull();
  expect(screen.queryByRole("button", { name: "New bill" })).toBeNull();
});

it("puts approvals first, late work next, and news last", async () => {
  show({ ...owner, alerts: [{ key: "decided", tone: "info", text: "1 of your requests was decided", open: "/a" }, { key: "approvals", tone: "warning", text: "2 approval requests waiting for your decision", open: "/settings/approvals?box=mine" }],
    todo: [{ key: "wo_receive", group: "Make", label: "work card due back from a unit", count: 1, late: true, first: "WO-1 · Unit 1", open: "/production/work-orders/1" }, { key: "low_stock", group: "Move", label: "sizes low in stock", count: 7, late: false, first: "Shirt · 24 · Karur", open: "/low" }] });
  const list = within(await screen.findByRole("region", { name: "Needs attention" })).getAllByRole("link");
  expect(list.map((x) => x.getAttribute("href"))).toEqual(["/settings/approvals?box=mine", "/production/work-orders/1", "/low", "/a"]);
  expect(list[1]).toHaveTextContent("late"); expect(list[2]).not.toHaveTextContent("late");
  expect(list[2]).toHaveTextContent("First: Shirt · 24 · Karur");
});

it("asks for the dates of the strip, of a bar and of the header's location", async () => {
  h.scope = { location_id: "2", school_id: "" };
  show(owner);
  await screen.findByRole("heading", { name: "Sales by day" });
  expect(asked()).toMatchObject({ location_ids: "2" });
  expect(screen.getByText(/· Karur Shop$/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
  await waitFor(() => expect(asked()).toMatchObject({ from: addDaysIso(t, -6), to: t }));
  await waitFor(() => expect(document.querySelector("[data-stat-card]")).toHaveTextContent("220% more than the 7 days before"));
  fireEvent.click(screen.getByRole("button", { name: "This month" }));
  await waitFor(() => expect(asked()).toMatchObject({ from: monthStartIso(), to: t }));
  const yesterday = addDaysIso(t, -1)!;
  fireEvent.click(await screen.findByRole("button", { name: /Sales ₹1,000/ }));
  await waitFor(() => expect(asked()).toMatchObject({ from: yesterday, to: yesterday }));
  expect(screen.getByRole("button", { name: "Yesterday" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByTestId("where")).toHaveTextContent(`from=${yesterday}&to=${yesterday}`);
  fireEvent.click(screen.getByRole("button", { name: "Today" }));
  await waitFor(() => expect(asked()).toMatchObject({ from: t, to: t }));
  expect(screen.getByTestId("where").textContent).toBe("/");
});

it("keeps school and channel behind Filters, and says what is not split by them", async () => {
  h.scope = { location_id: "", school_id: "5" };
  show({ ...owner, collected: null, modes: null, by_location: null }, "/?channel=wholesale");
  await screen.findByText("Counter cash and UPI");
  expect(asked()).toMatchObject({ school_id: "5", channel: "wholesale" });
  expect(screen.getByText(/· Green Park · Wholesale$/)).toBeInTheDocument();
  expect(screen.getByText(/Not split by school or channel/)).toBeInTheDocument();
  expect(screen.getByText("At the counter, for the chosen filters")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Filters (2)" }));
  fireEvent.click(await screen.findByRole("button", { name: "Clear school and channel" }));
  expect(h.set).toHaveBeenCalledWith("school_id", "");
  await waitFor(() => expect(asked().channel).toBeUndefined());
});

it("shows its shape while loading, and an error with a way to try again", async () => {
  h.get.mockRejectedValueOnce(new Error("No connection"));
  render(<MemoryRouter><Dashboard /></MemoryRouter>);
  expect(screen.getByRole("status", { name: "Loading the dashboard" })).toBeInTheDocument();
  expect(await screen.findByRole("alert")).toHaveTextContent("could not load");
  h.get.mockResolvedValue({ data: owner });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Collected")).toBeInTheDocument();
});
