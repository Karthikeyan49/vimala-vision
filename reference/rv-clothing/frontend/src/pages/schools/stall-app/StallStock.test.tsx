import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import StallStock from "./StallStock";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { get } }));
vi.mock("./StallHome", () => ({ useStallHome: () => ({ stall: { location_id: 4, location_name: "School Stall", school_name: "Green Park" }, loading: false }) }));

it("requests stall stock pages from the server and shows preparation and quarantine in their own quantities", async () => {
  get.mockImplementation((_path: string, query: { page: number; category?: string }) => Promise.resolve({
    data: [{ id: String(query.page), variant_id: query.page, variant_sku: `SKU-${query.page}`, item_name: `Item ${query.page}`, uom: "pc", available: 2, preparation: 3, quarantine: 1 }],
    pagination: { total: 45, total_pages: 2 },
  }));
  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><StallStock /></MemoryRouter>);

  expect(await screen.findByText(/3 pcs in preparation/)).toHaveTextContent("1 pcs in quarantine");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("Item 2")).toBeInTheDocument();
  expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
  expect(get).toHaveBeenCalledWith("/stock", expect.objectContaining({ location_id: 4, page: 2, per_page: 30 }));
  fireEvent.click(screen.getByRole("tab", { name: "Uniforms (pcs)" }));
  await waitFor(() => expect(get).toHaveBeenLastCalledWith("/stock", expect.objectContaining({ location_id: 4, page: 1, category: "garment" })));
  expect(await screen.findByText("Item 1")).toBeInTheDocument();
});
