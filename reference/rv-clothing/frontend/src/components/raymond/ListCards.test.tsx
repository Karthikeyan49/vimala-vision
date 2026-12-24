import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { ServerList } from "@/hooks/useServerList";
import { ListShell, type Column } from "./ListShell";

interface Row { id: number; no: string; party: string; note: string; due: string; status: string }
const rows: Row[] = [
  { id: 1, no: "PO-1", party: "Karur Weaves", note: "Call first", due: "24-12-2026", status: "Draft" },
  { id: 2, no: "PO-2", party: "Sri Mills", note: "", due: "", status: "Closed" },
];
const columns: Column<Row>[] = [
  { key: "pick", label: "", render: (r) => <input type="checkbox" aria-label={`Pick ${r.no}`} /> },
  { key: "no", label: "PO no", sortKey: "no", render: (r) => <strong>{r.no}</strong> },
  { key: "party", label: "Supplier", render: (r) => r.party },
  { key: "note", label: "Note", minor: true, render: (r) => r.note || "—" },
  { key: "due", label: "Due", render: (r) => <span>{r.due || "—"}</span> },
  { key: "status", label: "Status", render: (r) => r.status },
  { key: "act", label: "", render: (r) => <button type="button">Settle {r.no}</button> },
];
const list = (over: Partial<ServerList<Row>> = {}) => ({
  rows, pagination: { total: 2, total_pages: 2, page: 1, per_page: 25 }, page: 1, perPage: 25, search: "", sort: "no", dir: "asc", filters: {},
  initialLoading: false, loading: false, isFiltered: false,
  setPage: vi.fn(), setPerPage: vi.fn(), setSearch: vi.fn(), setSort: vi.fn(), toggleSort: vi.fn(), setFilter: vi.fn(), clearFilters: vi.fn(),
  ...over,
}) as unknown as ServerList<Row>;
const mount = (l = list()) => render(
  <MemoryRouter initialEntries={["/list"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes>
      <Route path="/list" element={<ListShell list={l} columns={columns} rowHref={(r) => `/po/${r.id}`} rowLabel={(r) => r.no} rowActions={() => <DropdownMenuItem>Print</DropdownMenuItem>} empty="No orders" searchPlaceholder="Search" />} />
      <Route path="/po/:id" element={<p>Record page</p>} />
    </Routes>
  </MemoryRouter>,
);

const real = window.matchMedia;
beforeEach(() => { localStorage.clear(); window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes("max-width: 639") })) as typeof window.matchMedia; });
afterEach(() => { window.matchMedia = real; });

describe("a list on a phone", () => {
  it("shows cards in place of the table, without the minor and blank facts", () => {
    mount();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    const [first, second] = screen.getAllByRole("listitem");
    for (const t of ["PO-1", "Draft", "Supplier", "Karur Weaves", "Due", "24-12-2026", "Settle PO-1"]) expect(within(first).getByText(t)).toBeInTheDocument();
    expect(within(first).queryByText("Call first")).not.toBeInTheDocument();
    expect(within(second).queryByText("Due")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 more detail" }));
    expect(screen.getByText("Call first")).toBeInTheDocument();
  });

  it("opens the record on a tap, but not from a button, a tick box or the menu", async () => {
    mount();
    fireEvent.click(screen.getByLabelText("Pick PO-1"));
    fireEvent.click(screen.getByRole("button", { name: "Settle PO-1" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for PO-1" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Print" }));
    expect(screen.queryByText("Record page")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Karur Weaves"));
    expect(screen.getByText("Record page")).toBeInTheDocument();
  });

  it("keeps sorting and the pager", () => {
    const l = list();
    mount(l);
    fireEvent.click(screen.getByRole("button", { name: /^Order:/ }));
    expect(l.setSort).toHaveBeenCalledWith("no", "desc");
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(l.setPage).toHaveBeenCalledWith(2);
  });

  it("shows the empty line and the loading state", () => {
    const { unmount } = mount(list({ rows: [] }));
    expect(screen.getByText("No orders")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /more detail/ })).not.toBeInTheDocument();
    unmount();
    const { container } = mount(list({ rows: [], initialLoading: true }));
    expect(container.querySelector("[data-list-cards][aria-busy]")).toBeInTheDocument();
  });

  it("shows the table on a wide screen", () => {
    window.matchMedia = real;
    mount();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(document.querySelector("[data-list-cards]")).toBeNull();
  });
});
