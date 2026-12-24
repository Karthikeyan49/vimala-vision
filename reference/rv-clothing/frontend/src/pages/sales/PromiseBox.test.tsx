import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PromiseBox } from "./PromiseBox";

describe("PromiseBox", () => {
  it("renders full breakdown when unit capacity is known and fabric arrives on a PO", () => {
    render(
      <PromiseBox
        requiredDate="2027-01-15"
        promise={{
          earliest: "2027-01-12",
          buffer_days: 7,
          all_in_stock: false,
          capacity_known: true,
          reasons: [],
          lines: [
            {
              variant_id: 11,
              label: "Uniform Shirt · 30",
              short: 120,
              source: "production",
              fabric_date: "2027-01-02",
              fabric_source: "po",
              po_no: "PO-0023",
              production_days: 4,
              working_days: 3,
              queued_pcs: 340,
              capacity_per_day: 250,
              units_count: 3,
            },
          ],
        }}
      />,
    );

    expect(screen.getByText(/12-01-2027/)).toBeInTheDocument();
    expect(screen.getByText(/\+ 7 days buffer/)).toBeInTheDocument();
    expect(screen.getByText(/Uniform Shirt · 30 — 120 to make: 340 pcs queued at 3 units \(250\/day\) → 3 working days \(4 calendar days\); fabric on PO-0023 due 02-01-2027/)).toBeInTheDocument();
  });

  it("renders 14-day fallback and guidance when unit capacity is not set", () => {
    render(
      <PromiseBox
        requiredDate="2027-01-05"
        promise={{
          earliest: "2027-01-22",
          buffer_days: 7,
          all_in_stock: false,
          capacity_known: false,
          reasons: [
            "Uniform Shirt · 30: 10 to produce (about 14 days)",
            "unit capacity not set — using a 14-day estimate; set it in Settings → Locations",
            "Uniform Shirt · 30: 12 free at Karur Warehouse & Office — a transfer is faster",
          ],
          lines: [
            {
              variant_id: 11,
              label: "Uniform Shirt · 30",
              short: 10,
              source: "production",
              fabric_date: null,
              fabric_source: null,
              po_no: null,
              production_days: 14,
              working_days: null,
              queued_pcs: 0,
              capacity_per_day: null,
              units_count: 0,
            },
          ],
        }}
      />,
    );

    const box = screen.getByText(/Can be ready by:/).closest("div");
    expect(box).toHaveClass("border-warning/35");
    expect(screen.getByText(/~14 days production \(unit capacity not set\); fabric in stock/)).toBeInTheDocument();
    expect(screen.getByText(/unit capacity not set — using a 14-day estimate; set it in Settings → Locations/)).toBeInTheDocument();
    expect(screen.getByText(/12 free at Karur Warehouse & Office — a transfer is faster/)).toBeInTheDocument();
  });

  it("renders all-in-stock and bought-item PO breakdowns cleanly", () => {
    const { rerender } = render(
      <PromiseBox
        requiredDate="2027-01-20"
        promise={{
          earliest: "2027-01-10",
          buffer_days: 7,
          all_in_stock: true,
          capacity_known: false,
          reasons: [],
          lines: [],
        }}
      />,
    );
    expect(screen.getByText(/10-01-2027/)).toBeInTheDocument();
    expect(screen.getByText(/all in stock/)).toBeInTheDocument();

    rerender(
      <PromiseBox
        requiredDate="2027-01-20"
        promise={{
          earliest: "2027-01-18",
          buffer_days: 7,
          all_in_stock: false,
          capacity_known: true,
          reasons: [],
          lines: [
            {
              variant_id: 22,
              label: "School Belt",
              short: 25,
              source: "purchase",
              fabric_date: "2027-01-11",
              fabric_source: "po",
              po_no: "PO-0044",
              production_days: 0,
              working_days: null,
              queued_pcs: 0,
              capacity_per_day: null,
            },
          ],
        }}
      />,
    );
    expect(screen.getByText(/School Belt — 25 to purchase: on PO-0044 due 11-01-2027/)).toBeInTheDocument();
  });
});
