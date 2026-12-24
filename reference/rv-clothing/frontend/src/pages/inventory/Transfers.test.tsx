import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { RecordRoute } from "@/components/erp/recordSurface";
import { readCamera } from "@/components/scan/cameraTestUtils";
import { ApiError } from "@/lib/api/errors";
import { scopeUser } from "@/test/scopeFixtures";
import { useState } from "react";
import { TransferDrawer, TransferForm } from "./Transfers";

const { get, post, confirmActionMock } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), confirmActionMock: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { get, post } }));
vi.mock("@/lib/confirm", () => ({ confirmAction: confirmActionMock }));
vi.mock("@/components/scan/CameraScanner", async () => ({
  CameraScanButton: (await import("@/components/scan/cameraTestUtils")).MockCameraScanButton,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each(["keyboard", "camera"])("receives a damaged piece on the matching line after a %s scan", async (source) => {
  confirmActionMock.mockResolvedValue(true);
  const line = { variant_id: 7, variant_sku: "UNI-7", item_name: "Uniform", uom: "pc", requested_qty: 1, dispatched_qty: 1, received_qty: 0, damaged_qty: 0, in_transit_qty: 1 };
  get.mockImplementation((path: string) => Promise.resolve({ data: path === "/barcodes/lookup"
    ? { type: "piece", code: "PC-2", variant_id: 7, qty: 1, label: "Uniform" }
    : { id: 9, transfer_no: "TR-9", status: "dispatched", from_location_id: 1, to_location_id: 2,
      from_name: "Warehouse", to_name: "Shop", lines: [
        { ...line, id: 1, pieces: [{ code: "PC-1", status: "in_transit" }] },
        { ...line, id: 2, pieces: [{ code: "PC-2", status: "in_transit" }] },
      ] } }));
  post.mockResolvedValue({ message: "Part received" });
  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <AuthContext.Provider value={{ ...defaultAuthValue, user: { ...scopeUser, all_locations: true }, can: (permission) => permission === "stock.receive" }}>
      <RecordRoute backTo="/inventory/transfers" backLabel="Back to transfers" code="IN-02">
        <TransferDrawer id={9} onClose={() => {}} onChanged={() => {}} />
      </RecordRoute>
    </AuthContext.Provider>
  </MemoryRouter>);

  expect(await screen.findByRole("heading", { name: "TR-9" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Receive" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Receive TR-9" }));
  fireEvent.click(dialog.getByRole("checkbox", { name: "Scan as damaged" }));
  const scan = dialog.getByRole("textbox", { name: "Count by scanning" });
  if (source === "camera") readCamera("PC-2", dialog);
  else {
    fireEvent.change(scan, { target: { value: "PC-2" } });
    fireEvent.keyDown(scan, { key: "Enter" });
  }
  await waitFor(() => expect(get).toHaveBeenCalledWith("/barcodes/lookup", { code: "PC-2", transfer_id: 9 }));
  fireEvent.click(dialog.getByRole("button", { name: "Receive" }));
  await waitFor(() => expect(post).toHaveBeenCalledWith("/transfers/9/receive", expect.objectContaining({ lines: expect.arrayContaining([
    expect.objectContaining({ line_id: 1, received_qty: "0", damaged_qty: "0" }),
    expect.objectContaining({ line_id: 2, received_qty: "0", damaged_qty: "1", damaged_piece_codes: ["PC-2"] }),
  ]) }), expect.objectContaining({ idempotencyKey: expect.any(String) })));
});

it("QA1-D16: does not silently cap dispatch qty to available stock and warns clearly when source is short", async () => {
  confirmActionMock.mockResolvedValue(true);
  get.mockResolvedValue({
    data: {
      id: 8, transfer_no: "TR-00008", status: "requested", from_location_id: 1, to_location_id: 2,
      from_name: "Karur Warehouse", to_name: "Karur Shop",
      lines: [{
        id: 10, variant_id: 26, variant_sku: "GP-SHRT-26", item_name: "Green Park shirt", size: "26", uom: "pc",
        requested_qty: 999, dispatched_qty: 0, received_qty: 0, damaged_qty: 0, in_transit_qty: 0, source_available: 88,
      }],
    },
  });
  post.mockRejectedValue(new ApiError({ status: 422, code: "business_rule", message: "Only 88 pcs available at Karur Warehouse" }));

  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <AuthContext.Provider value={{ ...defaultAuthValue, user: { ...scopeUser, all_locations: true }, can: () => true }}>
      <RecordRoute backTo="/inventory/transfers" backLabel="Back to transfers" code="IN-02">
        <TransferDrawer id={8} onClose={() => {}} onChanged={() => {}} />
      </RecordRoute>
    </AuthContext.Provider>
  </MemoryRouter>);

  expect(await screen.findByRole("heading", { name: "TR-00008" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Dispatch" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Dispatch TR-00008" }));

  // Must keep requested 999 (not silently cap to 88) and warn about shortage.
  const qtyInput = dialog.getByRole("textbox", { name: "Qty" }) as HTMLInputElement;
  expect(qtyInput.value).toBe("999");
  expect(dialog.getByText(/Not enough stock at source/i)).toBeInTheDocument();
  expect(dialog.getByText(/only 88 pcs available/i)).toBeInTheDocument();

  // Submitting without editing sends 999 so backend refuses it cleanly.
  fireEvent.click(dialog.getByRole("button", { name: "Dispatch" }));
  await waitFor(() => expect(post).toHaveBeenCalledWith(
    "/transfers/8/dispatch",
    expect.objectContaining({ lines: [expect.objectContaining({ line_id: 10, dispatched_qty: 999 })] }),
    expect.anything(),
  ));
  expect(await dialog.findByText(/Only 88 pcs available at Karur Warehouse/i)).toBeInTheDocument();
});

it.each(["keyboard", "camera"])("BC-9: New transfer accepts piece codes, bundle tags, and sets by %s scan", async (source) => {
  get.mockImplementation((path: string, params?: Record<string, unknown>) => {
    if (path === "/barcodes/lookup") {
      if (params?.code === "2G00013") {
        return Promise.resolve({ data: { type: "piece", code: "2G00013", variant_id: 30, label: "GP Shirt · 30", uom: "pc", qty: 1, status: "in_stock" } });
      }
      if (params?.code === "BT-00003") {
        return Promise.resolve({ data: { type: "bundle_tag", code: "BT-00003", variant_id: 30, label: "GP Shirt · 30", uom: "pc", qty: 20, status: "open" } });
      }
      if (params?.code === "2500000000027") {
        return Promise.resolve({ data: { type: "package", code: "2500000000027", bundle_id: 9, kind: "set", stocked: false, label: "Uniform Set" } });
      }
    }
    if (path === "/bundles/9") {
      return Promise.resolve({ data: { name: "Uniform Set", parts: [{ variant_id: 31, label: "GP Pant · 30", uom: "pc", qty: 2 }] } });
    }
    return Promise.resolve({ data: [] });
  });

  function Harness() {
    const [form, setForm] = useState<Record<string, any> | null>({
      from_location_id: 1,
      to_location_id: 2,
      required_date: "",
      priority: "normal",
      remarks: "",
      lines: [{ variant_id: null, lot_no: "", requested_qty: "" }],
    });
    return form ? <TransferForm form={form} setForm={setForm} onDone={() => {}} /> : null;
  }

  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{ ...defaultAuthValue, user: { ...scopeUser, all_locations: true }, can: () => true }}>
        <Harness />
      </AuthContext.Provider>
    </MemoryRouter>,
  );

  const scan = await screen.findByLabelText("Scan barcode");
  const scanCode = (value: string) => {
    if (source === "camera") readCamera(value);
    else {
      fireEvent.change(scan, { target: { value } });
      fireEvent.keyDown(scan, { key: "Enter" });
    }
  };
  // 1. Scan piece code (+1)
  scanCode("2G00013");
  await waitFor(() => expect(get).toHaveBeenCalledWith("/barcodes/lookup", { code: "2G00013", location_id: 1 }));
  expect(await screen.findByText("GP Shirt · 30")).toBeInTheDocument();

  // 2. Scan bundle tag (+20 -> total 21 for variant 30)
  scanCode("BT-00003");
  await waitFor(() => expect(get).toHaveBeenCalledWith("/barcodes/lookup", { code: "BT-00003", location_id: 1 }));
  await waitFor(() => expect(screen.getByDisplayValue("21")).toBeInTheDocument());

  // 3. Scan set code -> adds set part (GP Pant · 30, qty 2)
  scanCode("2500000000027");
  expect(await screen.findByText("GP Pant · 30")).toBeInTheDocument();
  expect(screen.getByDisplayValue("2")).toBeInTheDocument();
});

it("appends camera scans to the transfer dispatch piece codes", async () => {
  get.mockResolvedValue({ data: {
    id: 8, transfer_no: "TR-00008", status: "requested", from_location_id: 1, to_location_id: 2,
    from_name: "Warehouse", to_name: "Shop", from_type: "warehouse",
    lines: [{ id: 10, variant_id: 26, item_name: "Shirt", uom: "pc", barcode_per_piece: true,
      requested_qty: 2, dispatched_qty: 0, in_transit_qty: 0, source_available: 2 }],
  } });
  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <AuthContext.Provider value={{ ...defaultAuthValue, user: { ...scopeUser, all_locations: true }, can: () => true }}>
      <RecordRoute backTo="/inventory/transfers" backLabel="Back to transfers" code="IN-02">
        <TransferDrawer id={8} onClose={() => {}} onChanged={() => {}} />
      </RecordRoute>
    </AuthContext.Provider>
  </MemoryRouter>);

  await screen.findByRole("heading", { name: "TR-00008" });
  fireEvent.click(screen.getByRole("button", { name: "Dispatch" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Dispatch TR-00008" }));
  const codes = dialog.getByRole("textbox", { name: /Piece codes/ });
  fireEvent.change(codes, { target: { value: "PC-1" } });
  readCamera("PC-2", dialog);
  expect(codes).toHaveValue("PC-1\nPC-2");
});
