import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import type { PosDraft } from "@/lib/pos/draft";
import { posStore, toSync, type PosCatalog, type PosDevice } from "@/lib/pos/store";
import { BillScreen } from "./billing/BillScreen";
import Pos from "./Pos";
import { amount, asUser, billDiscount, cell, complete, goldenCatalog, goldenDevice, lines, nextBill, openPay, payBox, payMode, press, put, renderCounter, scan, setNetwork, total } from "./posTestUtils";

/* Completing a sale: online, offline, the line dropping in the middle, a refusal, an approval, a held bill, and receipt numbers over a reload. */
const apiGet = vi.fn();
const apiPost = vi.fn();
const print = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => true));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
const confirm = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => true));
vi.mock("@/lib/api/admin", () => ({ api: { get: (...a: unknown[]) => apiGet(...a), post: (...a: unknown[]) => apiPost(...a) } }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/confirm", () => ({ confirmAction: confirm }));
vi.mock("@/lib/pos/receipt", async (real) => ({ ...await real<object>(), printReceipt: print }));
vi.mock("./ShiftBar", () => ({ ShiftBar: () => null }));

type Sent = { local_id: string; bill_no: string; offline: boolean; lines: unknown[]; discount: number };
const sent = () => apiPost.mock.calls.filter((c) => c[0] === "/pos/sync").map((c) => (c[1] as { bills: Sent[] }).bills[0]);
const reply = (status: string, extra: object = {}) => async (_p: string, body: { bills: Sent[] }) => ({ data: { results: body.bills.map((b) => ({ local_id: b.local_id, bill_no: b.bill_no, bill_id: 77, status, ...extra })) } });
const lost = new ApiError({ status: 0, code: "network_error" });
const block: PosDevice = { ...goldenDevice, offline_policy: "block" };
const empty = () => waitFor(() => expect(lines()).toEqual([]));
const payError = async (text: string) => { await waitFor(() => expect(payBox().getByRole("alert")).toHaveTextContent(text)); };
const back = () => fireEvent.click(payBox().getByRole("button", { name: "Back" }));
const Shown = ({ catalog }: { catalog: PosCatalog }) => <BillScreen device={goldenDevice} catalog={catalog} cashier="c" online onCatalog={() => {}} onQueued={() => {}} />;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe("completing a sale", () => {
  beforeEach(() => {
    apiGet.mockReset().mockResolvedValue({ data: [] });
    apiPost.mockReset().mockImplementation(reply("accepted"));
    print.mockClear(); confirm.mockReset().mockResolvedValue(true);
    Object.values(toast).forEach((f) => f.mockReset());
    setNetwork(true);
  });
  afterEach(() => { setNetwork(true); });

  it("online: posts once, prints, keeps nothing in the queue and lowers the stock on the device", async () => {
    renderCounter();
    scan("2*8900000000101");
    complete(); complete(); press("F10"); press("F12");
    await nextBill();
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ bill_no: "GD1-000101", offline: false, cash_amount: 910 });
    expect(posStore.queue(1)).toEqual([]);
    expect(posStore.recent(1)[0]).toMatchObject({ sync: "accepted", server_id: 77, bill: { bill_no: "GD1-000101" } });
    expect(print).toHaveBeenCalledTimes(1);
    expect(posStore.catalog(1)!.items.find((i) => i.id === 101)!.available).toBe(498);
  });

  it("offline: queues the bill, prints it and lowers the stock, with no request", async () => {
    setNetwork(false);
    const onQueued = vi.fn();
    renderCounter({ online: false, onQueued });
    scan("8900000000101");
    complete();
    await nextBill();
    expect(apiPost).not.toHaveBeenCalled();
    expect(posStore.queue(1)).toHaveLength(1);
    expect(posStore.queue(1)[0]).toMatchObject({ status: "pending", tries: 0, bill: { bill_no: "GD1-000101", offline: true } });
    expect(onQueued).toHaveBeenCalledWith(posStore.queue(1));
    expect(print).toHaveBeenCalledTimes(1);
    expect(posStore.catalog(1)!.items.find((i) => i.id === 101)!.available).toBe(499);
  });

  it("checks a walk-in GSTIN offline and keeps it through Hold and sync", async () => {
    setNetwork(false);
    renderCounter({ online: false });
    scan("8900000000101");
    put(screen.getByLabelText("Customer name"), "Meena");
    fireEvent.change(screen.getByLabelText("Customer GSTIN"), { target: { value: "33ABCDE1234F1Z0" } });
    press("F10");
    expect(toast.error).toHaveBeenCalledWith("Enter a valid customer GSTIN.");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Customer GSTIN")).toHaveFocus());
    fireEvent.change(screen.getByLabelText("Customer GSTIN"), { target: { value: "33abcde1234f1z7" } });
    press("F8");
    await empty();
    expect(posStore.held(1)[0]).toMatchObject({ customer_gstin: "33ABCDE1234F1Z7", customer_name: "Meena" });
    press("F9");
    fireEvent.click(await screen.findByRole("option", { name: /Meena/ }));
    expect(screen.getByLabelText("Customer GSTIN")).toHaveValue("33ABCDE1234F1Z7");
    complete(); await nextBill();
    expect(toSync(posStore.queue(1)[0].bill)).toMatchObject({ customer_gstin: "33ABCDE1234F1Z7", offline: true });
  });

  it("offline with the 'block' policy: refuses the sale and keeps the cart", async () => {
    setNetwork(false);
    renderCounter({ device: block, online: false });
    scan("8900000000101");
    press("F10"); await settle();
    expect(toast.error).toHaveBeenCalledWith("This counter needs the network to complete a sale.");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(posStore.queue(1)).toEqual([]);
    expect(total()).toBe("₹455");
  });

  it("the line drops after the bill was sent: the same bill waits in the queue as an offline bill", async () => {
    apiPost.mockRejectedValueOnce(lost);
    renderCounter();
    scan("8900000000101");
    complete();
    await nextBill();
    const [first] = sent();
    const queued = posStore.queue(1);
    expect(queued).toHaveLength(1);
    expect(toSync(queued[0].bill)).toEqual({ ...first, offline: true });
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("a server fault (5xx) counts as a lost reply; a clear refusal (4xx) keeps the cart", async () => {
    apiPost.mockRejectedValueOnce(new ApiError({ status: 502, code: "server_error" }));
    renderCounter();
    scan("8900000000101");
    complete();
    await nextBill();
    expect(posStore.queue(1)).toHaveLength(1);
    apiPost.mockRejectedValueOnce(new ApiError({ status: 403, code: "forbidden", message: "You are not a cashier here" }));
    scan("8900000000102");
    complete();
    await payError("You are not a cashier here");
    expect(posStore.queue(1)).toHaveLength(1);
    expect(total()).toBe("₹455");
  });

  it("the line drops on a 'block' counter: the bill waits for confirmation, is not printed and stays an online bill", async () => {
    apiPost.mockRejectedValueOnce(lost);
    renderCounter({ device: block });
    scan("8900000000101");
    complete();
    await empty();
    expect(posStore.queue(1)[0].bill.offline).toBe(false);
    press("F12");   // no receipt until the server has said yes
    expect(print).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining("GD1-000101 waits for the server's answer"));
    expect(posStore.catalog(1)!.items.find((i) => i.id === 101)!.available).toBe(500);
  });

  it("a refused bill stays on the screen and is sent again with the same id and number", async () => {
    apiPost.mockImplementationOnce(reply("rejected", { message: "Not enough stock of School shirt · 30: 0 available." }));
    renderCounter();
    scan("8900000000101");
    complete();
    await payError("Not enough stock of School shirt · 30: 0 available.");
    expect(print).not.toHaveBeenCalled();
    back();
    scan("8900000000107");
    complete();
    await nextBill();
    const [a, b] = sent();
    expect([b.local_id, b.bill_no]).toEqual([a.local_id, a.bill_no]);
    expect(b.lines).toHaveLength(2);
    scan("8900000000101"); complete(); await nextBill();
    expect(sent()[2].bill_no).toBe("GD1-000102");
    expect(sent()[2].local_id).not.toBe(a.local_id);
  });

  it("an approval: the bill waits, then the very same bill is sent again", async () => {
    apiPost.mockImplementationOnce(reply("rejected", { message: "Discount approval #31 is pending.", errors: { approval_id: "31" } }));
    renderCounter();
    scan("8900000000101"); billDiscount("100", "Owner's friend");
    complete();
    expect(await screen.findByText(/Waiting for a supervisor to approve the discount \(no\. 31\)/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    complete();
    await nextBill();
    const [a, b] = sent().map((x) => ({ ...x, billed_at: null }));
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(screen.queryByText(/Waiting for a supervisor/)).not.toBeInTheDocument();
  });

  it("storage full: an offline bill that cannot be saved stays on the screen and is not printed", async () => {
    setNetwork(false);
    renderCounter({ online: false });
    scan("8900000000101");
    const set = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) { if (k.includes("queue")) throw new DOMException("full", "QuotaExceededError"); set.call(this, k, v); });
    complete();
    await payError("Could not save this bill on the counter.");
    spy.mockRestore();
    expect(print).not.toHaveBeenCalled();
    expect(total()).toBe("₹455");
    complete();
    await nextBill();
    expect(posStore.queue(1)[0].bill.bill_no).toBe("GD1-000101");
  });

  it("sends nothing before the payment is given; Back and Esc leave the bill as it was", async () => {
    renderCounter();
    scan("8900000000101");
    openPay(); back();
    openPay(); fireEvent.keyDown(screen.getByRole("dialog", { name: "Payment" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(apiPost).not.toHaveBeenCalled();
    expect(total()).toBe("₹455");
    expect(posStore.nextBillNo(goldenDevice)).toBe("GD1-000101");
  });

  it("Save only saves and does not print; Print in the box after it does", async () => {
    renderCounter();
    scan("8900000000101"); complete("Save only");
    const saved = within(await screen.findByRole("dialog", { name: "Bill GD1-000101 saved" }));
    expect(print).not.toHaveBeenCalled();
    fireEvent.click(saved.getByRole("button", { name: "Print" }));
    expect(print).toHaveBeenCalledTimes(1);
    expect(print.mock.calls[0].slice(3)).toEqual(["80", false]);
    expect(sent()).toHaveLength(1);
  });

  it("F12 prints the last bill again and never saves the open one", async () => {
    renderCounter();
    press("F12");
    expect(toast.info).toHaveBeenCalledWith("No bill was made on this counter yet");
    scan("8900000000101"); complete(); await nextBill();
    scan("8900000000107");
    apiPost.mockClear(); print.mockClear();
    press("F12");
    expect(print).toHaveBeenCalledTimes(1);
    expect(print.mock.calls[0][0]).toMatchObject({ bill_no: "GD1-000101" });
    expect(print.mock.calls[0][4]).toBe(true);
    openPay(); press("F12"); back();
    expect(sent()).toHaveLength(0);
    expect(lines()).toEqual(["Socks"]);
    expect(posStore.recent(1)).toHaveLength(1);
  });

  it("the server is known to be out of reach: the bill goes straight to the queue, with no wait", async () => {
    renderCounter({ online: false });   // the cable is in, nothing is behind it
    scan("8900000000101"); complete(); await nextBill();
    expect(sent()).toHaveLength(0);
    expect(posStore.queue(1)[0].bill).toMatchObject({ bill_no: "GD1-000101", offline: true });
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("holds a bill and brings it back whole, with its payment, customer and refused attempt", async () => {
    apiPost.mockImplementation(async (p: string, b) => (p === "/pos/sync" ? reply("rejected", { message: "No" })(p, b) : { data: {} }));
    apiGet.mockImplementation(async (p: string) => ({ data: p === "/pos/catalog" ? goldenCatalog : [] }));
    posStore.setDevice(goldenDevice); posStore.setCatalog(1, goldenCatalog);
    render(asUser(<Pos />));
    await settle();
    scan("2*8900000000041"); scan("8900000000101"); billDiscount("50", "Sibling");
    openPay(); payMode("Split payment"); amount("Cash amount", "1000");
    complete();
    await payError("No");
    expect(sent()).toHaveLength(1);
    back();
    const pay = total();
    press("F8");
    await empty();
    expect(posStore.held(1)).toHaveLength(1);
    scan("8900000000107"); expect(total()).toBe("₹79.90");
    fireEvent.click(screen.getByRole("button", { name: "Remove Socks" }));
    press("F9");
    fireEvent.click(await screen.findByRole("option", { name: /Walk-in customer/ }));
    await waitFor(() => expect(total()).toBe(pay));
    expect(posStore.held(1)).toEqual([]);
    complete();
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect({ ...sent()[1], billed_at: null }).toEqual({ ...sent()[0], billed_at: null });
  });

  it("receipt numbers go on after a reload, and after the server's last number on a cleared browser", async () => {
    renderCounter();
    scan("8900000000101"); complete(); await nextBill();
    cleanup();
    renderCounter();
    scan("8900000000101"); complete(); await nextBill();
    cleanup(); localStorage.clear();
    renderCounter({ device: { ...goldenDevice, last_receipt_no: "GD1-000102" } });
    scan("8900000000101"); complete(); await nextBill();
    expect(sent().map((b) => b.bill_no)).toEqual(["GD1-000101", "GD1-000102", "GD1-000103"]);
    expect(new Set(sent().map((b) => b.local_id)).size).toBe(3);
  });
});

/* The top risks of .local/annai/billing.md: a page that dies while saving, a bill changed after it was sent, a full device. */
describe("a bill is written down before it is sent", () => {
  const drafts = () => Object.keys(localStorage).filter((k) => k.startsWith("rv_pos_draft_1_")).map((k) => JSON.parse(localStorage.getItem(k)!).draft as PosDraft);
  const reopen = async () => {
    // A new page load: this page's own store is gone, only the device's storage is left.
    vi.resetModules();
    const { default: Page } = await import("./Pos");
    const { asUser: wrap } = await import("./posTestUtils");
    render(wrap(<Page />));
    await settle(); await settle();
  };
  beforeEach(() => {
    apiGet.mockReset().mockImplementation(async (p: string) => ({ data: p === "/pos/catalog" ? goldenCatalog : [] }));
    apiPost.mockReset(); print.mockClear(); confirm.mockReset().mockResolvedValue(true);
    Object.values(toast).forEach((f) => f.mockReset());
    setNetwork(true);
  });
  afterEach(() => setNetwork(true));

  it("the frozen bill is on the device when the request goes out, and gone after the answer", async () => {
    let during: PosDraft[] = [];
    apiPost.mockImplementation(async (p: string, b: { bills: Sent[] }) => { during = drafts(); return reply("accepted")(p, b); });
    renderCounter();
    scan("8900000000101"); complete(); await nextBill();
    expect(during).toHaveLength(1);
    expect(during[0]).toMatchObject({ status: "sending", attempt: { bill_no: "GD1-000101" } });
    expect(JSON.stringify(toSync(during[0].frozen!))).toBe(JSON.stringify(sent()[0]));
    expect(drafts()).toEqual([]);
  });

  it("the page is killed after the server saved the bill but before the answer: one row, the server says 'duplicate'", async () => {
    const rows = new Map<string, Sent>();   // the server's bills, one per local_id (PosController::postBill)
    const server = (b: Sent) => { const old = rows.has(b.local_id); if (!old) rows.set(b.local_id, b); return { local_id: b.local_id, bill_no: b.bill_no, bill_id: 77, status: old ? "duplicate" : "accepted" }; };
    apiPost.mockImplementationOnce((_p: string, body: { bills: Sent[] }) => { body.bills.map(server); return new Promise(() => {}); });
    renderCounter();
    scan("2*8900000000101"); complete();
    await waitFor(() => expect(rows.size).toBe(1));
    cleanup();
    apiPost.mockImplementation(async (_p: string, body: { bills: Sent[] }) => ({ data: { results: body.bills.map(server) } }));
    await reopen();
    await waitFor(() => expect(sent()).toHaveLength(2));
    await waitFor(() => expect(posStore.queue(1)).toEqual([]));
    expect(rows.size).toBe(1);
    expect(sent()[1]).toEqual(sent()[0]);
    expect(posStore.recent(1)[0]).toMatchObject({ sync: "duplicate", server_id: 77 });
    expect(drafts()).toEqual([]);
    expect(toast.warning).toHaveBeenCalledWith("GD1-000101 was being saved when the page closed. It is with the bills waiting.");
  });

  it("the page is killed before the server got the bill: it is still made, once", async () => {
    setNetwork(true);
    apiPost.mockImplementationOnce(() => new Promise(() => {}));
    renderCounter();
    scan("8900000000101"); complete();
    await waitFor(() => expect(sent()).toHaveLength(1));
    cleanup(); setNetwork(false);
    await reopen();
    expect(posStore.queue(1).map((q) => [q.bill.local_id, q.bill.bill_no, q.bill.offline])).toEqual([[sent()[0].local_id, "GD1-000101", false]]);
    expect(posStore.catalog(1)!.items.find((i) => i.id === 101)!.available).toBe(499);
    scan("8900000000107"); complete(); await nextBill();
    expect(posStore.queue(1).map((q) => q.bill.bill_no)).toEqual(["GD1-000101", "GD1-000102"]);
  });

  it("sent, no answer and no room for the queue: nothing can be changed, and the very same bill is sent again", async () => {
    apiPost.mockRejectedValueOnce(lost).mockImplementation(reply("duplicate"));
    renderCounter();
    scan("8900000000101");
    const set = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) { if (k.includes("queue")) throw new DOMException("full", "QuotaExceededError"); set.call(this, k, v); });
    complete();
    await payError("Could not save this bill on the counter.");
    spy.mockRestore();
    expect(drafts()[0].status).toBe("sending");
    expect(payBox().queryByRole("radiogroup")).not.toBeInTheDocument();
    back();
    scan("8900000000107"); fireEvent.click(screen.getByRole("button", { name: "Remove School shirt · 30" }));
    expect(total()).toBe("₹455");
    expect(toast.info).toHaveBeenCalledWith("This bill was sent already. Save it again before you change anything.", expect.anything());
    complete(); await nextBill();
    expect(JSON.stringify(sent()[1])).toBe(JSON.stringify(sent()[0]));
    expect(drafts()).toEqual([]);
  });

  it("no room to write the bill down: it is not sent at all", async () => {
    renderCounter();
    scan("8900000000101");
    const set = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) { if (k.includes("draft")) throw new DOMException("full", "QuotaExceededError"); set.call(this, k, v); });
    complete();
    await payError("Could not save this bill on the counter.");
    spy.mockRestore();
    expect(sent()).toHaveLength(0);
    back();
    apiPost.mockImplementation(reply("accepted"));
    scan("8900000000107"); complete(); await nextBill();
    expect(sent()[0]).toMatchObject({ bill_no: "GD1-000101" });
    expect(sent()[0].lines).toHaveLength(2);
  });

  it("nothing can be added while the answer is awaited", async () => {
    let answer: (v: unknown) => void = () => {};
    apiPost.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    renderCounter();
    scan("8900000000101"); complete();
    await waitFor(() => expect(sent()).toHaveLength(1));
    scan("8900000000107");
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Payment" }), { key: "Escape" });
    expect(payBox().getByRole("button", { name: /Saving/ })).toBeDisabled();
    expect(total()).toBe("₹455");
    answer({ data: { results: [{ local_id: sent()[0].local_id, status: "rejected", message: "No stock" }] } });
    await payError("No stock");
    back();
    scan("8900000000107");
    expect(total()).toBe("₹534.90");
  });

  it("restores an approval after a reload and retries with the same items, id and number", async () => {
    apiPost.mockImplementationOnce(reply("rejected", { errors: { approval_id: "31" } }));
    renderCounter();
    scan("8900000000101"); billDiscount("100", "Owner's friend"); complete();
    await screen.findByText(/Waiting for a supervisor/);
    expect(drafts()[0]).toMatchObject({ status: "approval", approvalId: 31 });
    cleanup();
    apiPost.mockImplementation(reply("accepted"));
    await reopen();
    await screen.findByText(/Waiting for a supervisor/);
    complete(); await nextBill();
    const [a, b] = sent();
    expect(b).toMatchObject({ local_id: a.local_id, bill_no: a.bill_no, lines: a.lines, discount: a.discount });
    expect(drafts()).toEqual([]);
  });

  it("items and prices stay frozen until the cashier stops waiting for approval", async () => {
    apiPost.mockImplementation(reply("rejected", { message: "Discount approval #31 is pending.", errors: { approval_id: "31" } }));
    const dearer = { ...goldenCatalog, items: goldenCatalog.items.map((i) => ({ ...i, rate: i.rate + 10, price_breaks: i.price_breaks?.map((p) => ({ ...p, rate: p.rate + 10 })) })) };
    const { rerender } = render(asUser(<Shown catalog={goldenCatalog} />));
    scan("8900000000101"); billDiscount("100", "Owner's friend"); complete();
    await screen.findByText(/Waiting for a supervisor/);
    rerender(asUser(<Shown catalog={dearer} />));
    complete();
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].lines).toEqual(sent()[0].lines);
    await screen.findByText(/Waiting for a supervisor/);
    scan("8900000000107");
    expect(total()).toBe("₹355");
    put(cell(1, "Quantity"), "3");
    expect(total()).toBe("₹355");
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting and edit" }));
    scan("8900000000107");
    await waitFor(() => expect(screen.queryByText(/Waiting for a supervisor/)).not.toBeInTheDocument());
    expect(total()).toBe("₹454.90");   // 465 + 89.90 − 100
  });
});
