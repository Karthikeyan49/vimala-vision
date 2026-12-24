import { api } from "@/lib/api/admin";
import { posStore, type QueuedCash } from "@/lib/pos/store";

/** Cash in / out / drop as the counter names them (POS-a). */
export const MOVE_LABEL: Record<"paid_in" | "paid_out" | "drop", string> = { paid_in: "Cash in", paid_out: "Cash out", drop: "Drop to safe / bank" };

/** Upload cash entries made offline, in order. A refused one stays with the reason. Returns how many were taken. */
export async function flushCash(deviceId: number): Promise<number> {
  const q = posStore.cashQueue(deviceId);
  if (!q.length || !navigator.onLine) return 0;
  try {
    const r = await api.post<{ results: { local_id: string; status: string; message?: string }[] }>("/pos/cash-movements/sync", { device_id: deviceId, movements: q.map((x) => x.entry) });
    const byId = new Map(r.data.results.map((x) => [x.local_id, x]));
    const next: QueuedCash[] = [];
    for (const item of q) {
      const res = byId.get(item.entry.local_id);
      if (!res) next.push(item);
      else if (res.status === "rejected") next.push({ ...item, status: "rejected", message: res.message, tries: item.tries + 1 });
    }
    posStore.setCashQueue(deviceId, next);
    return q.length - next.length;
  } catch {
    return 0;
  }
}
