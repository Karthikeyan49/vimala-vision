import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import ManufacturingOverview from "./ManufacturingOverview";
import { StartProduction } from "./StartProduction";

const get = vi.fn();
vi.mock("@/lib/api/admin", () => ({ api: { get: (...args: unknown[]) => get(...args) } }));
vi.mock("@/hooks/useScopedFilter", () => ({ useScopedFilter: (key: string) => [key === "school_id" ? "7" : "9", vi.fn()] }));
const permissions: PermissionKey[] = ["production.view", "production.plan", "production.manage", "production.approve", "replenish.view"];
const overview = {
  counts: { to_issue: 12, at_units: 2, overdue: 1, to_receive: 1, yield_approvals: 1 },
  queues: { to_issue: [{ id: 17, wo_no: "WO-17", school_name: "School A", unit_name: "Erode", status: "released", planned_pcs: 50, good_pcs: 0, expected_return_date: "2026-12-01" }] },
  by_stage: { stitching: 2 },
  plans: { counts: { approval: 1, release: 1 }, queues: { release: [{ id: 8, plan_no: "SPP-8", school_name: "School A", season: "2026-27", status: "approved", totals: { pending_release: 420, in_production: 0, fabric_to_purchase: 1382 }, release_ready: { pieces: 420 } }] } },
  challans: { pending: 3, flagged: 1 }, sample_limit: 8,
};
function mount(children: React.ReactNode, perms = permissions) {
  return render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AuthContext.Provider value={{ ...defaultAuthValue, permissions: perms, can: (p) => hasPermission(perms, p) }}>{children}</AuthContext.Provider></MemoryRouter>);
}
describe("Manufacturing overview and Start production", () => {
  beforeEach(() => { get.mockReset(); get.mockResolvedValue({ data: overview }); });
  it("loads scoped live totals, labels limited samples, and links each action to its document", async () => {
    mount(<ManufacturingOverview />);
    const queue = await screen.findByRole("region", { name: "Issue material to units" });
    expect(queue).toHaveTextContent("12");
    expect(within(queue).getByRole("link", { name: /WO-17/ })).toHaveAttribute("href", "/production/work-orders/17");
    expect(screen.getByRole("link", { name: /SPP-8/ })).toHaveAttribute("href", "/production/plans/8");
    expect(screen.getByText(/up to 8 records/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Settle pending challans/ })).toHaveAttribute("href", "/production/work-orders?section=challans&tab=open");
    expect(get).toHaveBeenCalledWith("/production-overview", { school_id: "7", location_id: "9" });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(get.mock.calls.filter(([path]) => path === "/production-overview")).toHaveLength(2));
  });
  it("shows errors explicitly and hides planning queues and creation choices without permission", async () => {
    get.mockRejectedValue(new Error("Cannot load queues"));
    mount(<ManufacturingOverview />, ["production.view"]);
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot load queues");
    expect(screen.queryByRole("button", { name: "Start production" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "School Job Cards waiting for approval" })).not.toBeInTheDocument();
  });
  it("asks one question and offers the four correct production starts", () => {
    mount(<StartProduction />);
    fireEvent.click(screen.getByRole("button", { name: "Start production" }));
    const dialog = screen.getByRole("dialog", { name: "What are you starting production for?" });
    expect(within(dialog).getByRole("link", { name: /For a school's season/ })).toHaveAttribute("href", "/production/plans/new");
    expect(within(dialog).getByRole("link", { name: /For an order that is short/ })).toHaveAttribute("href", "/production/mrp?sources=orders&choose_order=1");
    expect(within(dialog).getByRole("link", { name: /To refill low stock/ })).toHaveAttribute("href", "/inventory/stock?tab=replenish");
    expect(within(dialog).getByRole("link", { name: /A one-off job/ })).toHaveAttribute("href", "/production/work-orders/new");
    expect(within(dialog).getAllByRole("link")).toHaveLength(4);
  });
  it("keeps destinations permission-gated for a planner", () => {
    mount(<StartProduction />, ["production.plan"]);
    fireEvent.click(screen.getByRole("button", { name: "Start production" }));
    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(screen.getByText("Requires work card management access.")).toBeInTheDocument();
    expect(screen.getByText("Requires replenishment access.")).toBeInTheDocument();
  });
});
