import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import ChannelFormPage from "./ChannelFormPage";
import DeviceFormPage from "./DeviceFormPage";

const get = vi.fn();
const put = vi.fn();
vi.mock("@/lib/api/admin", async (original) => ({
  ...(await original<typeof import("@/lib/api/admin")>()),
  api: { get: (...args: unknown[]) => get(...args), put: (...args: unknown[]) => put(...args), post: vi.fn() },
}));
vi.mock("@/components/erp/Pickers", () => ({ LocationSelect: () => <span />, VariantPicker: () => <span /> }));

const device = {
  id: 1, device_code: "KRR-POS1", name: "Karur counter 1", location_id: 2, location_name: "Karur Shop", receipt_prefix: "KS1",
  printer_type: "browser", printer_name: "", offline_policy: "allow_review", is_active: true, cashier_ids: [], version: 1,
};
const website = {
  id: 1, store_id: "medwear", name: "Medical uniform website", connector_type: "custom", order_id_field: "id",
  fulfil_location_id: 2, price_stock_sync: false, is_active: true, version: 1,
};

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname + search}</p>;
}

beforeEach(() => {
  put.mockReset().mockResolvedValue({ data: { id: 1 }, message: "Saved" });
  get.mockReset().mockImplementation(async (path: string) =>
    ({ data: path === "/pos-devices/1" ? device : path === "/integrations/website/1" ? website : [] }));
});

it.each([
  ["a POS device", "/settings/integrations/devices/1/edit", "Karur counter 1", "/pos-devices/1", "/settings/integrations?tab=devices"],
  ["a website", "/settings/integrations/channels/1/edit", "Medical uniform website", "/integrations/website/1", "/settings/integrations?tab=website"],
])("goes back to the list after %s is saved", async (_what, start, name, endpoint, list) => {
  render(<MemoryRouter initialEntries={[start]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <AuthContext.Provider value={{ ...defaultAuthValue, can: () => true }}>
      <Routes>
        <Route path="/settings/integrations/devices/:id/edit" element={<DeviceFormPage />} />
        <Route path="/settings/integrations/channels/:id/edit" element={<ChannelFormPage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </AuthContext.Provider>
  </MemoryRouter>);

  fireEvent.change(await screen.findByDisplayValue(name), { target: { value: `${name} new` } });
  fireEvent.click(screen.getByRole("button", { name: /^(Save|Connect)/ }));
  await waitFor(() => expect(put).toHaveBeenCalledWith(endpoint, expect.objectContaining({ name: `${name} new` })));
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(list));
});
