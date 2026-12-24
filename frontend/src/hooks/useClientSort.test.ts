import { describe, expect, it } from "vitest";
import { sortRows } from "@/hooks/useClientSort";

interface Row {
  name: string;
  amount: number | null;
  due: string | null;
}

const rows: Row[] = [
  { name: "Bravo",   amount: 100,  due: "2026-03-01" },
  { name: "alpha",   amount: 9,    due: null },
  { name: "Charlie", amount: null, due: "2026-01-15" },
  { name: "delta",   amount: 20,   due: "2026-02-01" },
];

const names = (r: Row[]) => r.map((x) => x.name);

describe("client-side table sorting", () => {
  it("orders numbers numerically, not as text", () => {
    // The bug this guards: "100" < "20" < "9" as strings.
    const asc = sortRows(rows, (r) => r.amount, "asc");
    expect(asc.map((r) => r.amount)).toEqual([9, 20, 100, null]);
  });

  it("orders text case-insensitively, the way a reader scans a column", () => {
    expect(names(sortRows(rows, (r) => r.name, "asc"))).toEqual(["alpha", "Bravo", "Charlie", "delta"]);
  });

  it("sinks blanks to the bottom in BOTH directions", () => {
    // Flipping to descending to find the largest amounts must not fill the
    // first screen with the rows that have no amount at all.
    expect(sortRows(rows, (r) => r.amount, "asc").at(-1)?.amount).toBeNull();
    expect(sortRows(rows, (r) => r.amount, "desc").at(-1)?.amount).toBeNull();

    expect(sortRows(rows, (r) => r.due, "asc").at(-1)?.due).toBeNull();
    expect(sortRows(rows, (r) => r.due, "desc").at(-1)?.due).toBeNull();
  });

  it("reverses only the real values when descending", () => {
    expect(sortRows(rows, (r) => r.amount, "desc").map((r) => r.amount)).toEqual([100, 20, 9, null]);
  });

  it("sorts ISO dates chronologically", () => {
    const asc = sortRows(rows, (r) => r.due, "asc");
    expect(asc.slice(0, 3).map((r) => r.due)).toEqual(["2026-01-15", "2026-02-01", "2026-03-01"]);
  });

  it("treats an empty string as blank, not as the smallest value", () => {
    const withEmpty: Row[] = [{ name: "", amount: 5, due: null }, ...rows];
    expect(names(sortRows(withEmpty, (r) => r.name, "asc")).at(-1)).toBe("");
  });

  it("never reorders the caller's array in place", () => {
    const original = [...rows];
    sortRows(rows, (r) => r.amount, "desc");
    expect(rows).toEqual(original);
  });
});
