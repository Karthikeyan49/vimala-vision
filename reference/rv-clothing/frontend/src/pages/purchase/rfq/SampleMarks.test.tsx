import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { formatApprovedSampleLine } from "../poTypes";
import { SampleMarks, type SampleMarksData } from "./SampleMarks";

const checkedSample: SampleMarksData = {
  id: 10,
  sample_no: "SMP-26-0010",
  sample_ref: "Swatch-A",
  status: "approved",
  score: 4.5,
  received_on: "2026-09-10",
  checked_at: "2026-09-12 14:30:00",
  checked_by_name: "Priya",
  notes: "Handfeel matches swatch",
  checks: [
    { criterion: "gsm", label: "GSM", value: "180", ok: true },
    { criterion: "shrinkage", label: "Shrinkage", value: "3%", ok: false },
  ],
};

describe("SampleMarks", () => {
  it("renders score, pass/fail chips, checker, and notes in full mode", () => {
    render(<SampleMarks sample={checkedSample} size="full" />);
    expect(screen.getByText(/4\.5\/5/)).toBeInTheDocument();
    expect(screen.getByText("✓ GSM 180")).toBeInTheDocument();
    expect(screen.getByText("✗ Shrinkage 3%")).toBeInTheDocument();
    expect(screen.getByText(/Priya/)).toBeInTheDocument();
    expect(screen.getByText("Handfeel matches swatch")).toBeInTheDocument();
  });

  it("renders a visible Quality line and criterion marks without hover in compact mode", () => {
    render(<SampleMarks sample={checkedSample} size="compact" />);
    expect(screen.getByText("Quality:")).toBeInTheDocument();
    expect(screen.getByText(/4\.5\/5/)).toBeInTheDocument();
    expect(screen.getByText("✓ GSM 180")).toBeInTheDocument();
    expect(screen.getByText("✗ Shrinkage 3%")).toBeInTheDocument();
  });

  it("shows Not checked yet when sample is requested or received without checks", () => {
    render(
      <SampleMarks
        sample={{ id: 11, sample_no: "SMP-26-0011", sample_ref: null, status: "received", checks: [], score: null, notes: null }}
        size="compact"
      />,
    );
    expect(screen.getByText("Not checked yet")).toBeInTheDocument();
  });

  it("shows red rejection reason strip when sample is rejected", () => {
    render(
      <SampleMarks
        sample={{
          id: 12,
          sample_no: "SMP-26-0012",
          sample_ref: null,
          status: "rejected",
          score: 2,
          notes: "Shade mismatch against Pantone",
          checks: [{ criterion: "shade", label: "Shade", ok: false }],
        }}
        size="compact"
      />,
    );
    expect(screen.getByText("Shade mismatch against Pantone")).toBeInTheDocument();
  });

  it("formats one-line approved sample summary for PO lines", () => {
    expect(formatApprovedSampleLine(checkedSample)).toBe("Sample approved: ✓ GSM 180 · ✗ Shrinkage 3% · 4.5/5");
    expect(formatApprovedSampleLine({ ...checkedSample, status: "rejected", score: 2 })).toBeNull();
    expect(formatApprovedSampleLine(null)).toBeNull();
  });
});
