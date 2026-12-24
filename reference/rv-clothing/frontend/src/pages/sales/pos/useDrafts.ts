import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { blankDraft, isBlank, posDrafts, thaw, type DraftPay, type PosDraft } from "@/lib/pos/draft";
import { cartSchool, cartView, priceCart, refreshDraft, type CartEdit, type CartView } from "@/lib/pos/priceCart";
import type { PosCatalog, PosDevice } from "@/lib/pos/store";
import type { CheckoutResult } from "./useCheckout";

const ELSEWHERE = "This bill was opened or finished in another browser tab.";
const OPEN_KEY = (deviceId: number) => `rv_pos_open_${deviceId}`;
interface State { drafts: PosDraft[]; openId: string; ready: boolean; unsaved: boolean; changes: string[]; elsewhere: PosDraft[] }

/**
 * The open bills of the counter screen: several at once, each saved on this device at every change, so they survive a refresh.
 * There is always one to work on. All changes go through `edit` / `pay` / `apply`, which protect bills being
 * sent or waiting for approval, settle the prices and save.
 */
export function useDrafts(device: PosDevice, catalog: PosCatalog, salesId: number | null = null) {
  const store = posDrafts(device.id);
  const [state, setState] = useState<State>(() => { const d = blankDraft(salesId); return { drafts: [d], openId: d.id, ready: false, unsaved: false, changes: [], elsewhere: [] }; });
  // Two scans can arrive before React draws again, so the newest state is read from here.
  const now = useRef(state);
  const unsaved = useRef(new Set<string>());
  const commit = useCallback((patch: Partial<State>) => {
    now.current = { ...now.current, ...patch };
    if (patch.drafts) {
      for (const id of unsaved.current) if (!patch.drafts.some((d) => d.id === id)) unsaved.current.delete(id);
      now.current.unsaved = unsaved.current.size > 0;
    }
    if (patch.openId) { try { sessionStorage.setItem(OPEN_KEY(device.id), patch.openId); } catch { /* the newest bill opens then */ } }
    setState(now.current);
  }, [device.id]);

  const list = useRef(catalog);
  list.current = catalog;
  const seen = useRef<CartView | null>(null);
  const viewOf = useCallback((d: PosDraft): CartView => {
    const school = cartSchool(d, list.current);
    if (seen.current?.catalog !== list.current || seen.current.school !== school) seen.current = cartView(list.current, school);
    return seen.current;
  }, []);

  const get = (id: string) => now.current.drafts.find((d) => d.id === id) ?? null;
  /** Never leave the screen without a bill. */
  const without = useCallback((id: string) => {
    const at = now.current.drafts.findIndex((d) => d.id === id);
    const rest = now.current.drafts.filter((d) => d.id !== id);
    const drafts = rest.length ? rest : [blankDraft(now.current.drafts[at]?.salesId ?? null)];
    commit({ drafts, openId: now.current.openId === id ? drafts[Math.min(Math.max(0, at), drafts.length - 1)].id : now.current.openId, elsewhere: store.elsewhere() });
  }, [commit, store]);
  const write = useCallback((d: PosDraft) => {
    const saved = store.save(d);
    if (saved === "taken") {
      toast.warning(ELSEWHERE);
      without(d.id);
      return;
    }
    if (saved === "full") unsaved.current.add(d.id);
    else unsaved.current.delete(d.id);
    commit({ drafts: now.current.drafts.map((x) => (x.id === d.id ? d : x)), unsaved: unsaved.current.size > 0 });
  }, [commit, store, without]);

  /** Open a bill; one that was left for a while is brought up to today's prices, and `changes` says what moved. */
  const open = useCallback((id: string) => {
    const d = get(id);
    if (!d) return;
    const fresh = refreshDraft(d, list.current);
    commit({ openId: id, changes: fresh.changes });
    if (fresh.draft !== d) write(fresh.draft);
  }, [commit, write]);

  useEffect(() => {
    let live = true;
    const last = sessionStorage.getItem(OPEN_KEY(device.id));
    void store.open().then(() => {
      if (!live) return;
      if (store.adoptionFailed) toast.error("Could not open some saved bills. Free space on this counter and reload.");
      // A bill still marked "sending" belongs to the offline queue (usePosSync), not to the screen.
      const saved = store.mine().filter((d) => d.status !== "sending" && !now.current.drafts.some((x) => x.id === d.id));
      const typed = now.current.drafts.filter((d) => !isBlank(d));
      const drafts = [...saved, ...typed];
      commit({ ready: true, elsewhere: store.elsewhere(), ...(drafts.length ? { drafts, openId: (typed[0] ?? saved.find((d) => d.id === last) ?? saved[saved.length - 1]).id } : {}) });
      if (drafts.length) open(now.current.openId);
    });
    return () => { live = false; };
  }, [store, commit, open, device.id]);
  // A new item list: the bill on the screen follows it at once, the others when they are opened.
  useEffect(() => {
    const active = get(now.current.openId);
    if (now.current.ready && active && !isBlank(active) && active.status === "open" && active.listAt !== list.current.generated_at) open(active.id);
  }, [catalog.generated_at, state.openId, open]);
  // Another tab took or finished one of these bills, or opened one of its own.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key && !e.key.startsWith("rv_pos_draft_")) return;
      for (const d of now.current.drafts) if (!isBlank(d) && !store.inFlight.has(d.id) && !store.owns(d.id) && !unsaved.current.has(d.id)) { toast.warning(ELSEWHERE); without(d.id); }
      commit({ elsewhere: store.elsewhere() });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [commit, store, without]);

  const draft = state.drafts.find((d) => d.id === state.openId) ?? state.drafts[0];
  const current = useCallback(() => now.current.drafts.find((d) => d.id === now.current.openId) ?? now.current.drafts[0], []);
  const sent = useCallback((d: PosDraft) => {
    if (d.status !== "sending") return false;
    toast.info(d.frozen ? "This bill was sent already. Save it again before you change anything." : "This bill is being saved.", { id: "pos-sending" });
    return true;
  }, []);
  /** For the existing counter controls, which already price the draft after each edit. */
  const replace = useCallback((next: PosDraft) => {
    const d = current();
    if (d.id === next.id && !sent(d) && d.status === "open") write({ ...next, listAt: list.current.generated_at });
  }, [current, sent, write]);

  /** A new bill; an empty one is used again. `from` starts it with something (a held bill, an exchange). */
  const add = useCallback((from?: PosDraft): void => {
    const empty = now.current.drafts.find(isBlank);
    if (!from && empty) { commit({ openId: empty.id, changes: [] }); return; }
    const d = from ?? blankDraft(current().salesId);
    commit({ drafts: [...now.current.drafts.filter((x) => !from || !isBlank(x)), d], openId: d.id, changes: [] });
    if (from) { write(d); open(d.id); }
  }, [commit, current, open, write]);

  return {
    ...state, draft, current, replace, add, view: viewOf(draft),
    /** Stop using a pending approval before changing any part of the bill it covers. */
    stopWaiting: () => {
      const d = current();
      if (d.status !== "approval") return;
      write(thaw(d));
      open(d.id);
    },
    /** Change the items, the customer or a discount. */
    edit: (fn: (d: PosDraft) => PosDraft): boolean => {
      const d = current();
      if (sent(d) || d.status === "approval") return false;
      const next = fn(d);
      write(priceCart({ ...next, listAt: next.listAt ?? list.current.generated_at }, viewOf(next)));
      return true;
    },
    /** Change what leaves the approved items alone: the payment, the salesperson, the advance, the GSTIN. */
    pay: (patch: Partial<DraftPay>, rest: Partial<Pick<PosDraft, "salesId" | "useAdvance" | "exchange" | "offersOk" | "customerGstin">> = {}): void => {
      const d = current();
      if (!sent(d)) write({ ...d, ...rest, pay: { ...d.pay, ...patch } });
    },
    /** Carry out a change from lib/pos/priceCart.ts (`addItem`, `addSet`, `changeSet`, `bumpRow`, `removeRow`) and give its answer back. */
    apply: (change: (d: PosDraft, view: CartView) => CartEdit): CartEdit => {
      const d = current();
      if (sent(d)) return { draft: d, warnings: [], error: "This bill is being saved." };
      if (d.status === "approval") return { draft: d, warnings: [], error: "Stop waiting for approval before changing this bill." };
      const r = change(d, viewOf(d));
      if (!r.error) write(priceCart({ ...r.draft, listAt: r.draft.listAt ?? list.current.generated_at }, viewOf(r.draft)));
      return r;
    },
    open,
    /** Take a bill off the screen: cleared, or put aside as a held bill. */
    close: (id: string): void => {
      const d = get(id);
      if (!d || sent(d)) return;
      if (store.drop(id)) without(id);
      else toast.error("Could not remove this bill from the counter.");
    },
    /** Bring a bill here that another browser tab has open. */
    bring: (id: string): void => {
      const d = store.bring(id);
      if (!d) return;
      commit({ drafts: [...now.current.drafts.filter((x) => !isBlank(x)), d], elsewhere: store.elsewhere() });
      open(id);
    },
    /** The bill as it goes to `checkout` — call it last in `ask`, after the questions. Until `settle` nothing on it can change. */
    begin: (): PosDraft => {
      const d = current();
      if (d.status !== "sending") commit({ drafts: now.current.drafts.map((x) => (x.id === d.id ? { ...d, status: "sending" } : x)) });
      return d;
    },
    /** Put the result of `checkout` on the screen: a finished bill goes, a refused one can be changed again. */
    settle: (id: string, result: CheckoutResult): void => {
      if ("draft" in result) {
        if (result.draft.status === "sending") commit({ drafts: now.current.drafts.map((x) => (x.id === id ? result.draft : x)) });
        else write(result.draft);
      }
      else without(id);
    },
    clearChanges: (): void => commit({ changes: [] }),
  };
}
