/**
 * One open bill at the counter: everything typed so far, in one object, so it can be priced, sent and kept by plain functions.
 *
 *   open      being made; may be changed
 *   approval  a discount waits for a supervisor. The approval belongs to exactly these items, customer and discount, so they
 *             stay as they are (no new prices either); the payment may still change. `thaw` gives up the wait.
 *   sending   the finished bill (`frozen`, with its id and receipt number) may already be on the server. Nothing may change:
 *             the same id with other items would be answered "duplicate" and the change would be lost.
 */
import { newIdempotencyKey } from "@/lib/api/client";
import { nowLocal, posStore, type BillLine, type HeldCart, type LocalBill, type PosExchange, type PosStudent } from "./store";

export type DraftSet = { ref: string; bundle_id: number; qty: number; name: string; price: number; swaps?: Record<number, number> };
export type DraftPay = NonNullable<HeldCart["tender"]>;
export interface PosDraft {
  id: string; created_at: string;
  lines: BillLine[]; sets: DraftSet[];
  school: number | null; student: PosStudent | null; walkIn: { name: string; phone: string }; loyaltyCard: string; offersOk: boolean;
  salesId: number | null; discount: number; discReason: string; exchange: PosExchange | null; useAdvance: boolean;
  pay: DraftPay;
  customerGstin?: string;
  status: "open" | "approval" | "sending";
  /** The id and receipt number this bill was given at its first try; kept for the next one. */
  attempt: Pick<LocalBill, "local_id" | "bill_no"> | null;
  approvalId: number | null;
  frozen: LocalBill | null;
  /** The item list (its `generated_at`) this bill was last priced with; another one means "check the prices again". */
  listAt: string | null;
}

export const blankPay = (): DraftPay => ({ mode: "cash", cashPart: "", tendered: "", upiRef: "", cardRef: "", mixed: { cash: "", upi: "", card: "", account: "" }, account: null, vouchers: [] });
// Several bills can start within one clock tick. Preserve their creation order across a reload.
let lastCreated = 0;
function createdAt() {
  lastCreated = Math.max(Date.now(), lastCreated + 1);
  return new Date(lastCreated).toISOString();
}
export const blankDraft = (salesId: number | null = null): PosDraft => ({
  id: newIdempotencyKey(), created_at: createdAt(), lines: [], sets: [], school: null, student: null, walkIn: { name: "", phone: "" }, loyaltyCard: "", offersOk: false,
  salesId, discount: 0, discReason: "", exchange: null, useAdvance: false, pay: blankPay(), status: "open", attempt: null, approvalId: null, frozen: null, listAt: null,
});
/** Nothing worth keeping: no items, no customer, no exchange. */
export const isBlank = (d: PosDraft): boolean =>
  d.status !== "sending" && !d.lines.length && !d.student && !d.exchange && !d.walkIn.name && !d.walkIn.phone && !d.loyaltyCard && !d.customerGstin;
/** Stop waiting for the approval, so the bill can be changed again. It keeps its id and number: the server has refused it, so neither is used. */
export const thaw = (d: PosDraft): PosDraft => (d.status === "approval" ? { ...d, status: "open", approvalId: null } : d);

/** The bill put aside (Hold), as the counter has always stored it. */
export const toHeld = (d: PosDraft): HeldCart => ({
  id: posStore.newLocalId(), at: nowLocal(), school_id: d.school, customer_name: d.walkIn.name, customer_phone: d.walkIn.phone, loyalty_card_no: d.loyaltyCard || null, lines: d.lines, student: d.student, salesperson_id: d.salesId,
  customer_gstin: d.customerGstin, discount: d.discount, discount_reason: d.discReason, exchange: d.exchange, use_advance: d.useAdvance,
  pending_attempt: d.attempt ? { ...d.attempt, approval_id: d.approvalId } : null, tender: d.pay, bundles: d.sets,
});
export function fromHeld(h: HeldCart): PosDraft {
  const waiting = h.pending_attempt?.approval_id ?? null;
  return {
    ...blankDraft(h.salesperson_id ?? null), lines: h.lines, sets: (h.bundles ?? []).map((b) => ({ ref: b.ref, bundle_id: b.bundle_id, qty: b.qty, name: b.name, price: b.price, swaps: b.swaps })),
    school: h.school_id, student: h.student ?? null, walkIn: { name: h.customer_name, phone: h.customer_phone ?? "" }, loyaltyCard: h.loyalty_card_no ?? h.student?.loyalty_card_no ?? "",
    ...(h.customer_gstin ? { customerGstin: h.customer_gstin } : {}),
    discount: h.discount ?? 0, discReason: h.discount_reason ?? "", exchange: h.exchange ?? null, useAdvance: h.use_advance ?? false, pay: h.tender ?? blankPay(),
    attempt: h.pending_attempt ? { local_id: h.pending_attempt.local_id, bill_no: h.pending_attempt.bill_no } : null, approvalId: waiting, status: waiting ? "approval" : "open",
  };
}

// ── Open bills kept on this device ──────────────────────────────────────────────────────────────

const PREFIX = (deviceId: number) => `rv_pos_draft_${deviceId}_`;
const TAB_LOCK = (tab: string) => `rv_pos_tab_${tab}`;
interface Stored { draft: PosDraft; tab: string }
/** ok = saved; full = this device could not write it; taken = the bill now belongs to another browser tab, or was finished there. */
export type SaveResult = "ok" | "full" | "taken";

/**
 * The open bills of one counter. Each bill has a key of its own and belongs to one browser tab, so two tabs never write over
 * each other: a tab only writes a bill that still carries its mark. A tab holds a browser lock while it lives; the bills of a
 * tab that was closed, reloaded or killed are taken over by the next one (`open`).
 */
export function draftStore(deviceId: number, tab: string = newIdempotencyKey()) {
  const key = (id: string) => PREFIX(deviceId) + id;
  /** Bills this tab has written: one that has vanished since was finished elsewhere and must not come back. */
  const known = new Set<string>();
  const get = (id: string): Stored | null => {
    try {
      const s = JSON.parse(localStorage.getItem(key(id)) ?? "null") as Stored | null;
      return s?.draft?.id === id && Array.isArray(s.draft.lines) ? s : null;
    } catch { return null; }
  };
  const put = (draft: PosDraft): boolean => {
    try { localStorage.setItem(key(draft.id), JSON.stringify({ draft, tab } satisfies Stored)); known.add(draft.id); return true; } catch { return false; }
  };
  const all = (): Stored[] => {
    const out: Stored[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        const s = k?.startsWith(PREFIX(deviceId)) ? get(k.slice(PREFIX(deviceId).length)) : null;
        if (s) out.push(s);
      }
    } catch { /* no storage: no saved bills */ }
    return out.sort((a, b) => a.draft.created_at.localeCompare(b.draft.created_at) || a.draft.id.localeCompare(b.draft.id));
  };
  const drop = (id: string): boolean => {
    if (get(id)?.tab !== tab) return true;
    try { localStorage.removeItem(key(id)); known.delete(id); return true; } catch { return false; }
  };

  let adoptionFailed = false;
  let opened: Promise<void> | null = null;
  /** Mark this tab as alive and take over the bills of tabs that are gone. Wait for it before reading `mine`. */
  const open = (): Promise<void> => (opened ??= (async () => {
    const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
    const adopt = (alive: (t: string) => boolean) => all().filter((s) => s.tab !== tab && !alive(s.tab)).forEach((s) => { if (!put(s.draft)) adoptionFailed = true; });
    // An old browser cannot say which tabs live. Taking the bills over is still safe: the other tab can no longer write them.
    if (!locks) { adopt(() => false); return; }
    try {
      await new Promise<void>((held, failed) => { locks.request(TAB_LOCK(tab), () => { held(); return new Promise(() => {}); }).catch(failed); });
      await locks.request(`rv_pos_adopt_${deviceId}`, async () => {
        const live = new Set((await locks.query()).held?.map((l) => l.name));
        adopt((t) => live.has(TAB_LOCK(t)));
      });
    } catch { adopt(() => false); }
  })());

  return {
    tab, open, drop,
    get adoptionFailed() { return adoptionFailed; },
    /** Bills this page is sending right now: still waiting for their answer, so not to be taken for lost ones. */
    inFlight: new Set<string>(),
    /** Oldest first, as the tabs of the screen stand. */
    mine: (): PosDraft[] => all().filter((s) => s.tab === tab).map((s) => { known.add(s.draft.id); return s.draft; }),
    /** Open in another browser tab: to be shown, not changed. */
    elsewhere: (): PosDraft[] => all().filter((s) => s.tab !== tab).map((s) => s.draft),
    save: (draft: PosDraft): SaveResult => {
      const now = get(draft.id);
      if (now ? now.tab !== tab : known.has(draft.id)) return "taken";
      if (isBlank(draft)) return drop(draft.id) ? "ok" : "full";
      return put(draft) ? "ok" : "full";
    },
    /** Bring a bill here from another tab, when the cashier asks for it. Never one that is being sent. */
    bring: (id: string): PosDraft | null => {
      const s = get(id);
      return s && s.draft.status !== "sending" && put(s.draft) ? s.draft : null;
    },
    owns: (id: string): boolean => get(id)?.tab === tab,
  };
}
export type DraftStore = ReturnType<typeof draftStore>;

const stores = new Map<number, DraftStore>();
/** This page's own store for a counter. */
export function posDrafts(deviceId: number): DraftStore {
  let s = stores.get(deviceId);
  if (!s) { s = draftStore(deviceId); stores.set(deviceId, s); }
  return s;
}
