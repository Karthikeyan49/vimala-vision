import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import Integrations from "./Integrations";

const get = vi.fn();
vi.mock("@/lib/api/admin", () => ({
  api: { get: (...args: unknown[]) => get(...args) },
  listFetcher: (path: string) => (params: object) => get(path, params),
}));

it("labels a finance refund task as a sales order and filters to sales orders", async () => {
  get.mockResolvedValue({
    data: [{
      id: 9, source: "sales", ref_type: "sales_order", ref_id: 5, ref_no: "SO-00005", issue_type: "payment",
      location_name: "Karur Shop", details: "Review refund of unallocated advance", status: "open",
      resolution: null, resolved_by_name: null, created_at: "2026-12-05 12:00:00",
    }],
    pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
  });
  render(<MemoryRouter initialEntries={["/settings/integrations?tab=errors"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <AuthContext.Provider value={{ ...defaultAuthValue, can: () => true }}><Integrations /></AuthContext.Provider>
  </MemoryRouter>);

  expect(await screen.findByRole("link", { name: "SO-00005" })).toHaveAttribute("href", "/sales/orders/5");
  expect(screen.getByText("Sales order")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
  fireEvent.click(screen.getByRole("combobox", { name: "All sources" }));
  fireEvent.click(await screen.findByRole("option", { name: "Sales order" }));
  await waitFor(() => expect(get).toHaveBeenCalledWith("/sync-issues", expect.objectContaining({ source: "sales", status: "open" })));
});
