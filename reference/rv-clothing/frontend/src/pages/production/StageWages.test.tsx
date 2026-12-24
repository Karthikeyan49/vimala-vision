import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import ManufacturingSetup from "./ManufacturingSetup";

const get = vi.fn(); const listGet = vi.fn(); const put = vi.fn();
vi.mock("@/lib/api/admin", () => ({ api: { get: (...args: unknown[]) => get(...args), put: (...args: unknown[]) => put(...args) }, listFetcher: () => (...args: unknown[]) => listGet(...args) }));
vi.mock("./Boms", () => ({ default: () => <p>Cutting standards</p> }));
vi.mock("./Patterns", () => ({ default: () => <p>Patterns list</p> }));
vi.mock("./Costing", () => ({ default: () => <p>Costing list</p> }));
const defaults = { cutting: { id: 1, item_id: null, stage: "cutting", rate_per_pc: 1, active: true } };
const rows = [
  { id: 0, item_id: null, item_name: "All garments", item_sku: "", rates: defaults },
  { id: 41, item_id: 41, item_name: "School Shirt", item_sku: "SH", rates: { stitching: { id: 2, item_id: 41, stage: "stitching", rate_per_pc: 5, active: true } } },
];
function mount(permissions: PermissionKey[] = ["production.view", "costing.view", "costing.manage"], path = "/production/setup?section=wages") {
  return render(<MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AuthContext.Provider value={{ ...defaultAuthValue, permissions, can: (p) => hasPermission(permissions, p) }}><ManufacturingSetup /></AuthContext.Provider></MemoryRouter>);
}
beforeEach(() => {
  get.mockReset(); listGet.mockReset(); put.mockReset();
  get.mockResolvedValue({ data: rows });
  listGet.mockResolvedValue({ data: rows, pagination: { page: 1, per_page: 25, total: 2, total_pages: 1, sort: "garment", dir: "asc" }, summary: { default_rates: defaults } });
  put.mockResolvedValue({ data: null, message: "Stage wages saved" });
});

describe("Manufacturing setup Stage wages tab", () => {
  it("shows the tab, a default row and rates per stage for each garment", async () => {
    mount();
    expect(screen.getByRole("tab", { name: "Stage wages" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("All garments")).toBeInTheDocument();
    const shirt = screen.getByText("School Shirt").closest("tr")!;
    expect(within(shirt).getByText("₹1.00")).toBeInTheDocument();
    expect(within(shirt).getByText("Default")).toBeInTheDocument();
    expect(within(shirt).getByText("₹5.00")).toBeInTheDocument();
    for (const stage of ["Cutting", "Stitching", "Finishing", "QC", "Packed"]) expect(screen.getByRole("columnheader", { name: `${stage} / pc` })).toBeInTheDocument();
  });
  it("opens a full form page and saves all five rates atomically, including cleared overrides", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Edit stage wages for School Shirt" }));
    expect(await screen.findByRole("heading", { name: "Stage wages — School Shirt" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const cutting = screen.getByRole("textbox", { name: "Cutting wage / pc (₹)" });
    expect(cutting).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "Stitching wage / pc (₹)" })).toHaveValue("5");
    fireEvent.change(cutting, { target: { value: "2.50" } });
    fireEvent.click(screen.getByRole("switch", { name: "QC rate active" }));
    fireEvent.click(screen.getByRole("button", { name: "Save stage wages" }));
    await waitFor(() => expect(put).toHaveBeenCalledWith("/stage-wage-rates", { item_id: 41, rates: [
      { stage: "cutting", rate_per_pc: "2.50", active: true }, { stage: "stitching", rate_per_pc: "5", active: true }, { stage: "finishing", rate_per_pc: null, active: true }, { stage: "qc", rate_per_pc: null, active: false }, { stage: "packed", rate_per_pc: null, active: true },
    ] }, { idempotencyKey: expect.any(String) }));
    expect(await screen.findByText("All garments")).toBeInTheDocument();
  });
  it("supports a direct link to the All garments default form", async () => {
    mount(undefined, "/production/setup?section=wages&wage_item=0");
    expect(await screen.findByRole("heading", { name: "Stage wages — All garments" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Cutting wage / pc (₹)" })).toHaveValue("1");
    expect(get).toHaveBeenCalledWith("/stage-wage-rates", expect.objectContaining({ item_id: 0 }));
  });
  it("allows costing.view to read but hides every edit control without costing.manage", async () => {
    mount(["production.view", "costing.view"]);
    expect(await screen.findByText("All garments")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Edit stage wages/ })).not.toBeInTheDocument();
  });
  it("hides the tab and makes no wage requests without costing.view", () => {
    mount(["production.view"]);
    expect(screen.queryByRole("tab", { name: "Stage wages" })).not.toBeInTheDocument();
    expect(listGet).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });
  it("keeps a failed save on the form and shows the server error", async () => {
    put.mockRejectedValue(new Error("Choose a valid wage rate"));
    mount(undefined, "/production/setup?section=wages&wage_item=0");
    fireEvent.click(await screen.findByRole("button", { name: "Save stage wages" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a valid wage rate");
    expect(screen.getByRole("heading", { name: "Stage wages — All garments" })).toBeInTheDocument();
  });
});
