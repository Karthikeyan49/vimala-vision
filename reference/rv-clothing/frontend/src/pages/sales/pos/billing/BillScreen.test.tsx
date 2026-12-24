import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCamera } from "@/components/scan/cameraTestUtils";
import { posStore, type PosCatalog } from "@/lib/pos/store";
import { amount, cell, complete, entry, goldenCatalog, goldenDevice, lines, nextBill, openPay, payable, payBox, payMode, press, put, renderCounter, scan, setNetwork, total, type } from "../posTestUtils";

/* The counter as it is worked: by keys, by scanner, by camera, and the rules of the old screen on the new one. */
const apiGet = vi.fn();
const apiPost = vi.fn();
const print = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => true));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { get: (...a: unknown[]) => apiGet(...a), post: (...a: unknown[]) => apiPost(...a) } }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/confirm", () => ({ confirmAction: vi.fn(async () => true) }));
vi.mock("@/lib/pos/receipt", async (real) => ({ ...await real<object>(), printReceipt: print }));
vi.mock("../ShiftBar", () => ({ ShiftBar: () => null }));
vi.mock("./BringStock", () => ({ default: ({ item, qty, to }: { item: { label: string }; qty: number; to: number }) => <div role="dialog" aria-label="Transfer">{`${qty} of ${item.label} to ${to}`}</div> }));
vi.mock("@/components/scan/CameraScanner", async () => ({ CameraScanButton: (await import("@/components/scan/cameraTestUtils")).MockCameraScanButton }));

const SHIRT = "8900000000101", SHIRT32 = "8900000000102", SOCKS = "8900000000107";
const sent = () => apiPost.mock.calls.filter((c) => c[0] === "/pos/sync").map((c) => c[1].bills[0]);
const key = (k: string, more: object = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...more });
const focused = () => document.activeElement?.getAttribute("aria-label");
const lookup = (rows: object[]) => apiGet.mockImplementation(async (p: string) => ({ data: p === "/students/lookup" ? rows : [] }));
const items = (fn: (i: PosCatalog["items"][number]) => object): PosCatalog => ({ ...goldenCatalog, items: goldenCatalog.items.map((i) => ({ ...i, ...fn(i) })) });

describe("the counter screen", () => {
  beforeEach(() => {
    apiGet.mockReset().mockResolvedValue({ data: [] });
    apiPost.mockReset().mockImplementation(async (p: string, b) => (p === "/pos/sync" ? { data: { results: b.bills.map((x: { local_id: string }) => ({ local_id: x.local_id, status: "accepted", bill_id: 9 })) } } : { data: { value: 0, offer_clawback: 0, lines: [] } }));
    Object.values(toast).forEach((f) => f.mockReset()); print.mockClear();
    setNetwork(true);
  });
  afterEach(() => { cleanup(); setNetwork(true); });

  it("a whole sale with the keyboard only: letters, Enter through the boxes, customer, payment, next bill", async () => {
    renderCounter();
    await waitFor(() => expect(focused()).toBe("Item name, line 1"));
    type("school shi 32");
    const list = within(screen.getByRole("listbox", { name: "Matching items" }));
    expect(list.getAllByRole("option")[0]).toHaveTextContent(/School shirt.*32/);
    key("Enter");
    await waitFor(() => expect(focused()).toBe("Quantity, line 1"));
    fireEvent.change(document.activeElement!, { target: { value: "2" } });
    key("Enter");
    expect(focused()).toBe("Discount per cent, line 1");
    key("Enter");
    expect(focused()).toBe("Item name, line 2");
    type("sock"); key("Enter");
    await waitFor(() => expect(focused()).toBe("Quantity, line 2"));
    key("Enter"); key("Enter");
    expect(focused()).toBe("Item name, line 3");
    expect(lines()).toEqual(["School shirt · 32", "Socks"]);
    key("Enter");   // the empty line: to the customer
    await waitFor(() => expect(focused()).toBe("Customer name"));
    key("Enter");   // nobody: a walk-in, to the payment
    await waitFor(() => expect(payBox().getByLabelText("Cash received")).toHaveFocus());
    fireEvent.change(document.activeElement!, { target: { value: "2000" } });
    key("Enter");
    await screen.findByRole("dialog", { name: "Bill GD1-000101 saved" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Next bill" })).toHaveFocus());
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ customer_type: "walk_in", payment_type: "cash", tendered: 2000, lines: [{ variant_id: 102, qty: 2 }, { variant_id: 107, qty: 1 }] });
    expect(print).toHaveBeenCalledTimes(1);
    await nextBill();
    await waitFor(() => expect(focused()).toBe("Item name, line 1"));
  });

  it("a scan while no box has the keyboard, or a button has it, goes to the empty line; not under a pop-up", async () => {
    renderCounter();
    await waitFor(() => expect(focused()).toBe("Item name, line 1"));
    (document.activeElement as HTMLElement).blur();   // a pop-up was closed, or an empty spot was clicked
    fireEvent.keyDown(document.body, { key: "8" });
    expect(entry()).toHaveFocus();
    const button = screen.getByRole("button", { name: "New bill" });
    button.focus();
    fireEvent.keyDown(button, { key: " " });          // a space presses the button
    expect(button).toHaveFocus();
    fireEvent.keyDown(button, { key: "8" });
    expect(entry()).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Tiles" }));
    const tile = within(screen.getByLabelText("Manual item picker")).getAllByRole("button").at(-1)!;
    tile.focus();
    fireEvent.keyDown(tile, { key: "8" });            // else the Enter after the code would press the tile again
    expect(entry()).toHaveFocus();
    scan(SHIRT); openPay();
    const back = payBox().getByRole("button", { name: "Back" });
    await waitFor(() => expect(payBox().getByLabelText("Cash received")).toHaveFocus());
    back.focus();
    fireEvent.keyDown(back, { key: "8" });
    expect(back).toHaveFocus();
  });

  it("the Enter that opened the payment, still held down, does not pay", async () => {
    renderCounter();
    scan(SHIRT);
    openPay();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Payment" }), { key: "Enter", repeat: true });
    expect(sent()).toHaveLength(0);
  });

  it("the four arrows walk between the boxes and Ctrl+Delete removes the line", () => {
    renderCounter();
    scan(SHIRT); scan(SOCKS);
    entry().focus();
    key("ArrowUp"); expect(focused()).toBe("Item name, line 2");
    key("ArrowUp"); expect(focused()).toBe("Item name, line 1");
    key("ArrowLeft"); expect(focused()).toBe("SKU, line 1");
    key("ArrowRight"); key("ArrowRight"); expect(focused()).toBe("Size, line 1");
    key("ArrowRight"); expect(focused()).toBe("Quantity, line 1");
    key("ArrowDown"); expect(focused()).toBe("Quantity, line 2");
    key("ArrowDown"); expect(focused()).toBe("Item name, line 3");
    key("ArrowUp");
    key("Delete", { ctrlKey: true });
    expect(lines()).toEqual(["School shirt · 30"]);
  });

  it("the same pack twice is one line of two; a scan that lands in the quantity box is a scan, not a quantity", async () => {
    renderCounter();
    scan(SHIRT); scan(SHIRT);
    expect(lines()).toEqual(["School shirt · 30"]);
    expect(cell(1, "Quantity")).toHaveValue("2");
    put(cell(1, "Quantity"), SHIRT);
    expect(cell(1, "Quantity")).toHaveValue("3");
    put(cell(1, "Discount per cent"), SOCKS);
    expect(lines()).toEqual(["School shirt · 30", "Socks"]);
    expect(cell(1, "Discount per cent")).toHaveValue("");
    // The customer asks for one more while the keyboard is on their name.
    fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: SHIRT } });
    fireEvent.keyDown(screen.getByLabelText("Customer name"), { key: "Enter" });
    expect(cell(1, "Quantity")).toHaveValue("4");
    expect(screen.getByLabelText("Customer name")).toHaveValue("");
    expect(screen.getByLabelText("Customer mobile")).toHaveValue("");
  });

  it("quantities: whole pieces, cloth in part metres, nothing else is taken", () => {
    renderCounter();
    scan(SHIRT); scan("1.3*8900000000106");
    put(cell(1, "Quantity"), "2.5");
    expect(toast.error).toHaveBeenCalledWith("Whole pieces only. Cloth is sold in part metres.");
    expect(cell(1, "Quantity")).toHaveValue("1");
    put(cell(1, "Quantity"), "0");
    expect(toast.error).toHaveBeenCalledWith("Enter the quantity");
    put(cell(2, "Quantity"), "2.75");
    expect(cell(2, "Quantity")).toHaveValue("2.75");
  });

  it("F10 right after typing takes the figure in the box; a refused figure holds the payment back", () => {
    renderCounter();
    scan(SHIRT);
    const box = cell(1, "Quantity");
    box.focus(); fireEvent.change(box, { target: { value: "2" } });
    press("F10");
    expect(payable()).toBe("₹910.00");
    fireEvent.click(payBox().getByRole("button", { name: "Back" }));
    cell(1, "Quantity").focus(); fireEvent.change(cell(1, "Quantity"), { target: { value: "0" } });
    press("F10");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("F4 lists the sizes with what is here; the line keeps its quantity and takes the other price", async () => {
    renderCounter();
    scan("2*" + SHIRT);
    press("F4");
    const list = within(await screen.findByRole("listbox", { name: "Sizes" }));
    expect(list.getAllByRole("option").length).toBeGreaterThan(1);
    fireEvent.change(cell(1, "Size"), { target: { value: "32" } });
    fireEvent.keyDown(cell(1, "Size"), { key: "Enter" });
    expect(lines()).toEqual(["School shirt · 32"]);
    expect(cell(1, "Quantity")).toHaveValue("2");
  });

  it("adds the camera barcode to the sale using the entered quantity", () => {
    renderCounter();
    scan("3*");
    // The camera's own button is hidden behind F3.
    readCamera(SOCKS, { getByRole: (r: string, o: object) => screen.getByRole(r, { ...o, hidden: true }) } as unknown as typeof screen);
    expect(lines()).toEqual(["Socks"]);
    expect(cell(1, "Quantity")).toHaveValue("3");
    expect(entry()).toHaveValue("");
  });

  it("several open bills: F2 opens another, both survive a reload", async () => {
    const page = renderCounter();
    scan(SHIRT); press("F2"); scan(SOCKS);
    const tabs = () => screen.getAllByRole("tab").map((t) => t.textContent);
    expect(tabs()).toEqual(["1 · 1 item", "2 · 1 item"]);
    page.unmount();
    renderCounter();
    await waitFor(() => expect(tabs()).toEqual(["1 · 1 item", "2 · 1 item"]));
    expect(lines()).toEqual(["Socks"]);
    fireEvent.click(screen.getByRole("tab", { name: /^1/ }));
    expect(lines()).toEqual(["School shirt · 30"]);
  });

  it("holds and resumes with the keyboard", async () => {
    renderCounter();
    scan(SHIRT); press("F8");
    await waitFor(() => expect(lines()).toEqual([]));
    press("F9");
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(list).toHaveFocus());
    fireEvent.keyDown(list, { key: "Enter" });
    await waitFor(() => expect(lines()).toEqual(["School shirt · 30"]));
    expect(posStore.held(1)).toEqual([]);
  });

  describe("payment", () => {
    it("a split fills in the rest, refuses too much, and shows only the ways the settings allow", async () => {
      renderCounter({ catalog: { ...goldenCatalog, policy: { ...goldenCatalog.policy, allow_split_tender: false } } });
      scan(SHIRT); openPay(); payMode("Split payment");
      expect(payBox().queryByRole("radio", { name: "Cash + UPI" })).not.toBeInTheDocument();
      expect(payBox().queryByRole("radio", { name: "Cash + UPI + Card" })).not.toBeInTheDocument();
      expect(payBox().getByRole("button", { name: "Save and print" })).toBeDisabled();
      amount("Cash amount", "200");
      expect(payBox().getByLabelText("Card amount")).toHaveValue("255");
      amount("Card amount", "300");
      expect(payBox().getByRole("alert")).toHaveTextContent("₹45.00 more than the bill amount");
      amount("Card amount", "255");
      complete();
      await waitFor(() => expect(payBox().getByRole("alert")).toHaveTextContent("card slip"));
      amount(/Card slip/, "4242");
      complete(); await nextBill();
      expect(sent()[0]).toMatchObject({ payment_type: "mixed", cash_amount: 200, card_amount: 255, card_ref: "4242" });
    });

    it("cash and UPI are one split bill with both amounts", async () => {
      renderCounter();
      scan(SHIRT); openPay();
      fireEvent.keyDown(screen.getByRole("dialog", { name: "Payment" }), { key: "4", altKey: true });
      amount("Cash amount", "155.50");
      complete(); await nextBill();
      expect(sent()[0]).toMatchObject({ payment_type: "split", cash_amount: 155.5, upi_amount: 299.5 });
    });

    it("cash received: the change, too little, and a scan that landed in the box", () => {
      renderCounter();
      scan(SHIRT); openPay();
      amount("Cash received", "500");
      expect(document.querySelector("[data-change]")).toHaveTextContent("₹45.00");
      amount("Cash received", "400");
      expect(payBox().getByRole("alert")).toHaveTextContent("₹55.00 short");
      amount("Cash received", SHIRT);
      expect(payBox().getByRole("alert")).toHaveTextContent("Check the cash received");
      expect(payBox().getByRole("button", { name: "Save only" })).toBeDisabled();
    });

    it("credit is offered online only and asks who pays later", async () => {
      apiGet.mockImplementation(async (p: string) => ({ data: p === "/pos/customers" ? [{ id: 3, code: "C3", name: "Sri Hospital", mobile: null, credit_limit: 5000, exposure: 0, available: 5000 }] : [] }));
      renderCounter();
      scan(SHIRT); openPay(); payMode("Credit");
      fireEvent.click(await screen.findByRole("option", { name: /Sri Hospital/ }));
      expect(await payBox().findByText("Sri Hospital")).toBeInTheDocument();
      complete(); await nextBill();
      expect(sent()[0]).toMatchObject({ payment_type: "account", party_id: 3, account_amount: 455 });
      cleanup(); setNetwork(false);
      renderCounter({ online: false });
      scan(SHIRT); openPay();
      expect(payBox().queryByRole("radio", { name: "Credit" })).not.toBeInTheDocument();
      expect(payBox().queryByRole("button", { name: "Credit voucher" })).not.toBeInTheDocument();
    });

    it("credit by keys only: the customer box keeps the keyboard, then it comes back to the payment", async () => {
      apiGet.mockImplementation(async (p: string) => ({ data: p === "/pos/customers" ? [{ id: 3, code: "C3", name: "Sri Traders", mobile: null, credit_limit: 5000, exposure: 0, available: 5000 }] : [] }));
      renderCounter();
      scan(SHIRT); openPay();
      await waitFor(() => expect(payBox().getByLabelText("Cash received")).toHaveFocus());
      key("5", { altKey: true });
      const who = await screen.findByPlaceholderText("Customer name, code or phone");
      await new Promise((r) => setTimeout(r, 80));   // the payment box looks for its own box a moment later
      expect(who).toHaveFocus();
      await screen.findByRole("option", { name: /Sri Traders/ });
      key("Enter");
      await waitFor(() => expect(payBox().getByRole("button", { name: "Save and print" })).toHaveFocus());
      key("Enter", { ctrlKey: true });
      await screen.findByRole("dialog", { name: /saved$/ });
      expect(sent()[0]).toMatchObject({ payment_type: "account", party_id: 3, account_amount: 455 });
    });
    it("QA3-D1: a credit voucher lowers what is payable and the quick notes", async () => {
      apiGet.mockImplementation(async (p: string) => ({ data: p === "/pos/vouchers/lookup" ? { id: 5, code: "CV-300", amount: 300, balance: 300, status: "active", expires_on: null, customer_name: "Walk-in" } : [] }));
      renderCounter();
      scan(SHIRT); openPay();
      fireEvent.click(payBox().getByRole("button", { name: "Credit voucher" }));
      fireEvent.change(await screen.findByPlaceholderText("CV-XXXX"), { target: { value: "CV-300" } });
      fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
      await screen.findByText("CV-300");
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() => expect(payable()).toBe("₹155.00"));
      expect(payBox().getByRole("button", { name: "₹155" })).toBeInTheDocument();
      expect(payBox().queryByRole("button", { name: "₹455" })).not.toBeInTheDocument();
      complete(); await nextBill();
      expect(sent()[0]).toMatchObject({ cash_amount: 155, vouchers: [{ code: "CV-300", amount: 300 }] });
    });

    it("after the voucher box and after ticking the advance, the keyboard is back where Enter saves", async () => {
      apiGet.mockImplementation(async (p: string) => ({ data: p === "/pos/vouchers/lookup" ? { id: 5, code: "CV-300", amount: 300, balance: 300, status: "active", expires_on: null, customer_name: "Walk-in" }
        : p === "/students/lookup" ? [{ id: 7, kind: "student", school_id: 1, school_name: "Green Park", name: "Arun K", phone: "9842012345", balance: 700 }] : [] }));
      renderCounter();
      scan(SHIRT);
      fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: "aru" } });
      await screen.findByRole("option", { name: /Arun K/ });
      fireEvent.keyDown(screen.getByLabelText("Customer name"), { key: "Enter" });
      await waitFor(() => expect(payBox().getByLabelText("Cash received")).toHaveFocus());
      press("v", { alt: true });
      fireEvent.change(await screen.findByPlaceholderText("CV-XXXX"), { target: { value: "CV-300" } });
      key("Enter");
      await screen.findByText("CV-300");
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() => expect(payBox().getByLabelText("Cash received")).toHaveFocus());
      const tick = payBox().getByRole("checkbox", { name: /Use advance/ });
      tick.focus(); fireEvent.click(tick);
      await waitFor(() => expect(payBox().getByRole("button", { name: "Save and print" })).toHaveFocus());   // the advance pays it all
      key("Enter", { ctrlKey: true });
      await screen.findByRole("dialog", { name: /saved$/ });
      expect(sent()[0]).toMatchObject({ student_id: 7, advance_amount: 455, cash_amount: 0 });
    });

    it("an exchange for something cheaper: the box after saving says what to give back", async () => {
      apiPost.mockImplementation(async (p: string, b) => (p === "/pos/sync" ? { data: { results: b.bills.map((x: { local_id: string }) => ({ local_id: x.local_id, status: "accepted", bill_id: 9 })) } } : { data: { value: 600, offer_clawback: 0, lines: [{ source_line_id: 1, value: 600 }] } }));
      renderCounter({ incomingExchange: { bill_id: 8, bill_no: "GD1-000050", reason: "size", condition: "to_check", credit: 600, allowed_by: "", barcode_present: null, lines: [{ source_line_id: 1, qty: 1, piece_codes: [], label: "Blazer", uom: "pc", value: 600 }] } });
      await screen.findByText(/Coming back from GD1-000050/);
      scan(SHIRT); openPay();
      await waitFor(() => expect(screen.getByRole("dialog", { name: "Payment" })).toHaveTextContent("Give back ₹145.00 to the customer"));
      complete();
      const box = await screen.findByRole("dialog", { name: /saved$/ });
      expect(box).toHaveTextContent(/Change to return\s*₹145\.00/);
      expect(sent()[0]).toMatchObject({ payment_type: "exchange", cash_amount: 0, exchange: { bill_id: 8 } });
    });

    it("QA3-D11: offers only the advance that is free after a pending refund", async () => {
      lookup([{ id: 7, kind: "student", school_id: 1, school_name: "Green Park", name: "Arun K", phone: "9842012345", balance: 700, pending_refund_amount: 100, available_balance: 100 }]);
      renderCounter();
      scan(SHIRT);
      fireEvent.change(screen.getByLabelText("Customer name"), { target: { value: "aru" } });
      const hit = await screen.findByRole("option", { name: /Arun K/ });
      expect(hit).toHaveTextContent("Advance ₹100.00");
      fireEvent.keyDown(screen.getByLabelText("Customer name"), { key: "Enter" });
      expect(screen.getByText("₹100.00 held for pending refund")).toBeInTheDocument();
      await waitFor(() => expect(payable()).toBe("₹455.00"));
      fireEvent.click(payBox().getByRole("checkbox", { name: /Use advance ₹100\.00/ }));
      expect(payable()).toBe("₹355.00");
      complete(); await nextBill();
      expect(sent()[0]).toMatchObject({ student_id: 7, advance_amount: 100, cash_amount: 355 });
    });
  });

  describe("discounts", () => {
    it("asks for the reason; F7 goes to the box; a cashier without the right is told", async () => {
      renderCounter();
      scan(SHIRT);
      press("F7");
      await waitFor(() => expect(screen.getByLabelText("Discount per cent")).toHaveFocus());
      fireEvent.change(document.activeElement!, { target: { value: "10" } });
      key("Enter");
      expect(total()).toBe("₹409.50");
      await waitFor(() => expect(focused()).toBe("Reason for the discount"));
      press("F10");
      expect(toast.error).toHaveBeenCalledWith("Give a reason for the discount (F7)");
      fireEvent.change(screen.getByLabelText("Reason for the discount"), { target: { value: "Sibling" } });
      openPay();
      expect(payable()).toBe("₹409.50");
      cleanup(); localStorage.clear();
      renderCounter({ catalog: { ...goldenCatalog, policy: { ...goldenCatalog.policy, can_discount: false } } });
      scan(SHIRT); press("F7");
      expect(toast.error).toHaveBeenCalledWith("A discount on the bill needs a supervisor");
      put(cell(1, "Discount per cent"), "50");
      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/Up to 10% on this line/));
      expect(total()).toBe("₹455");
    });

    it("no discount on a locked item", () => {
      renderCounter();
      scan("8900000000108");
      expect(cell(1, "Discount per cent")).toHaveAttribute("readonly");
      press("d", { alt: true });
      expect(toast.error).toHaveBeenCalledWith("No discount is allowed on this item");
    });
  });

  describe("stock", () => {
    const few = items((i) => (i.id === 101 ? { available: 1, godown_available: 40, rack: "B-2" } : {}));
    it("tells everybody that the godown has it; only those who move stock can bring it, and the bill stays", async () => {
      renderCounter({ catalog: few });
      scan("3*" + SHIRT);
      const line = () => document.querySelector("[data-item-line]")!;
      expect(line()).toHaveTextContent("Only 1 pcs in this shop, 2 pcs short.");
      expect(line()).toHaveTextContent("The godown has 40 pcs.");
      expect(screen.queryByRole("button", { name: /^Bring/ })).not.toBeInTheDocument();
      cleanup(); localStorage.clear();
      renderCounter({ catalog: few }, ["pos.use", "stock.transfer"]);
      scan("3*" + SHIRT);
      fireEvent.click(screen.getByRole("button", { name: "Bring 2 pcs" }));
      expect(await screen.findByRole("dialog", { name: "Transfer" })).toHaveTextContent("2 of School shirt · 30 to 2");
      expect(lines()).toEqual(["School shirt · 30"]);
    });

    it("warns but never blocks: the server decides", async () => {
      renderCounter({ catalog: few });
      scan("3*" + SHIRT);
      expect(toast.warning.mock.calls[0][0]).toContain("only 1 pcs here");
      complete(); await nextBill();
      expect(sent()[0].lines).toMatchObject([{ variant_id: 101, qty: 3 }]);
    });

    it("shows shop, after this bill, godown, rack and GST of the line", () => {
      renderCounter({ catalog: items((i) => (i.id === 101 ? { available: 5, godown_available: 40, rack: "B-2" } : {})) });
      scan("2*" + SHIRT);
      expect(document.querySelector("[data-item-line]")!.textContent).toMatch(/In shop 5.*After this bill 3.*Godown 40.*Rack B-2.*GST 5%/);
    });
  });

  it("QA1-D14: a void piece is refused with its reason even when the saved list still has it", async () => {
    apiGet.mockImplementation(async (p: string) => ({ data: p.startsWith("/piece-barcodes/lookup") ? { code: "PB-000110", variant_id: 101, location_id: 2, location_name: "Karur Shop", status: "void", bill_no: null, sale_rate: 455, void_reason: "Damaged tag" } : [] }));
    renderCounter({ catalog: { ...goldenCatalog, piece_barcodes: [{ code: "PB-000110", variant_id: 101, sale_rate: 455 }] } });
    scan("PB-000110");
    expect(entry()).toHaveValue("");   // free for the next scan while the server is asked
    await waitFor(() => expect(String(toast.error.mock.calls[0]?.[0])).toMatch(/void.*Damaged tag/i));
    expect(lines()).toEqual([]);
    expect(posStore.catalog(1)!.piece_barcodes).toEqual([]);
  });

  it("sets: another school's is refused, a school group's is added, an item without a price is named", () => {
    const belt = { ...goldenCatalog.items[0], id: 900, item_id: 900, name: "Loose belt", label: "Loose belt", variant_sku: "BELT-00", sku: "BELT-00", barcode: "BELT-00", rate: 0, price_breaks: [] };
    const set = { ...goldenCatalog.bundles![0], school_id: null };
    renderCounter({ catalog: { ...goldenCatalog, stall_school_id: 1, schools: [{ id: 1, name: "Green Park", group_id: 9 }], items: [...goldenCatalog.items, belt],
      bundles: [{ ...set, id: 40, code: "OTHER-SET", barcode: "OTHER-SET", name: "Other branch set", school_id: 2 }, { ...set, id: 41, code: "GROUP-SET", barcode: "GROUP-SET", name: "Group uniform set", school_group_id: 9 }] } });
    scan("OTHER-SET");
    expect(toast.error).toHaveBeenCalledWith("Other branch set is for another school.");
    scan("GROUP-SET");
    expect(lines()).toEqual(["Group uniform set"]);
    type("BELT-00");
    expect(screen.getByRole("option", { name: /Loose belt.*Price missing/ })).toBeInTheDocument();
    fireEvent.keyDown(entry(), { key: "Enter" });
    expect(toast.error).toHaveBeenCalledWith("Loose belt has no price for this school and quantity.");
  });

  it("a fixed-price set takes a part that has a price only for this school", () => {
    const only = goldenCatalog.items.map((i) => (i.id === 101 ? { ...i, rate: 0, price_breaks: [], school_prices: { 1: [{ min_qty: 0.001, rate: 200, tax_included: false, price_rule_id: 8, discount_cap: null }] } } : i));
    renderCounter({ catalog: { ...goldenCatalog, stall_school_id: 1, items: only, bundles: [{ id: 42, code: "FIXED-SET", name: "Fixed price set", kind: "set", tier: null, school_id: 1, size: null, barcode: "FIXED-SET", price: 450, available: 10, parts: [{ variant_id: 101, qty: 1 }, { variant_id: 107, qty: 1 }] }] } });
    scan("FIXED-SET");
    expect(lines()).toEqual(["Fixed price set"]);
    expect(total()).toBe("₹450");
  });

  it("F1 lists the keys of the counter", async () => {
    renderCounter();
    press("F1");
    const list = within(await screen.findByRole("dialog", { name: "Keys of the counter" }));
    for (const what of ["New bill", "Scan with the camera", "Another size", "Customer", "Discount on the bill", "Hold the bill", "Held bills", "Pay and save", "Print the last bill again", "Quick items", "Order for later", "Use the student's advance"]) expect(list.getByText(what)).toBeInTheDocument();
  });

  it("another size of a line already on the bill joins that line", () => {
    renderCounter();
    scan(SHIRT); scan(SHIRT32);
    cell(2, "Size").focus();
    fireEvent.change(cell(2, "Size"), { target: { value: "30" } });
    fireEvent.keyDown(cell(2, "Size"), { key: "Enter" });
    expect(lines()).toEqual(["School shirt · 30"]);
    expect(cell(1, "Quantity")).toHaveValue("2");
  });

  it("the counter's name and number stand on top, with this and the last bill", async () => {
    renderCounter({ device: { ...goldenDevice, last_receipt_no: "GD1-000120" } });
    expect(document.querySelector("[data-this-bill]")).toHaveTextContent("GD1-000121");
    scan(SOCKS); complete(); await nextBill();
    expect(document.querySelector("[data-last-bill]")).toHaveTextContent("GD1-000121 ₹79.90");
    expect(document.querySelector("[data-this-bill]")).toHaveTextContent("GD1-000122");
  });
});
