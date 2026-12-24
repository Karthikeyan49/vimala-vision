import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { DeskDrawer } from "./Collections";

const perms = vi.hoisted(() => ({ allowed: new Set<string>() }));
const desk = {
  id: 7, so_no: "SO-00007", status: "part_dispatched", customer_name: "Parent Kumar", customer_mobile: "9842012345",
  school_name: "Green Park", order_date: "2026-12-20", required_date: "2026-12-24", collect_from: "2026-12-24",
  collect_location_name: "Karur Shop", origin_location_name: "Namakkal Shop", location_name: "Karur Shop", desk_location_id: 2,
  total: 1000, lines: [{ id: 1, variant_id: 10, item_name: "Shirt", size: "30", uom: "pc", qty: 2, dispatched_qty: 1, open_qty: 1, here_qty: 1, at_point_qty: 1, dhobi_stitch: false, stitch_checked: 0 }],
  student: { id: 9, name: "Arun", phone: "9842012345", dhobi_no: "101", class_name: "5 A" },
  money: { total: 1000, advance: 500, paid: 0, received: 500, balance: 500, by_location: [] },
  payments: [],
  handovers: [{ id: 15, dispatch_no: "DSP-00015", status: "delivered", handover: true, delivered_at: "2026-12-24 10:00:00", location_name: "Karur Shop", items: "1 × Shirt 30", unpaid_allowed: null, unpaid_reason: null }],
  attempts: [], stitch_jobs: [],
};

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ can: (p: string | string[]) => (Array.isArray(p) ? p.some((x) => perms.allowed.has(x)) : perms.allowed.has(p)) }),
}));
vi.mock("@/hooks/useRecord", () => ({ useFetch: () => ({ data: desk, loading: false, error: null, reload: vi.fn() }) }));

it("hides order, dispatch and student links without permission and shows them with permission", () => {
  perms.allowed = new Set();
  const r1 = createMemoryRouter([{ path: "/sales/collections/:id", element: <DeskDrawer id={7} loc={2} onClose={vi.fn()} /> }], { initialEntries: ["/sales/collections/7"] });
  const { unmount } = render(<RouterProvider router={r1} />);
  expect(screen.queryByRole("link", { name: "SO-00007" })).toBeNull();
  expect(screen.queryByRole("link", { name: "DSP-00015" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Arun" })).toBeNull();
  expect(screen.getByRole("button", { name: /Receipt/i })).toBeInTheDocument();
  unmount();

  perms.allowed = new Set(["sales.view", "students.view"]);
  const r2 = createMemoryRouter([{ path: "/sales/collections/:id", element: <DeskDrawer id={7} loc={2} onClose={vi.fn()} /> }], { initialEntries: ["/sales/collections/7"] });
  render(<RouterProvider router={r2} />);
  expect(screen.getByRole("link", { name: "SO-00007" })).toHaveAttribute("href", "/sales/orders/7");
  expect(screen.getByRole("link", { name: "DSP-00015" })).toHaveAttribute("href", "/sales/dispatch/15");
  expect(screen.getByRole("link", { name: "Arun" })).toHaveAttribute("href", "/sales/students/9");
});
