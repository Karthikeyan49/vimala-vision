import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { flushCash } from "@/lib/pos/cashSync";
import { recoverSending } from "@/lib/pos/bill";
import { posDrafts } from "@/lib/pos/draft";
import { posStore, toSync, withCounterLock, type LocalBill, type PosDevice, type QueuedBill } from "@/lib/pos/store";

export interface SyncResult { local_id: string; status: "accepted" | "needs_review" | "duplicate" | "rejected"; bill_id?: number; bill_no?: string; message?: string; errors?: QueuedBill["errors"] }

/** The bills waiting on this counter, and their upload: at once when online, and again by itself until the server has answered for each. */
export function usePosSync(device: PosDevice | null, online: boolean, onRecovered?: (bills: LocalBill[]) => void) {
  const [queue, setQueue] = useState<QueuedBill[]>(() => (device ? posStore.queue(device.id) : []));
  const [syncing, setSyncing] = useState(false);
  const lock = useRef(false);
  const current = useRef(device?.id);
  current.current = device?.id;

  /** Upload queued bills in billing order. A refused bill stays in the queue with the reason. */
  const flush = useCallback(async (manual = false, localId?: string) => {
    if (!device || lock.current) return;
    lock.current = true;
    try {
      await withCounterLock(device.id, async () => {
        const q = posStore.queue(device.id);
        if (navigator.onLine && posStore.cashQueue(device.id).length) void flushCash(device.id);
        if (!q.length || !navigator.onLine) return;
        const pending = q.filter((x) => localId ? x.bill.local_id === localId : manual || x.status === "pending" || x.tries < 3).slice(0, 200);
        if (!pending.length) return;
        setSyncing(true);
        const r = await api.post<{ results: SyncResult[] }>("/pos/sync", { device_id: device.id, bills: pending.map((x) => toSync(x.bill)) });
        const byId = new Map(r.data.results.map((x) => [x.local_id, x]));
        await withCounterLock(device.id, () => {
          const next: QueuedBill[] = [];
          const now = posStore.queue(device.id);   // bills made while the upload was on its way stay
          for (const item of now) {
            const res = byId.get(item.bill.local_id);
            if (!res || !["accepted", "duplicate", "needs_review", "rejected"].includes(res.status)) { next.push(item); continue; }
            if (res.status === "rejected") next.push({ ...item, status: "rejected", message: res.message, errors: res.errors, tries: item.tries + 1 });
            if (!posStore.updateRecent(device.id, item.bill.local_id, { sync: res.status, server_id: res.bill_id, message: res.message })) toast.warning("Could not update the local receipt.");
            if (res.status === "needs_review") toast.warning(`${item.bill.bill_no} is on the server, to be checked in the office: ${res.message}`);
          }
          if (!posStore.setQueue(device.id, next)) { toast.error("Could not update the bills waiting. They will be checked again."); return; }
          if (current.current === device.id) setQueue(next);
          const done = now.length - next.length;
          if (done) toast.success(`${done} waiting bill${done === 1 ? "" : "s"} sent to the server`);
        });
      }, "upload");
    } catch (e) {
      if (manual) toast.error(errorMessage(e));
    } finally {
      lock.current = false;
      setSyncing(false);
    }
  }, [device]);

  // Bills the last page was sending when it closed: they join the queue before anything else is billed.
  const recovered = useRef(onRecovered);
  recovered.current = onRecovered;
  useEffect(() => {
    if (!device) return;
    let live = true;
    void posDrafts(device.id).open().then(async () => {
      if (!live) return;
      const { moved, stuck } = await withCounterLock(device.id, () => recoverSending(device));
      if (!live) return;
      stuck.forEach((b) => toast.error(`${b.bill_no} was being saved when the page closed, and there is no room to keep it with the bills waiting.`));
      if (!moved.length) return;
      moved.forEach((b) => toast.warning(`${b.bill_no} was being saved when the page closed. It is with the bills waiting.`));
      setQueue(posStore.queue(device.id));
      recovered.current?.(moved);
      void flush();
    });
    return () => { live = false; };
  }, [device?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setQueue(device ? posStore.queue(device.id) : []); if (device && online) void flush(); }, [device?.id, online]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keep the count current when another tab adds or uploads a bill.
  useEffect(() => {
    if (!device) return;
    const changed = (e: StorageEvent) => {
      if (!e.key || e.key === `rv_pos_queue_${device.id}`) setQueue(posStore.queue(device.id));
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [device]);
  // The "online" event is not enough: stall Wi-Fi can be connected with no internet behind it.
  // While bills wait, try again every 20 s.
  useEffect(() => {
    if (!device || !queue.length) return;
    const t = window.setInterval(() => { void flush(); }, 20_000);
    return () => window.clearInterval(t);
  }, [device, queue.length, flush]);
  useEffect(() => {
    const t = window.setInterval(() => { if (navigator.onLine) void flush(); }, 30_000);
    return () => window.clearInterval(t);
  }, [flush]);

  /** A bill was just put in the queue (the list is already saved on the device). */
  const queued = useCallback((q: QueuedBill[]) => { setQueue(q); void flush(); }, [flush]);
  /** Take a refused bill off the queue; it stays in the counter's recent bills. */
  const dismiss = useCallback((localId: string) => {
    if (!device) return;
    void withCounterLock(device.id, () => {
      const next = posStore.queue(device.id).filter((x) => x.bill.local_id !== localId);
      if (posStore.setQueue(device.id, next)) setQueue(next);
      else toast.error("Could not update the bills waiting.");
    });
  }, [device]);
  return { queue, syncing, flush, queued, dismiss };
}
