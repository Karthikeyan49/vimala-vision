import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blankDraft, draftStore, isBlank, thaw, type PosDraft } from "./draft";
import { posStore, withCounterLock, type PosDevice } from "./store";

const bill = (name: string, at = "2026-12-24 10:00:00"): PosDraft => ({ ...blankDraft(), id: name, created_at: at, walkIn: { name, phone: "" } });
const saved = () => Object.keys(localStorage).filter((k) => k.startsWith("rv_pos_draft_")).sort();

/** The browser's Web Locks, as much as the store uses: a lock is held until its tab is closed. */
function fakeLocks() {
  const held = new Map<string, () => void>();
  const turn: Record<string, Promise<unknown>> = {};
  return {
    close: (tab: string) => held.delete(`rv_pos_tab_${tab}`),
    request: (name: string, fn: () => Promise<unknown>) => {
      if (name.startsWith("rv_pos_tab_")) { held.set(name, () => {}); void fn(); return new Promise(() => {}); }
      return (turn[name] = (turn[name] ?? Promise.resolve()).then(fn));
    },
    query: async () => ({ held: [...held.keys()].map((name) => ({ name })) }),
  };
}

describe("open bills on the device", () => {
  let locks: ReturnType<typeof fakeLocks>;
  beforeEach(() => { localStorage.clear(); locks = fakeLocks(); Object.defineProperty(navigator, "locks", { configurable: true, value: locks }); });
  afterEach(() => { vi.restoreAllMocks(); Reflect.deleteProperty(navigator, "locks"); });

  it("keeps each bill under a key of its own and gives them back after a refresh, oldest first", async () => {
    const before = draftStore(1, "a");
    await before.open();
    before.save(bill("Second", "2026-12-24 11:00:00")); before.save(bill("First")); before.save(blankDraft());
    expect(saved()).toEqual(["rv_pos_draft_1_First", "rv_pos_draft_1_Second"]);
    locks.close("a");
    const after = draftStore(1, "b");
    await after.open();
    expect(after.mine().map((d) => d.id)).toEqual(["First", "Second"]);
    expect(draftStore(2, "c").mine()).toEqual([]);
  });

  it("two tabs: neither sees the other's bill as its own, and neither can write over it", async () => {
    const a = draftStore(1, "a"), b = draftStore(1, "b");
    await Promise.all([a.open(), b.open()]);
    a.save(bill("A")); b.save(bill("B"));
    expect(a.mine().map((d) => d.id)).toEqual(["A"]);
    expect(a.elsewhere().map((d) => d.id)).toEqual(["B"]);
    expect(a.save({ ...bill("B"), discReason: "from A" })).toBe("taken");
    a.drop("B");
    expect(b.mine()[0].discReason).toBe("");
    const c = draftStore(1, "c");
    await c.open();
    expect(c.mine()).toEqual([]);
  });

  it("two tabs opened together after a crash: one of them takes the bill, not both", async () => {
    draftStore(1, "dead").save(bill("X"));
    const a = draftStore(1, "a"), b = draftStore(1, "b");
    await Promise.all([a.open(), b.open()]);
    expect([...a.mine(), ...b.mine()].map((d) => d.id)).toEqual(["X"]);
  });

  it("a bill brought to another tab, or finished there, cannot be written again by the first tab", async () => {
    const a = draftStore(1, "a"), b = draftStore(1, "b");
    await a.open(); await b.open();
    a.save(bill("X"));
    expect(b.bring("X")?.id).toBe("X");
    expect(a.save({ ...bill("X"), discReason: "late" })).toBe("taken");
    b.drop("X");
    expect(a.save(bill("X"))).toBe("taken");
    expect(saved()).toEqual([]);
    a.save({ ...bill("Y"), status: "sending" });
    expect(b.bring("Y")).toBeNull();
  });

  it("without browser locks the bills are still taken over and never written twice", async () => {
    Reflect.deleteProperty(navigator, "locks");
    const a = draftStore(1, "a"); await a.open(); a.save(bill("X"));
    const b = draftStore(1, "b"); await b.open();
    expect(b.mine().map((d) => d.id)).toEqual(["X"]);
    expect(a.save(bill("X"))).toBe("taken");
  });

  it("says when the device is full, and skips a broken entry", () => {
    const a = draftStore(1, "a");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    expect(a.save(bill("X"))).toBe("full");
    vi.restoreAllMocks();
    localStorage.setItem("rv_pos_draft_1_bad", "{oops"); localStorage.setItem("rv_pos_draft_1_odd", "{\"draft\":{\"id\":\"odd\"}}");
    expect(a.mine()).toEqual([]);
  });

  it("an emptied bill is taken off the device; thaw only ends the wait for an approval", () => {
    const a = draftStore(1, "a");
    a.save(bill("X")); a.save({ ...bill("X"), walkIn: { name: "", phone: "" } });
    expect(saved()).toEqual([]);
    expect(isBlank({ ...blankDraft(), status: "sending" })).toBe(false);
    expect(thaw({ ...bill("X"), status: "approval", approvalId: 3 })).toMatchObject({ status: "open", approvalId: null });
    const sending: PosDraft = { ...bill("X"), status: "sending" };
    expect(thaw(sending)).toBe(sending);
  });

  it("serializes two tabs reserving the next receipt and appending to the same queue", async () => {
    const device = { id: 1, receipt_prefix: "GD1", last_receipt_no: "GD1-000100" } as PosDevice;
    const reserve = () => withCounterLock(1, async () => {
      const queue = posStore.queue(1);
      const bill_no = posStore.nextBillNo(device);
      await Promise.resolve();
      expect(posStore.setQueue(1, [...queue, { bill: { bill_no } as never, status: "pending", tries: 0 }])).toBe(true);
    });
    await Promise.all([reserve(), reserve()]);
    expect(posStore.queue(1).map((q) => q.bill.bill_no)).toEqual(["GD1-000101", "GD1-000102"]);
  });

  it("never gives a receipt number it could not write down", () => {
    const device = { id: 1, receipt_prefix: "GD1", last_receipt_no: "GD1-000100" } as PosDevice;
    posStore.setDevice(device);
    expect(posStore.peekBillNo(device)).toBe("GD1-000101");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(posStore.nextBillNo(device)).toBeNull();
    vi.restoreAllMocks();
    expect([posStore.nextBillNo(device), posStore.nextBillNo(device), posStore.peekBillNo(device)]).toEqual(["GD1-000101", "GD1-000102", "GD1-000103"]);
  });
});
