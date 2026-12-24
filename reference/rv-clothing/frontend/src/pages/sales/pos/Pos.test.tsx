import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DialogHost } from "@/components/erp/DialogHost";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import { ApiError } from "@/lib/api/errors";
import { readCamera } from "@/components/scan/cameraTestUtils";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { posStore, type PosCatalog, type PosDevice } from "@/lib/pos/store";
import { routes as salesRoutes } from "@/routes/sales";
import Pos from "./Pos";
import { ReturnDialog } from "./billing/ReturnDialog";

const apiGet = vi.fn();
const apiPost = vi.fn();

vi.mock("@/lib/api/admin", () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    post: (...a: unknown[]) => apiPost(...a),
  },
}));

vi.mock("./ShiftBar", () => ({ ShiftBar: () => null }));
const billProps = vi.hoisted(() => vi.fn());
vi.mock("./billing/BillScreen", () => ({ BillScreen: (p: object) => { billProps(p); return <div data-testid="bill">Counter bill</div>; } }));
vi.mock("@/components/scan/CameraScanner", async () => ({
  CameraScanButton: (await import("@/components/scan/cameraTestUtils")).MockCameraScanButton,
}));

const device: PosDevice = {
  id: 1,
  device_code: "KS1",
  name: "Counter 1",
  location_id: 2,
  location_name: "Karur Shop",
  location_type: "shop",
  receipt_prefix: "KS1",
  printer_type: "thermal_80",
  printer_name: null,
  offline_policy: "allow_review",
  last_receipt_no: "KS1-000039",
};

const catalog: PosCatalog = {
  device,
  channel: "shop",
  items: [],
  schools: [],
  policy: {
    allow_split_tender: true,
    offline_policy: "allow_review",
    can_discount: true,
    can_void: true,
    can_return: true,
  },
  business: { name: "RV Clothing", address: null, phone: null, gstin: null, footer: null },
  generated_at: "2026-12-05T10:00:00Z",
};

const pieceBill = {
  id: 43, bill_no: "KS1-000039", billed_at: "2026-12-05 14:30:00", location_name: "Karur Shop",
  net_amount: 100, payment_type: "cash", status: "completed", sync_status: "accepted", item_qty: 2,
  lines: [{ id: 7, item_name: "Shirt", size: "28", uom: "pc", qty: 2, returned_qty: 0, return_piece_codes: ["PC-1", "PC-2"] }],
};

function renderPos(url: string, permissions: PermissionKey[]) {
  return render(
    <MemoryRouter initialEntries={[url]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider
        value={{
          ...defaultAuthValue,
          user: {
            user_id: 1,
            name: "QA Owner",
            email: "qa.owner@test.local",
            phone: null,
            role: "owner",
            role_label: "Owner",
            all_locations: true,
            locations: [],
            pos_allowed: true,
            approver_level: 1,
            permissions,
          },
          permissions,
          can: (p) => (Array.isArray(p) ? p.some((k) => hasPermission(permissions, k)) : hasPermission(permissions, p)),
        }}
      >
        <Pos />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe("Pos Today bills & routing", () => {
  beforeEach(() => {
    localStorage.clear();
    posStore.setDevice(device);
    posStore.setCatalog(device.id, catalog);
    apiGet.mockReset();
    apiPost.mockReset();
  });

  afterEach(cleanup);

  it("appends camera codes to the return preview for the selected bill line", async () => {
    apiGet.mockImplementation(async (path: string) => {
      if (path === "/pos/bills") return { data: [pieceBill] };
      if (path === "/pos/bills/43") return { data: pieceBill };
      return { data: catalog };
    });
    apiPost.mockResolvedValue({ data: { value: 100, offer_clawback: 0, lines: [] } });
    renderPos("/sales/pos?tab=bills", ["pos.use", "pos.return"]);
    fireEvent.keyDown(await screen.findByRole("button", { name: "More for KS1-000039" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Return / exchange" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Return / exchange — KS1-000039" }));
    fireEvent.click(dialog.getByRole("checkbox", { name: "Shirt · 28" }));   // ticked: all that is left of it
    const codes = dialog.getByPlaceholderText("Scan or enter piece code(s)");
    expect(dialog.getByText("Scan 2 more pieces coming back.")).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Use on this bill" })).toBeDisabled();
    fireEvent.change(codes, { target: { value: "PC-1" } });
    readCamera("PC-2", dialog);
    expect(codes).toHaveValue("PC-1 PC-2");
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/pos/bills/43/return-preview", {
      location_id: expect.anything(),
      lines: [expect.objectContaining({ source_line_id: 7, qty: 2, piece_codes: ["PC-1", "PC-2"] })],
    }));
  });

  it("carries the camera-scanned piece into an exchange on the current sale", async () => {
    apiGet.mockImplementation(async (path: string) => ({ data: path === "/pos/bills" ? [pieceBill] : pieceBill }));
    apiPost.mockResolvedValue({ data: { value: 50, offer_clawback: 0, lines: [{ source_line_id: 7, value: 50 }] } });
    const onUse = vi.fn();
    render(<ReturnDialog device={{ id: 1, location_id: 1 }} onExchange={onUse} onClose={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Bill number" }), { target: { value: pieceBill.bill_no } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Shirt · 28" }));
    fireEvent.click(screen.getByRole("button", { name: "Less" }));
    readCamera("PC-2");
    fireEvent.click(screen.getByRole("button", { name: "Use on this bill" }));
    await waitFor(() => expect(onUse).toHaveBeenCalledWith(expect.objectContaining({
      credit: 50, reason: "size", condition: "to_check", lines: [expect.objectContaining({ source_line_id: 7, qty: 1, piece_codes: ["PC-2"], value: 50 })],
    })));
    expect(apiPost.mock.calls.every(([path]) => path.endsWith("/return-preview"))).toBe(true);
  });

  it("a return shows the whole name of each line, so two sizes of one item are told apart on a phone", async () => {
    const long = { ...pieceBill, lines: ["24", "28"].map((size, i) => ({ ...pieceBill.lines[0], id: 70 + i, item_name: "Green Park Public School shirt cut piece", size, return_piece_codes: [] })) };
    apiGet.mockImplementation(async (path: string) => ({ data: path === "/pos/bills" ? [long] : long }));
    render(<ReturnDialog device={{ id: 1, location_id: 2 }} billNo={pieceBill.bill_no} onExchange={vi.fn()} onClose={vi.fn()} />);
    for (const size of ["24", "28"]) expect(await screen.findByText(`Green Park Public School shirt cut piece · ${size}`)).not.toHaveClass("truncate");
  });

  it("money back is recorded with its reason and one Idempotency-Key, after a yes", async () => {
    const plain = { ...pieceBill, lines: pieceBill.lines.map((l) => ({ ...l, return_piece_codes: [] })) };
    apiGet.mockImplementation(async (path: string) => ({ data: path === "/pos/bills" ? [plain] : plain }));
    apiPost.mockResolvedValue({ data: { value: 50, offer_clawback: 0, lines: [] } });
    const onDone = vi.fn();
    render(<><ReturnDialog device={{ id: 1, location_id: 2 }} billNo={pieceBill.bill_no} onExchange={vi.fn()} onDone={onDone} onClose={vi.fn()} /><DialogHost /></>);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Shirt · 28" }));
    fireEvent.click(screen.getByRole("radio", { name: "Money back" }));
    fireEvent.click(screen.getByRole("radio", { name: "UPI" }));
    fireEvent.click(screen.getByRole("button", { name: "Record return" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Record return" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(apiPost).toHaveBeenCalledWith("/pos/bills/43/return", expect.objectContaining({ refund_type: "refund", refund_method: "upi", device_id: 1, reason: "size", lines: [expect.objectContaining({ source_line_id: 7, qty: 2 })] }),
      expect.objectContaining({ idempotencyKey: expect.any(String) }));
  });

  describe("the mark of the counter", () => {
    const mark = () => billProps.mock.lastCall![0] as { online: boolean; known: boolean };
    beforeEach(() => billProps.mockClear());
    it("opened with nothing behind the network: Offline as soon as the server does not answer", async () => {
      apiGet.mockRejectedValue(new ApiError({ status: 0, code: "network_error" }));
      renderPos("/sales/pos", ["pos.use"]);
      expect(mark()).toMatchObject({ known: false });
      await waitFor(() => expect(mark()).toMatchObject({ known: true, online: false }));
      apiGet.mockResolvedValue({ data: catalog });
      await act(async () => { window.dispatchEvent(new Event("online")); });
      expect(navigator.onLine).toBe(true);
    });
    it("a server that answers, even with an error of its own, is reached", async () => {
      apiGet.mockImplementation(async (path: string) => { if (path === "/health") throw new ApiError({ status: 503, code: "server_error" }); return { data: catalog }; });
      renderPos("/sales/pos", ["pos.use"]);
      await waitFor(() => expect(mark()).toMatchObject({ known: true, online: true }));
    });
  });

  it("an old link to the held bills opens them over the bill", async () => {
    apiGet.mockResolvedValue({ data: catalog });
    billProps.mockClear();
    renderPos("/sales/pos?tab=held", ["pos.use"]);
    expect(await screen.findByTestId("bill")).toBeInTheDocument();
    expect(billProps.mock.calls[0][0]).toMatchObject({ showHeld: true });
  });

  it("opens the report's dated and scoped bills before a selling counter is set", async () => {
    posStore.setDevice(null);
    apiGet.mockResolvedValue({ data: [{ id: 17, bill_no: "KS1-000017", billed_at: "2026-12-03 15:00:00",
      net_amount: 70, payment_type: "cash", status: "completed", sync_status: "accepted", item_qty: 1 }] });
    renderPos("/sales/pos?tab=bills&date=2026-12-03&location_ids=2%2C3&channel=retail_pos", ["pos.use"]);
    expect(await screen.findByText("KS1-000017")).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith("/pos/bills", expect.objectContaining({
      tab: "sales", from: "2026-12-03", to: "2026-12-03", location_ids: "2,3", channel: "retail_pos",
    }));
    expect(screen.getByRole("link", { name: "Open bill" })).toHaveAttribute("href", "/print/pos-bills/17");
  });

  it("QA3-D12: sends an Idempotency-Key when voiding a POS bill", async () => {
    const bills = [
      {
        id: 43,
        bill_no: "KS1-000039",
        billed_at: "2026-12-05 14:30:00",
        net_amount: 0,
        payment_type: "exchange",
        cash_amount: 0,
        upi_amount: 0,
        status: "completed",
        sync_status: "accepted",
        offline: false,
        print_count: 1,
        customer_name: null,
        customer_phone: null,
        cashier_name: "QA Owner",
        item_qty: 1,
      },
    ];
    apiGet.mockImplementation(async (path: string) => {
      if (path === "/pos/catalog") return { data: catalog };
      if (path === "/pos/bills") return { data: bills, summary: { totals: { bills: 1, total: 0, cash: 0, upi: 0 } } };
      return { data: {} };
    });
    apiPost.mockResolvedValue({ data: { ...bills[0], status: "void" }, message: "Bill KS1-000039 voided" });

    renderPos("/sales/pos?tab=bills", ["pos.use", "pos.void", "pos.return"]);

    expect(await screen.findByText("KS1-000039")).toBeInTheDocument();
    const moreBtn = await screen.findByRole("button", { name: "More for KS1-000039" });
    fireEvent.keyDown(moreBtn, { key: "Enter" });
    const voidItem = await screen.findByText(/Void — a wrong bill/i);
    fireEvent.click(voidItem);

    const reasonInput = await screen.findByLabelText(/Reason/i);
    fireEvent.change(reasonInput, { target: { value: "Wrong exchange" } });
    fireEvent.click(screen.getByRole("button", { name: "Void bill" }));

    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost).toHaveBeenCalledWith(
      "/pos/bills/43/void",
      { reason: "Wrong exchange" },
      expect.objectContaining({ idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/i) }),
    );
  });

  it("QA3-D3: shows Queue dhobi marking menu for cashier on walk-in bills and registers /sales/bills route", async () => {
    const bills = [
      {
        id: 51,
        bill_no: "KS1-000031",
        billed_at: "2026-12-05 15:00:00",
        net_amount: 500,
        payment_type: "cash",
        cash_amount: 500,
        upi_amount: 0,
        status: "completed",
        sync_status: "accepted",
        offline: false,
        print_count: 1,
        customer_name: null,
        customer_phone: null,
        cashier_name: "Cashier",
        item_qty: 1,
      },
    ];
    apiGet.mockImplementation(async (path: string) => {
      if (path === "/pos/catalog") return { data: catalog };
      if (path === "/pos/bills") return { data: bills, summary: { totals: { bills: 1, total: 500, cash: 500, upi: 0 } } };
      return { data: {} };
    });

    expect(salesRoutes.some((r) => r.path === "/sales/bills")).toBe(true);

    renderPos("/sales/pos?tab=bills", ["pos.use"]);

    expect(await screen.findByText("KS1-000031")).toBeInTheDocument();
    const moreBtn = await screen.findByRole("button", { name: "More for KS1-000031" });
    fireEvent.keyDown(moreBtn, { key: "Enter" });
    expect(await screen.findByText(/Queue dhobi marking/i)).toBeInTheDocument();
  });
});
