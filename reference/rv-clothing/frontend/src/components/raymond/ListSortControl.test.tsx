import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ListSortControl } from "./ListSortControl";
import { sortDirLabel, sortKindOf } from "./listSortHelpers";
import { MiniTable } from "@/components/erp/MiniTable";
import { useClientSort } from "@/hooks/useClientSort";

const columns = [
  { label: "PO no", sortKey: "po_no" },
  { label: "Order date", sortKey: "date" },
  { label: "Value", sortKey: "value", align: "right" as const },
  { label: "Lines" },
];

describe("ListSortControl — the order in words above a list", () => {
  it("says Newest first for a date sorted descending and flips to Oldest first", () => {
    const onSort = vi.fn();
    render(<ListSortControl columns={columns} sort="date" dir="desc" onSort={onSort} />);
    const btn = screen.getByRole("button", { name: /Order: Newest first\. Change to Oldest first/ });
    expect(btn).toHaveTextContent("Newest first");
    fireEvent.click(btn);
    expect(onSort).toHaveBeenCalledWith("date", "asc");
  });

  it("says Oldest first when ascending", () => {
    render(<ListSortControl columns={columns} sort="date" dir="asc" onSort={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Order: Oldest first/ })).toHaveTextContent("Oldest first");
  });

  it("names figures and text orders in words too", () => {
    expect(sortKindOf(columns[2], "value")).toBe("number");
    expect(sortDirLabel("number", "desc")).toBe("Highest first");
    expect(sortKindOf(columns[0], "po_no")).toBe("text");
    expect(sortDirLabel("text", "asc")).toBe("A → Z");
    expect(sortKindOf({ label: "Received", sortKey: "received" }, "received")).toBe("date");
  });

  it("renders nothing when no column sorts", () => {
    const { container } = render(<ListSortControl columns={[{ label: "Lines" }]} sort="" dir="desc" onSort={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("puts a Newest / Oldest switch above a record's cards on a phone", () => {
    const rows = [{ d: "2026-11-01", n: "A" }, { d: "2026-11-15", n: "B" }, { d: "2026-10-20", n: "C" }];
    const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(350);
    const content = vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(510);
    try {
      render(<MiniTable rows={rows} defaultSort="d" defaultDir="desc" columns={[
        { label: "Date", sortKey: "d", render: (r) => r.d },
        { label: "Name", render: (r) => r.n },
      ]} />);
    } finally {
      width.mockRestore();
      content.mockRestore();
    }
    const order = screen.getByRole("button", { name: /Date: Newest first/ });
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("2026-11-15");
    fireEvent.click(order);
    expect(screen.getByRole("button", { name: /Date: Oldest first/ })).toBeInTheDocument();
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("2026-10-20");
  });

  it("lets a client-sorted report table set its order outright (Newest / Oldest first)", () => {
    const rows = [{ d: "2026-11-01" }, { d: "2026-11-15" }, { d: "2026-10-20" }, { d: null }];
    const { result } = renderHook(() => useClientSort(rows, { defaultSort: "d", defaultDir: "desc" }));
    expect(result.current.rows.map((r) => r.d)).toEqual(["2026-11-15", "2026-11-01", "2026-10-20", null]);
    act(() => result.current.setOrder("d", "asc"));
    expect(result.current.dir).toBe("asc");
    expect(result.current.rows.map((r) => r.d)).toEqual(["2026-10-20", "2026-11-01", "2026-11-15", null]); // empty dates stay last
  });

  it("before anything is sorted it offers a choice instead of claiming an order", () => {
    const onSort = vi.fn();
    const { rerender } = render(<ListSortControl columns={[{ label: "Date", sortKey: "d" }]} sort="" dir="desc" onSort={onSort} />);
    expect(screen.queryByText(/Z → A|A → Z/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sort by Date" }));
    expect(onSort).toHaveBeenCalledWith("d", "desc");
    rerender(<ListSortControl columns={columns} sort="" dir="desc" onSort={onSort} />);
    expect(screen.getByLabelText("Sort by")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Order:/ })).not.toBeInTheDocument();
  });
});
