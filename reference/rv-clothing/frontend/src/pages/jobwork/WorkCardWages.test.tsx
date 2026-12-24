import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import type { JobDetail } from "./jobwork";
import { WorkCardWages } from "./WorkCardWages";

const card = {
  work_type: "in_house", job_rate: null, job_charge: null, reconciliation: { good_pcs: 100 },
  wages: { total: 472, stages: [{ stage: "cutting", label: "Cutting", pieces: 118, rate: 4, amount: 472 }, { stage: "stitching", label: "Stitching", pieces: 100, rate: null, amount: 0 }] },
} as JobDetail;
function mount(wo = card, permissions: PermissionKey[] = ["costing.view"]) {
  return render(<AuthContext.Provider value={{ ...defaultAuthValue, permissions, can: (p) => hasPermission(permissions, p) }}><WorkCardWages wo={wo} /></AuthContext.Provider>);
}

describe("Work-card wages", () => {
  it("shows stage pieces, frozen rates, amounts and the wage total, with dashes for unset rates", () => {
    mount();
    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getByText("118 pcs")).toBeInTheDocument();
    expect(within(rows[1]).getByText("₹4.00")).toBeInTheDocument();
    expect(within(rows[1]).getByText("₹472.00")).toBeInTheDocument();
    expect(within(rows[2]).getAllByText("—")).toHaveLength(2);
    expect(screen.getByText("Total wages so far: ₹472.00")).toBeInTheDocument();
  });
  it("renders nothing without costing.view even when the response contains wage data", () => {
    const { container } = mount(card, ["production.view", "production.stage"]);
    expect(container).toBeEmptyDOMElement();
  });
  it("shows the outside job charge calculation with received pieces", () => {
    mount({ ...card, work_type: "job_work", job_rate: 50, job_charge: 5000 });
    expect(screen.getByText("Job charge ₹5,000.00 (rate ₹50.00 × 100 pcs).")).toBeInTheDocument();
    expect(screen.queryByText(/Total wages so far/)).not.toBeInTheDocument();
  });
  it("explains unrecorded stage wages without inventing an amount", () => {
    mount({ ...card, wages: { total: 0, stages: [] } });
    expect(screen.getByText("No stage quantities recorded yet")).toBeInTheDocument();
    expect(screen.getByText("Total wages so far: ₹0.00")).toBeInTheDocument();
  });
});
