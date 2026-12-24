import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { blankDraft, draftStore, posDrafts, type PosDraft } from "@/lib/pos/draft";
import { addItem } from "@/lib/pos/priceCart";
import type { PosCatalog, PosDevice } from "@/lib/pos/store";
import { goldenCatalog, goldenDevice } from "./posTestUtils";
import { useDrafts } from "./useDrafts";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

let nextId = 100;
/** Every test is its own counter, so its page has a store of its own. */
const counter = (): PosDevice => ({ ...goldenDevice, id: ++nextId });
const dearer: PosCatalog = { ...goldenCatalog, generated_at: "2027-01-02T09:00:00Z", items: goldenCatalog.items.map((i) => ({ ...i, rate: i.rate + 10, price_breaks: i.price_breaks?.map((p) => ({ ...p, rate: p.rate + 10 })) })) };
const show = async (device: PosDevice, catalog = goldenCatalog) => {
  const h = renderHook(({ c }) => useDrafts(device, c), { initialProps: { c: catalog } });
  await waitFor(() => expect(h.result.current.ready).toBe(true));
  const scan = (id: number, n = 1) => act(() => { h.result.current.apply((d, view) => addItem(d, view, view.items.find((i) => i.id === id)!, n, { online: true, device })); });
  return { ...h, bills: () => h.result.current, scan };
};
const saved = (d: PosDevice) => Object.keys(localStorage).filter((k) => k.startsWith(`rv_pos_draft_${d.id}_`)).length;

describe("several open bills", () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); Object.values(toast).forEach((f) => f.mockReset()); });

  it("keeps each bill on the device at every change and brings them back, with the same one open", async () => {
    const device = counter();
    const a = await show(device);
    expect(saved(device)).toBe(0);
    a.scan(101, 6);
    act(() => a.bills().add());
    a.scan(107);
    const [first, second] = a.bills().drafts;
    expect(first.lines[0].rate).toBe(429.5);   // priced as it was made
    act(() => a.bills().open(first.id));
    expect(saved(device)).toBe(2);
    a.unmount();
    const b = await show(device);
    expect(b.bills().drafts.map((d) => d.id)).toEqual([first.id, second.id]);
    expect(b.bills().draft).toEqual(JSON.parse(JSON.stringify(first)));
    expect(b.bills().changes).toEqual([]);
  });

  it("two scans before the screen draws again are both kept", async () => {
    const h = await show(counter());
    act(() => {
      const at = { online: true, device: goldenDevice };
      h.bills().apply((d, v) => addItem(d, v, v.items[0], 1, at));
      h.bills().apply((d, v) => addItem(d, v, v.items[0], 1, at));
    });
    expect(h.bills().draft.lines[0].qty).toBe(2);
  });

  it("an old bill is brought up to today's prices when it is opened, and says what changed", async () => {
    const device = counter();
    const a = await show(device);
    a.scan(101); act(() => a.bills().add()); a.scan(107);
    const [shirt, socks] = a.bills().drafts;
    a.rerender({ c: dearer });
    await waitFor(() => expect(a.bills().changes).toEqual(["Socks: price ₹79.90 is now ₹89.90"]));
    act(() => a.bills().clearChanges());
    expect(a.bills().drafts.find((d) => d.id === shirt.id)!.lines[0].rate).toBe(455);
    act(() => a.bills().open(shirt.id));
    expect(a.bills().changes).toEqual(["School shirt · 30: price ₹455.00 is now ₹465.00"]);
    act(() => a.bills().open(socks.id));
    expect(a.bills().changes).toEqual([]);
  });

  it("checks the next bill's price when the active bill is closed", async () => {
    const h = await show(counter());
    h.scan(101);
    act(() => h.bills().add());
    h.scan(107);
    h.rerender({ c: dearer });
    act(() => h.bills().close(h.bills().openId));
    expect(h.bills().changes).toEqual(["School shirt · 30: price ₹455.00 is now ₹465.00"]);
    expect(h.bills().draft.lines[0].rate).toBe(465);
  });

  it("a bill that waits for an approval keeps its prices; only an explicit stop allows item changes", async () => {
    const h = await show(counter());
    h.scan(101);
    const waiting = { ...h.bills().draft, status: "approval" as const, approvalId: 31 };
    act(() => h.bills().settle(waiting.id, { state: "approval", draft: waiting, message: "" }));
    h.rerender({ c: dearer });
    act(() => h.bills().pay({ mode: "upi", upiRef: "U1" }));
    expect(h.bills().draft).toMatchObject({ status: "approval", approvalId: 31, pay: { mode: "upi" } });
    expect(h.bills().draft.lines[0].rate).toBe(455);
    h.scan(107);
    expect(h.bills().draft.lines).toHaveLength(1);
    expect(h.bills().draft.approvalId).toBe(31);
    act(() => h.bills().stopWaiting());
    h.scan(107);
    expect(h.bills().draft).toMatchObject({ status: "open", approvalId: null });
    expect(h.bills().draft.lines.map((l) => l.rate)).toEqual([465, 89.9]);
  });

  it("nothing changes on a bill that is being sent; a saved bill goes and the next one opens", async () => {
    const h = await show(counter());
    h.scan(101); act(() => h.bills().add()); h.scan(107);
    const id = h.bills().openId;
    let sent: PosDraft | null = null;
    act(() => { sent = h.bills().begin(); });
    expect(sent!.status).toBe("open");
    h.scan(105); act(() => { h.bills().edit((d) => ({ ...d, lines: [] })); h.bills().pay({ mode: "card" }); h.bills().close(id); });
    expect(h.bills().draft).toMatchObject({ id, status: "sending", pay: { mode: "cash" } });
    expect(h.bills().draft.lines).toHaveLength(1);
    act(() => h.bills().settle(id, { state: "saved", bill: {} as never }));
    expect(h.bills().drafts).toHaveLength(1);
    expect(h.bills().draft.lines[0].variant_id).toBe(101);
    act(() => h.bills().close(h.bills().openId));
    expect(h.bills().draft.lines).toEqual([]);
  });

  it("another tab's bill is shown apart, can be brought here, and one taken from here goes with a message", async () => {
    const device = counter();
    const h = await show(device);
    h.scan(101);
    const mine = h.bills().openId;
    const other = draftStore(device.id, "other-tab");
    other.save({ ...blankDraft(), id: "theirs", walkIn: { name: "Meena", phone: "" } });
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: `rv_pos_draft_${device.id}_theirs` })); });
    expect(h.bills().elsewhere.map((d) => d.id)).toEqual(["theirs"]);
    expect(h.bills().drafts.map((d) => d.id)).toEqual([mine]);
    act(() => h.bills().bring("theirs"));
    expect(h.bills().draft.id).toBe("theirs");
    expect(posDrafts(device.id).owns("theirs")).toBe(true);
    other.bring(mine);
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: `rv_pos_draft_${device.id}_${mine}` })); });
    expect(h.bills().drafts.map((d) => d.id)).toEqual(["theirs"]);
    expect(toast.warning).toHaveBeenCalledWith("This bill was opened or finished in another browser tab.");
  });

  it("says so when the device is full and goes on", async () => {
    const h = await show(counter());
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    h.scan(101);
    expect(h.bills()).toMatchObject({ unsaved: true, draft: { lines: [{ variant_id: 101 }] } });
    spy.mockRestore();
    h.scan(101);
    expect(h.bills().unsaved).toBe(false);
  });
});
