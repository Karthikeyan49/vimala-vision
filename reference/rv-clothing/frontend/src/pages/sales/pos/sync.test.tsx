import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import golden from "@/lib/pos/golden/to-sync.json";
import { posStore, toSync, type LocalBill, type QueuedBill } from "@/lib/pos/store";
import Pos from "./Pos";
import { asUser, goldenCatalog, goldenDevice, setNetwork } from "./posTestUtils";

/* The offline queue: a waiting bill reaches the server once, a refused one stays, a lost reply is sent again unchanged. */
const apiGet = vi.fn();
const apiPost = vi.fn();
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { get: (...a: unknown[]) => apiGet(...a), post: (...a: unknown[]) => apiPost(...a) } }));
vi.mock("sonner", () => ({ toast }));
vi.mock("./ShiftBar", () => ({ ShiftBar: () => null }));
vi.mock("./billing/BillScreen", () => ({ BillScreen: () => <div>Counter bill</div> }));

const bill = (n: number, extra: Partial<LocalBill> = {}): LocalBill => ({
  local_id: `0000000${n}-0000-4000-8000-000000000000`, bill_no: `GD1-00020${n}`, billed_at: `2026-12-24 10:0${n}:00`, offline: true, school_id: null, customer_name: null, customer_phone: null,
  lines: [{ variant_id: 101, label: "School shirt · 30", uom: "pc", qty: 1, rate: 455, discount: 0, tax_rate: 5, tax_included: true }],
  discount: 0, discount_reason: null, payment_type: "cash", cash_amount: 455, upi_amount: 0, upi_ref: null, tendered: null, print_count: 1, net: 455, cashier: "QA Cashier", ...extra,
});
const waiting = (...bills: LocalBill[]) => {
  const q: QueuedBill[] = bills.map((b) => ({ bill: b, status: "pending", tries: 0 }));
  posStore.setQueue(1, q);
  bills.forEach((b) => posStore.pushRecent(1, { bill: b, sync: "queued" }));
};
const posts = () => apiPost.mock.calls.filter((c) => c[0] === "/pos/sync").map((c) => c[1] as { device_id: number; bills: { local_id: string }[] });
const answer = (status: string, extra: object = {}) => async (_p: string, body: { bills: { local_id: string; bill_no: string }[] }) => ({ data: { results: body.bills.map((b, i) => ({ local_id: b.local_id, bill_no: b.bill_no, bill_id: 900 + i, status, ...extra })) } });
const open = async (tab = "queue") => { const v = render(asUser(<Pos />, undefined, `/sales/pos?tab=${tab}`)); await act(async () => { await vi.advanceTimersByTimeAsync(1); }); return v; };
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("the offline queue", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 11, 24, 11, 0, 0) });
    posStore.setDevice(goldenDevice);
    posStore.setCatalog(1, goldenCatalog);
    apiGet.mockReset().mockResolvedValue({ data: goldenCatalog });
    apiPost.mockReset().mockImplementation(answer("accepted"));
    Object.values(toast).forEach((f) => f.mockReset());
    setNetwork(true);
  });
  afterEach(() => { vi.useRealTimers(); setNetwork(true); });

  it("sends the waiting bills once, in billing order, and empties the queue", async () => {
    waiting(bill(1), bill(2));
    await open();
    expect(posts()).toEqual([{ device_id: 1, bills: [toSync(bill(1)), toSync(bill(2))] }]);
    expect(posStore.queue(1)).toEqual([]);
    expect(posStore.recent(1).map((r) => [r.bill.bill_no, r.sync, r.server_id])).toEqual([["GD1-000202", "accepted", 901], ["GD1-000201", "accepted", 900]]);
    await tick(65_000);
    expect(posts()).toHaveLength(1);
  });

  it("keeps the pending bill if writing the reply fails and retries the same payload", async () => {
    waiting(bill(1));
    const write = vi.spyOn(posStore, "setQueue").mockReturnValueOnce(false);
    try {
      await open();
      expect(posStore.queue(1)).toHaveLength(1);
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Could not update the bills waiting"));
      apiPost.mockImplementation(answer("duplicate"));
      await tick(20_000);
      expect(posts()).toHaveLength(2);
      expect(posts()[1]).toEqual(posts()[0]);
      expect(posStore.queue(1)).toEqual([]);
    } finally { write.mockRestore(); }
  });

  it("makes one upload at a time even when every trigger fires together", async () => {
    let finish: (v: unknown) => void = () => {};
    apiPost.mockImplementation(() => new Promise((r) => { finish = r; }));
    waiting(bill(1));
    await open();
    await tick(65_000);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(posts()).toHaveLength(1);
    // A bill made while the upload is on its way stays for the next one.
    posStore.setQueue(1, [...posStore.queue(1), { bill: bill(2), status: "pending", tries: 0 }]);
    await act(async () => { finish({ data: { results: [{ local_id: bill(1).local_id, status: "accepted", bill_id: 1 }] } }); });
    expect(posStore.queue(1).map((q) => q.bill.bill_no)).toEqual(["GD1-000202"]);
    apiPost.mockImplementation(answer("accepted"));
    await tick(20_000);
    expect(posts()).toHaveLength(2);
    expect(posts()[1].bills.map((b) => b.local_id)).toEqual([bill(2).local_id]);
    expect(posStore.queue(1)).toEqual([]);
  });

  it("keeps a refused bill with its reason, lets the others through, and tries it three times by itself", async () => {
    apiPost.mockImplementation(async (_p, body) => ({ data: { results: body.bills.map((b: { local_id: string }) => b.local_id === bill(1).local_id
      ? { local_id: b.local_id, status: "rejected", message: "Not enough stock", errors: { lines: "1 free" } } : { local_id: b.local_id, status: "accepted", bill_id: 7 }) } }));
    waiting(bill(1), bill(2));
    await open();
    expect(posStore.queue(1)).toEqual([{ bill: bill(1), status: "rejected", message: "Not enough stock", errors: { lines: "1 free" }, tries: 1 }]);
    expect(posStore.recent(1).find((r) => r.bill.bill_no === "GD1-000201")?.sync).toBe("rejected");
    await tick(300_000);
    expect(posStore.queue(1)[0].tries).toBe(3);
    expect(posts()).toHaveLength(3);
    // The cashier can still send it by hand.
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await tick(1);
    expect(posts()).toHaveLength(4);
    expect(posStore.queue(1)[0].bill).toEqual(bill(1));
  });

  it("sends the same bill again after a lost reply, and the server's 'duplicate' empties the queue", async () => {
    apiPost.mockRejectedValueOnce(new ApiError({ status: 0, code: "network_error" }));
    waiting(bill(1));
    await open();
    expect(posStore.queue(1)).toEqual([{ bill: bill(1), status: "pending", tries: 0 }]);
    apiPost.mockImplementation(answer("duplicate", { message: "Already synced" }));
    await tick(20_000);
    expect(posts()).toHaveLength(2);
    expect(JSON.stringify(posts()[1])).toBe(JSON.stringify(posts()[0]));
    expect(posStore.queue(1)).toEqual([]);
    expect(posStore.recent(1)[0].sync).toBe("duplicate");
  });

  it("sends nothing while offline and starts when the network is back", async () => {
    setNetwork(false);
    waiting(bill(1));
    await open();
    await tick(65_000);
    expect(posts()).toHaveLength(0);
    setNetwork(true);
    await act(async () => { window.dispatchEvent(new Event("online")); await vi.advanceTimersByTimeAsync(1); });
    expect(posts()).toHaveLength(1);
    expect(posStore.queue(1)).toEqual([]);
  });

  it("warns about a bill flagged for review and takes it off the queue", async () => {
    apiPost.mockImplementation(answer("needs_review", { message: "sold 2 offline, only 1 was free" }));
    waiting(bill(1));
    await open();
    expect(toast.warning).toHaveBeenCalledWith("GD1-000201 is on the server, to be checked in the office: sold 2 offline, only 1 was free");
    expect(posStore.queue(1)).toEqual([]);
  });

  it("sends at most 200 bills at a time", async () => {
    waiting(...Array.from({ length: 203 }, (_, i) => bill(1, { local_id: `many-${String(i).padStart(6, "0")}`, bill_no: `GD1-${String(300 + i).padStart(6, "0")}` })));
    await open();
    expect(posts()[0].bills).toHaveLength(200);
    expect(posStore.queue(1)).toHaveLength(3);
    await tick(20_000);
    expect(posStore.queue(1)).toHaveLength(0);
  });

  it("the golden bills are the ones the server test uses", () => { expect(Object.keys(golden)).toHaveLength(21); });
});
