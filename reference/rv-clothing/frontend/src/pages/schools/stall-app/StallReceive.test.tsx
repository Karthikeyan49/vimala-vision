import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { readCamera } from "@/components/scan/cameraTestUtils";
import StallReceive from "./StallReceive";

const { get, post, upload, reload } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), upload: vi.fn(), reload: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { get, post } }));
vi.mock("@/lib/api/client", () => ({ apiUpload: upload, newIdempotencyKey: () => "receipt-key" }));
vi.mock("@/lib/confirm", () => ({ confirmAction: vi.fn().mockResolvedValue(true) }));
vi.mock("./StallHome", () => ({ useStallHome: () => ({ stall: { location_id: 4, location_name: "School Stall" }, loading: false, reload }) }));
vi.mock("@/components/scan/CameraScanner", async () => ({
  CameraScanButton: (await import("@/components/scan/cameraTestUtils")).MockCameraScanButton,
}));

const transfer = { id: 8, transfer_no: "TR-8", status: "part_received", from_name: "Warehouse", items: "Uniform" };
const line = { variant_id: 70, variant_sku: "UNI-70", item_name: "Uniform", uom: "pc", in_transit_qty: 1, received_qty: 0 };

it.each(["keyboard", "camera"])("receipts the exact line and its damage evidence after a %s scan", async (source) => {
  vi.clearAllMocks();
  get.mockImplementation((path: string, query: { status?: string; code?: string; page?: number } = {}) => {
    if (path === "/transfers") return Promise.resolve({ data: query.status === "in_transit" && query.page === 1 ? [transfer] : [], pagination: { total_pages: 2 } });
    if (path === "/transfers/8") return Promise.resolve({ data: { ...transfer, lines: [
      { ...line, id: 81, pieces: [{ code: "PC-81", status: "in_transit" }] },
      { ...line, id: 82, pieces: [{ code: "PC-82", status: "in_transit" }] },
    ] } });
    return Promise.resolve({ data: { type: "piece", code: query.code, variant_id: 70, qty: 1 } });
  });
  upload.mockResolvedValue({ data: { id: 13 } });
  post.mockResolvedValue({ message: "Part received" });
  const { container } = render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><StallReceive /></MemoryRouter>);

  fireEvent.click(await screen.findByRole("button", { name: "Load more in-transit transfers" }));
  await waitFor(() => expect(get).toHaveBeenCalledWith("/transfers", expect.objectContaining({ to_location_id: 4, status: "in_transit", page: 2, per_page: 20 })));
  fireEvent.click(await screen.findByRole("button", { name: "Tick what arrived" }));
  const scan = await screen.findByRole("textbox", { name: "Scan barcode to count" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Scan as damaged" }));
  if (source === "camera") readCamera("PC-82");
  else {
    fireEvent.change(scan, { target: { value: "PC-82" } });
    fireEvent.keyDown(scan, { key: "Enter" });
  }
  await screen.findByText("Damaged: PC-82");
  expect(screen.getByText(/Uniform: 1 pcs missing\/remaining/)).toBeInTheDocument();
  const file = new File(["photo"], "damage.png", { type: "image/png" });
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
  fireEvent.click(screen.getByRole("button", { name: "Receive ticked" }));

  await waitFor(() => expect(post).toHaveBeenCalledWith("/transfers/8/receive", {
    lines: [{ line_id: 82, received_qty: 0, damaged_qty: 1, damaged_piece_codes: ["PC-82"] }], proof_note: null,
  }, { idempotencyKey: "receipt-key" }));
  expect(upload.mock.calls[0][0]).toBe("/transfers/8/damage-photo");
  expect(upload.mock.calls[0][1].get("file")).toBe(file);
  expect(upload.mock.invocationCallOrder[0]).toBeLessThan(post.mock.invocationCallOrder[0]);
  await waitFor(() => expect(reload).toHaveBeenCalledOnce());
});
