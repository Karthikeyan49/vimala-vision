import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api/admin";
import { errorMessage, isApiError } from "@/lib/api/errors";
import { buildBill, catalogAfterSale, lostReply, queueBill } from "@/lib/pos/bill";
import { posDrafts, type PosDraft } from "@/lib/pos/draft";
import { lineTotal, posStore, toSync, withCounterLock, type LocalBill, type PosCatalog, type PosDevice, type QueuedBill } from "@/lib/pos/store";
import type { SyncResult } from "./usePosSync";

/**
 * What became of the bill:
 *   saved        the server has it (`review` says why it is flagged)
 *   queued       kept on this counter, goes up by itself; the customer can go with the goods
 *   unconfirmed  sent, but the answer was lost and only the server may say yes: no receipt yet
 *   approval     a discount waits for a supervisor; send the same draft again after it
 *   refused      the server said no; `draft` may be changed and sent again
 *   not_saved    this counter could not write it down. `draft` says the rest: "open" was not sent; "sending" was sent without
 *                an answer, may not be changed, and must be sent again as it is
 */
export type CheckoutResult =
  | { state: "saved"; bill: LocalBill; review?: string }
  | { state: "queued" | "unconfirmed"; bill: LocalBill }
  | { state: "approval" | "refused" | "not_saved"; draft: PosDraft; message: string };

const NOT_SAVED = "Could not save this bill on the counter.";

/** Sends a checked bill (lib/pos/bill.ts `checkBill`) once. The screen asks first, then prints and clears by the result. */
export function useCheckout({ device, catalog, cashier, shiftId, reachable = true, onCatalog, onQueued }: {
  /** False when the server is known to be out of reach: the bill then goes straight to the queue, with no wait at the counter. */
  reachable?: boolean;
  device: PosDevice; catalog: PosCatalog; cashier: string; shiftId: number | null; onCatalog: (c: PosCatalog) => void; onQueued: (q: QueuedBill[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);

  const send = async (draft: PosDraft): Promise<CheckoutResult> => {
    const store = posDrafts(device.id);
    if (draft.status === "sending" && !store.owns(draft.id)) return { state: "not_saved", draft, message: "This bill is no longer open here." };
    const online = navigator.onLine && reachable;
    let kept = draft, bill = draft.frozen;
    /** The bill may be changed again: only after a clear "no", which means the server has not taken it. */
    const again = (patch: Partial<PosDraft> = {}): PosDraft => {
      const d: PosDraft = { ...kept, status: "open", approvalId: null, frozen: null, ...patch };
      if (store.save(d) === "full") toast.error("Could not save changes on this counter. Keep this page open.");
      return d;
    };
    if (draft.status !== "sending" || !bill) {   // else: sent before without an answer, so the very same bill goes again
      const attempt = draft.attempt ?? { local_id: posStore.newLocalId(), bill_no: await withCounterLock(device.id, () => posStore.nextBillNo(device)) };
      if (!attempt.bill_no) return { state: "not_saved", draft, message: NOT_SAVED };
      kept = { ...draft, attempt: { local_id: attempt.local_id, bill_no: attempt.bill_no } };
      bill = buildBill(kept, kept.attempt!, { catalog, cashier, shiftId, offline: !online });
      // Written down whole before it is sent: if the page dies now, this very bill goes to the queue (`recoverSending`).
      const frozen: PosDraft = { ...kept, status: "sending", approvalId: null, frozen: bill };
      let written = store.save(frozen);
      if (written === "full") { posStore.trimRecent(device.id, 5); written = store.save(frozen); }
      if (written === "taken") return { state: "not_saved", draft, message: "This bill is open in another browser tab. Finish it there." };
      if (written === "full") return { state: "not_saved", draft: again(draft.status === "approval" ? { status: "approval", approvalId: draft.approvalId } : {}), message: NOT_SAVED };
    }
    const original = bill;
    let state: "saved" | "queued" | "unconfirmed" = "queued";
    let review: string | undefined;
    if (online) {
      try {
        const res = (await api.post<{ results: SyncResult[] }>("/pos/sync", { device_id: device.id, bills: [toSync(bill)] })).data.results[0];
        if (res.local_id !== bill.local_id || !["accepted", "needs_review", "duplicate", "rejected"].includes(res.status)) throw new Error("Missing bill result");
        if (res.status === "rejected") {
          const approvalId = Number(res.errors?.approval_id ?? 0);
          if (approvalId > 0) return { state: "approval", draft: again({ status: "approval", approvalId }), message: res.message ?? `Discount approval #${approvalId} requested — complete again after approval` };
          return { state: "refused", draft: again(), message: res.message ?? "The server refused this bill" };
        }
        if (!posStore.pushRecent(device.id, { bill, sync: res.status, server_id: res.bill_id, message: res.message })) toast.warning("Bill saved. Could not keep a local receipt.");
        state = "saved";
        if (res.status === "needs_review") review = res.message;
      } catch (e) {
        // A 408 may come after the bill was taken, like a 5xx or a dropped line; every other 4xx is a clear refusal.
        if (isApiError(e) && !e.isNetworkError && e.status >= 400 && e.status < 500 && e.status !== 408) return { state: "refused", draft: again(), message: errorMessage(e) };
        const lost = lostReply(bill, device);
        bill = lost.bill;
        state = lost.unconfirmed ? "unconfirmed" : "queued";
      }
    }
    if (state !== "saved") {
      const pending = bill;
      if (!await withCounterLock(device.id, () => queueBill(device.id, pending))) {
        // Never sent: it may be changed. Sent without an answer: it stays as it was sent, and only the same bill can go again.
        return { state: "not_saved", draft: online || draft.status === "sending" ? { ...kept, status: "sending", frozen: original } : again(), message: NOT_SAVED };
      }
      onQueued(posStore.queue(device.id));
    }
    // On the server or in the queue: only now is the draft let go.
    if (!store.drop(draft.id)) toast.warning("This saved bill could not be removed from open bills.");
    if (state !== "unconfirmed") {
      // Keep the device's own picture of stock current for the next offline bill.
      const next = catalogAfterSale(catalog, bill.lines);
      if (!posStore.setCatalog(device.id, next)) toast.warning("Could not update the saved stock.");
      onCatalog(next);
    }
    return state === "saved" ? { state, bill, review } : { state, bill };
  };

  return {
    busy,
    /** One bill at a time: a second press while the first is asked about or sent does nothing (null). */
    checkout: async (ask: () => Promise<PosDraft | null>): Promise<CheckoutResult | null> => {
      if (lock.current) return null;
      lock.current = true;
      try {
        const draft = await ask();
        if (!draft) return null;
        setBusy(true);
        const { inFlight } = posDrafts(device.id);
        inFlight.add(draft.id);
        try { return await send(draft); } finally { inFlight.delete(draft.id); }
      } finally { lock.current = false; setBusy(false); }
    },
  };
}

/** Another size of the same garment keeps the offer or set it was bought in, so the credit of an exchange follows what is in the cart. */
export function useExchangeCredit(draft: PosDraft, locationId: number, onCredit: (credit: number) => void) {
  const { exchange, lines } = draft;
  const key = exchange ? JSON.stringify([exchange.bill_id, exchange.lines.map((l) => [l.source_line_id, l.qty]), lines.map((l) => [l.variant_id, l.qty, lineTotal(l), l.bundle_ref ?? null])]) : "";
  const tell = useRef(onCredit);
  tell.current = onCredit;
  useEffect(() => {
    if (!key || !exchange) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void api.post<{ value: number }>(`/pos/bills/${exchange.bill_id}/return-preview`, {
        location_id: locationId,
        lines: exchange.lines.map(({ source_line_id, qty, piece_codes }) => ({ source_line_id, qty, piece_codes })),
        new_lines: lines.filter((l) => l.qty > 0).map((l) => ({ variant_id: l.variant_id, qty: l.qty, total: lineTotal(l), bundle_ref: l.bundle_ref ?? null })),
      }).then((r) => { if (live) tell.current(r.data.value); })
        .catch((e) => { if (live) toast.error(errorMessage(e)); });
    }, 250);
    return () => { live = false; window.clearTimeout(timer); };
    // key holds everything the credit depends on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, locationId]);
}
