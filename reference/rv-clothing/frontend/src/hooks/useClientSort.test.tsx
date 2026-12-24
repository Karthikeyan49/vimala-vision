import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MiniTable } from "@/components/erp/MiniTable";
import { compareClientValues, useClientSort } from "@/hooks/useClientSort";

interface SampleRow {
  id: number;
  label: string;
  date: string | null | undefined;
  amount: number | string | null;
}

const SAMPLE_ROWS: SampleRow[] = [
  { id: 1, label: "Mid date", date: "2026-04-10", amount: "120.50" },
  { id: 2, label: "Missing null", date: null, amount: null },
  { id: 3, label: "Newest datetime", date: "2026-04-18 14:30:00", amount: 95 },
  { id: 4, label: "Empty string", date: "", amount: "" },
  { id: 5, label: "Oldest date", date: "2026-04-02T09:00:00Z", amount: 500 },
  { id: 6, label: "Same day earlier", date: "2026-04-18 08:15:00", amount: 25 },
];

describe("useClientSort", () => {
  it("sorts newest first by default and puts null/empty values last in both directions", () => {
    const { result } = renderHook(() =>
      useClientSort(SAMPLE_ROWS, {
        defaultSort: "date",
        defaultDir: "desc",
        tieBreaker: (r) => r.id,
      }),
    );

    expect(result.current.sort).toBe("date");
    expect(result.current.dir).toBe("desc");
    expect(result.current.rows.map((r) => r.id)).toEqual([3, 6, 1, 5, 4, 2]);

    act(() => result.current.toggleSort("date"));
    expect(result.current.dir).toBe("asc");
    // Oldest first, while missing values remain at the end.
    expect(result.current.rows.map((r) => r.id)).toEqual([5, 1, 6, 3, 2, 4]);
  });

  it("preserves original order when defaultSort is null until a column is clicked", () => {
    const { result } = renderHook(() =>
      useClientSort(SAMPLE_ROWS, {
        defaultSort: null,
        defaultDir: "desc",
      }),
    );

    expect(result.current.sort).toBeUndefined();
    expect(result.current.rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6]);

    act(() => result.current.toggleSort("amount"));
    expect(result.current.sort).toBe("amount");
    expect(result.current.dir).toBe("desc");
    expect(result.current.rows.map((r) => r.id)).toEqual([5, 1, 3, 6, 2, 4]);
  });

  it("compares ISO dates, datetimes, numeric strings, and nulls correctly", () => {
    expect(compareClientValues("2026-04-01", "2026-04-01 10:00:00", "asc")).toBeLessThan(0);
    expect(compareClientValues("2026-04-01 10:00:00", "2026-04-01", "desc")).toBeLessThan(0);
    expect(compareClientValues(null, "2026-04-01", "asc")).toBeGreaterThan(0);
    expect(compareClientValues(null, "2026-04-01", "desc")).toBeGreaterThan(0);
    expect(compareClientValues("1200.00", "95.00", "asc")).toBeGreaterThan(0);
  });

  it("renders MiniTable with active aria-sort and header toggle", () => {
    render(
      <MiniTable
        rows={SAMPLE_ROWS.slice(0, 4)}
        defaultSort="date"
        defaultDir="desc"
        columns={[
          { label: "Item", render: (r) => r.label },
          { label: "Date", sortKey: "date", render: (r) => r.date || "—" },
        ]}
      />,
    );

    const headerBtn = screen.getByRole("button", { name: "Date" });
    expect(headerBtn).toHaveAttribute("aria-sort", "descending");
    const cellsDesc = screen.getAllByRole("row").slice(1).map((tr) => tr.textContent);
    expect(cellsDesc[0]).toContain("Newest datetime");
    expect(cellsDesc[cellsDesc.length - 1]).toContain("Empty string");

    fireEvent.click(headerBtn);
    expect(headerBtn).toHaveAttribute("aria-sort", "ascending");
    const cellsAsc = screen.getAllByRole("row").slice(1).map((tr) => tr.textContent);
    expect(cellsAsc[0]).toContain("Mid date");
    expect(cellsAsc[cellsAsc.length - 1]).toContain("Empty string");
  });
});
