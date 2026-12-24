import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { billMoney, buildBill, catalogAfterSale, checkBill, lostReply, recoverSending } from "./bill";
import { blankDraft, draftStore, fromHeld, toHeld, type DraftPay, type PosDraft } from "./draft";
import fixture from "./golden/fixture.json";
import amounts from "./golden/amounts.json";
import golden from "./golden/to-sync.json";
import { addItem, addSet, bumpRow, cartSchool, cartView, changeSet, priceCart, refreshDraft } from "./priceCart";
import { posStore, computeLineDiscounts, toSync, type PosCatalog, type PosDevice } from "./store";

const device = fixture.device as PosDevice;
const catalog = { device, channel: "retail", schools: [], policy: {}, business: {}, generated_at: "2026-12-24T10:00:00Z", ...fixture } as unknown as PosCatalog;
const view = cartView(catalog, null);
const at = { online: true, device };
const item = (id: number) => view.items.find((i) => i.id === id)!;
const set = view.bundles[0];

type Step = (d: PosDraft) => PosDraft;
const add = (id: number, n = 1, note: string | null = null, lot: string | null = null): Step => (d) => addItem(d, view, item(id), n, at, { note, roll: lot ? catalog.rolls!.find((r) => r.lot_no === lot)! : null }).draft;
const addSets = (n = 1): Step => (d) => addSet(d, view, set, n, at).draft;
const swap = (from: number, to: number): Step => (d) => changeSet(d, view, d.sets[0].ref, d.sets[0].qty, { [from]: to }).draft;
const off = (row: number, discount: number, why: string, pct: number | null = null): Step => (d) => ({ ...d, lines: d.lines.map((l, i) => (i === row ? computeLineDiscounts({ ...l, discount, discount_pct: pct, discount_reason: why, loyalty_discount: 0 }, item(l.variant_id), !!d.loyaltyCard) : l)) });
const bill = (discount: number, discReason: string): Step => (d) => ({ ...d, discount, discReason });
const pay = (p: Partial<DraftPay>): Step => (d) => ({ ...d, pay: { ...d.pay, ...p } });
const price = (row: number, rate: number, why: string): Step => (d) => ({ ...d, lines: d.lines.map((l, i) => (i === row ? { ...l, rate, original_rate: l.rate, price_reason: why } : l)) });

/** The golden carts of pages/sales/pos/golden.test.tsx, made without a screen. */
const CARTS: Record<keyof typeof golden, Step[]> = {
  "single item": [add(101)],
  "quantity break over two sizes": [add(101, 4), add(102, 3), pay({ tendered: "3100" })],
  "set": [addSets(2)],
  "set with another size": [addSets(), swap(101, 102)],
  "offer": [add(107, 4)],
  "garment above the GST limit": [add(104)],
  "garment brought under the GST limit by a line discount": [add(104), off(0, 100, "Small mark")],
  "garment brought under the GST limit by a bill discount": [add(104), add(101), bill(200, "Two children")],
  "price without GST": [add(105, 3)],
  "line discount in percent": [add(101, 3), off(0, 1023.75, "Sibling", 75)],
  "bill discount with a locked item": [add(101), add(105, 2), add(108), bill(55.55, "Round figure")],
  "cloth in metres from a roll": [add(106, 2.75, "Pant", "LOT61")],
  "cloth by quantity prefix": [add(106, 1.3)],
  "split payment": [add(103), pay({ mode: "split", cashPart: "217.35", upiRef: "UPI-778899" })],
  "mixed payment with card": [add(103, 2), pay({ mode: "mixed", mixed: { cash: "500", upi: "334.7", card: "400", account: "" }, cardRef: "4242", upiRef: "UPI-1" })],
  "card": [add(103), pay({ mode: "card", cardRef: "APPR77" })],
  "walk-in name, mobile and salesperson": [add(107), (d) => ({ ...d, salesId: 5, walkIn: { name: "Meena", phone: "9842012345" } })],
  "loyalty card with a line discount": [add(101, 2), (d) => ({ ...d, loyaltyCard: "LC-0099" }), off(0, 20, "Regular customer")],
  "changed price": [add(103), price(0, 600, "Old stock")],
  "a full counter bill": [add(101, 5), add(102, 2), addSets(), add(107, 3), add(108), add(106, 0.85), add(105), off(0, 64.43, "Sibling", 3), bill(111.11, "School order"), pay({ tendered: "5000" })],
  "offline": [add(101, 2), add(105)],
};
const make = (steps: Step[]) => steps.reduce((d, step) => priceCart(step(d), view, "2026-12-24"), blankDraft());

describe("the bill from plain functions", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 24, 11, 22, 33) });
    let n = 0;
    vi.spyOn(posStore, "newLocalId").mockImplementation(() => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
    localStorage.clear();
    posStore.setDevice(device);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  for (const [name, steps] of Object.entries(CARTS)) {
    it(`gives the golden JSON: ${name}`, () => {
      const d = make(steps);
      const b = buildBill(d, { local_id: posStore.newLocalId(), bill_no: posStore.nextBillNo(device)! }, { catalog, cashier: "QA Cashier", shiftId: null, offline: name === "offline" });
      expect(billMoney(d)).toMatchObject(amounts[name as keyof typeof amounts]);
      expect(JSON.stringify(toSync(b))).toBe(JSON.stringify(golden[name as keyof typeof golden]));
      expect(checkBill(d, billMoney(d), view, { device, network: true, needsShift: false, canGiveBack: true })).toEqual({ problem: null, warnings: [] });
    });
  }

  it("a held bill comes back the same", () => {
    const d = { ...make(CARTS["a full counter bill"]), attempt: { local_id: "a", bill_no: "GD1-1" } };
    const back = fromHeld(JSON.parse(JSON.stringify(toHeld(d))));
    expect({ ...back, id: d.id, created_at: d.created_at }).toEqual(JSON.parse(JSON.stringify(d)));
    expect(fromHeld(toHeld({ ...d, status: "approval", approvalId: 31 }))).toMatchObject({ status: "approval", approvalId: 31 });
  });

  it("keeps the paise on a seven percent discount", () => {
    const d = make([add(101, 3), off(0, 95.55, "Sibling", 7)]);
    expect(d.lines[0].discount).toBe(95.55);
    expect(billMoney(d).net).toBe(1269.45);
  });

  it("warns above stock without blocking the item, even on a counter that must connect to save", () => {
    const few = cartView({ ...catalog, items: catalog.items.map((i) => ({ ...i, available: 1 })) }, null);
    const warned = addItem(blankDraft(), few, few.items[0], 2, at);
    expect(warned).toMatchObject({ warnings: ["School shirt · 30: only 1 pcs here — the server will check stock"], row: 0 });
    expect(warned.draft.lines[0].qty).toBe(2);
    expect(checkBill(warned.draft, billMoney(warned.draft), few, { device, network: true, needsShift: false, canGiveBack: true }).problem).toBeNull();
    const blocked = { ...device, offline_policy: "block" as const };
    const offline = addItem(blankDraft(), few, few.items[0], 2, { online: false, device: blocked });
    expect(offline.warnings[0]).toContain("connect to complete the sale");
    expect(offline.draft.lines[0].qty).toBe(2);
    expect(checkBill(offline.draft, billMoney(offline.draft), few, { device: blocked, network: false, needsShift: false, canGiveBack: true }).problem?.message).toContain("needs the network");
  });

  it("cloth goes up and down by half a metre, a single piece never above one", () => {
    const d = add(106, 1.3)(blankDraft());
    expect(bumpRow(d, view, { kind: "line", index: 0 }, 1).draft.lines[0].qty).toBe(1.8);
    const piece = addItem(blankDraft(), view, item(101), 5, at, { pieceCode: "2G1", pieceRate: 440 });
    expect(piece.draft.lines[0]).toMatchObject({ qty: 1, rate: 440, sticker_rate: 440 });
    expect(bumpRow(piece.draft, view, { kind: "line", index: 0 }, 1).error).toContain("single piece");
    expect(addItem(piece.draft, view, item(101), 1, at, { pieceCode: "2g1" }).error).toBe("Piece 2g1 is already on this bill");
  });

  it("lowers the stock and forgets the sold pieces", () => {
    const next = catalogAfterSale({ ...catalog, piece_barcodes: [{ code: "2G1", variant_id: 101 }, { code: "2G2", variant_id: 101 }] }, [{ ...make([add(101)]).lines[0], piece_code: "2g1" }]);
    expect(next.items.find((i) => i.id === 101)!.available).toBe(499);
    expect(next.piece_barcodes).toEqual([{ code: "2G2", variant_id: 101 }]);
  });

  describe("an old draft", () => {
    const later: PosCatalog = {
      ...catalog, generated_at: "2027-01-02T09:00:00Z", promotions: [],
      bundles: catalog.bundles!.map((b) => ({ ...b, price: 1050 })),
      items: catalog.items.filter((i) => i.id !== 108).map((i) => (i.id === 101 ? { ...i, rate: 470, price_breaks: [{ min_qty: 0.001, rate: 470, price_rule_id: 1, tax_included: true, discount_cap: 10 }] } : i.id === 105 ? { ...i, tax_rate: 18 } : i)),
    };
    it("is priced again when it is opened, and says what changed", () => {
      const d = make([add(101), addSets(), add(107, 3), add(105), add(108)]);
      const { draft, changes } = refreshDraft({ ...d, listAt: catalog.generated_at }, later, "2027-01-02");
      expect(changes).toEqual([
        "Boys set 30: price ₹999.00 is now ₹1,050.00", "Belt: GST 12% is now 18%", "House badge is no longer sold here",
        "School shirt · 30: price ₹455.00 is now ₹470.00", "Socks: the offer 3 socks for 200 has ended",
      ]);
      expect(draft.lines[0].rate).toBe(470);
      expect(draft.lines.filter((l) => l.bundle_ref).reduce((s, l) => s + l.qty * l.rate - l.discount, 0)).toBeCloseTo(1050, 6);
      expect(checkBill(draft, billMoney(draft), cartView(later, null), { device, network: true, needsShift: false, canGiveBack: true }).problem?.message).toBe("House badge has no price for this school and quantity.");
      expect(refreshDraft(draft, later, "2027-01-02")).toEqual({ draft, changes: [] });
    });
    it("keeps every price while an approval waits or the bill is being sent", () => {
      for (const status of ["approval", "sending"] as const) {
        const d: PosDraft = { ...make([add(101)]), status };
        expect(refreshDraft(d, later).draft).toBe(d);
        expect(priceCart(d, cartView(later, cartSchool(d, later)))).toBe(d);
      }
    });
  });

  describe("a bill that was being sent when the page closed", () => {
    const sending = (offline = false, dev = device) => {
      const d = make([add(101, 2)]);
      const attempt = { local_id: "11111111-0000-4000-8000-000000000000", bill_no: "GD1-000101" };
      return { ...d, attempt, status: "sending" as const, frozen: buildBill(d, attempt, { catalog: { ...catalog, device: dev }, cashier: "c", shiftId: 4, offline }) };
    };
    it("goes to the queue as it was sent, once", async () => {
      const d = sending();
      const dead = draftStore(1, "dead"); dead.save(d); dead.save({ ...make([add(107)]), id: "still-open" });
      const store = draftStore(1, "now");
      await store.open();
      expect(recoverSending(device, store).moved).toHaveLength(1);
      expect(posStore.queue(1)).toEqual([{ bill: d.frozen, status: "pending", tries: 0 }]);
      expect(JSON.stringify(toSync(posStore.queue(1)[0].bill))).toBe(JSON.stringify(toSync(d.frozen!)));
      expect(store.mine().map((x) => x.id)).toEqual(["still-open"]);
      expect(recoverSending(device, store).moved).toEqual([]);
      expect(posStore.queue(1)).toHaveLength(1);
    });
    it("is not queued again when the answer or the queue had already been written", () => {
      const store = draftStore(1, "now");
      const d = sending(); store.save(d);
      posStore.pushRecent(1, { bill: d.frozen!, sync: "accepted", server_id: 5 });
      expect(recoverSending(device, store)).toEqual({ moved: [], stuck: [] });
      expect(posStore.queue(1)).toEqual([]);
      expect(store.mine()).toEqual([]);
    });
    it("stays a draft when the queue cannot be written, and is not touched while this page is still sending it", () => {
      const store = draftStore(1, "now");
      const d = sending(); store.save(d);
      store.inFlight.add(d.id);
      expect(recoverSending(device, store)).toEqual({ moved: [], stuck: [] });
      store.inFlight.clear();
      const real = Storage.prototype.setItem;
      const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) { if (k.includes("queue")) throw new Error("full"); real.call(this, k, v); });
      expect(recoverSending(device, store).stuck.map((b) => b.bill_no)).toEqual(["GD1-000101"]);
      full.mockRestore();
      expect(store.mine()).toHaveLength(1);
      expect(recoverSending(device, store).moved).toHaveLength(1);
    });
    it("stays an online bill where only the server may say yes", () => {
      const block: PosDevice = { ...device, offline_policy: "block" };
      expect(lostReply(sending().frozen!, block)).toMatchObject({ unconfirmed: true, bill: { offline: false } });
      expect(lostReply({ ...sending().frozen!, voucher_amount: 50 }, device)).toMatchObject({ unconfirmed: true, bill: { offline: false } });
      expect(lostReply(sending().frozen!, device)).toMatchObject({ unconfirmed: false, bill: { offline: true } });
    });
  });
});
