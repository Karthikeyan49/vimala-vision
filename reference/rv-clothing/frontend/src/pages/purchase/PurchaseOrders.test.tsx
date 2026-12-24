import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { scopeUser } from "@/test/scopeFixtures";
import PurchaseOrders from "./PurchaseOrders";

const list = vi.hoisted(() => vi.fn().mockResolvedValue({ data: [], pagination: { page: 1, total: 0, total_pages: 1 } }));

vi.mock("@/lib/api/admin", () => ({ listFetcher: () => list }));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ locations: [{ id: 3, name: "Namakkal Shop", type: "shop", is_active: true }] }),
}));

it("opens awaiting goods for the shop in the Dashboard link", async () => {
  render(<MemoryRouter initialEntries={["/purchase/orders?status=awaiting&location_id=3"]}>
    <AuthContext.Provider value={{ ...defaultAuthValue, user: { ...scopeUser, all_locations: true } }}>
      <PurchaseOrders />
    </AuthContext.Provider>
  </MemoryRouter>);
  await waitFor(() => expect(list).toHaveBeenCalledWith(expect.objectContaining({ status: "awaiting", location_id: "3" })));
  fireEvent.click(screen.getByRole("button", { name: "Filters, 1 on" }));
  expect(screen.getByRole("combobox", { name: /Location/ })).toHaveTextContent("Namakkal Shop");
  fireEvent.click(screen.getByRole("button", { name: "Clear these" }));
  await waitFor(() => {
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ status: "awaiting" }));
    expect(list.mock.lastCall?.[0]).not.toHaveProperty("location_id");
  });
});
