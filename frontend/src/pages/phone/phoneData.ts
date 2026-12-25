import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api/admin";
import { errorMessage, isApiError } from "@/lib/api/errors";
import { currentUser, outbox, type Parcel } from "@/lib/outbox";
import type { Held } from "@/components/erp/ItemLines";
import type { JobDetail } from "@/pages/jobs/jobTypes";
import type { TicketRow } from "@/types/vv";

export type PunchKey = "in" | "lunch_out" | "lunch_in" | "out";
export interface DayPunches { in: string | null; lunch_out: string | null; lunch_in: string | null; out: string | null; late: number; lunch_over: number; early: number; hours: number | null }
export interface Today { punches: DayPunches; next: PunchKey[]; working: boolean; tickets: TicketRow[]; jobs: JobDetail[]; temporary: number[]; done_today: number; cash: number; returns: number }
export interface MyItems { held: Held[]; returns: { id: number; return_no: string; item_name: string; make: string; mac: string; qty: number; uom: string; reason: string; customer_name: string | null; created_at: string }[]; asked: { id: number; indent_no: string; items: string; created_at: string }[] }

const CACHE = "vv.phone:";
/** What was last seen stays readable without internet. It is this person's own list, and signing out removes it. */
const keep = (path: string, data: unknown) => { try { localStorage.setItem(`${CACHE}${currentUser()}:${path}`, JSON.stringify(data)); } catch { /* full: only not kept */ } };
const kept = <T,>(path: string): T | null => { try { return JSON.parse(localStorage.getItem(`${CACHE}${currentUser()}:${path}`) ?? "null") as T | null; } catch { return null; } };
export const forgetPhone = () => { try { Object.keys(localStorage).filter((k) => k.startsWith(CACHE)).forEach((k) => localStorage.removeItem(k)); } catch { /* nothing kept */ } };

/** Loads from the server; without a connection, shows what this phone saw last (`old`). */
export function usePhoneData<T>(path: string | null, every = 0) {
  const [data, setData] = useState<T | null>(() => (path ? kept<T>(path) : null));
  const [old, setOld] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const mine = ++seq.current;
    try { const r = await api.get<T>(path); if (mine !== seq.current) return; setData(r.data); keep(path, r.data); setOld(false); setError(null); }
    catch (e) { if (mine !== seq.current) return; if (isApiError(e)) { setError(errorMessage(e)); if (e.status === 404 || e.status === 403) setData(null); } else { setOld(true); if (!kept<T>(path)) setError(errorMessage(e)); } }
    finally { if (mine === seq.current) setLoading(false); }
  }, [path]);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    const again = () => { if (document.visibilityState === "visible") void reload(); };
    document.addEventListener("visibilitychange", again); window.addEventListener("online", again);
    const t = every ? window.setInterval(again, every) : 0;
    return () => { document.removeEventListener("visibilitychange", again); window.removeEventListener("online", again); window.clearInterval(t); };
  }, [reload, every]);
  return { data, setData, old, error, loading: loading && !data, reload };
}

/** Jobs written on this phone that the server does not have yet. */
export function useWaiting() {
  const [parcels, setParcels] = useState<Parcel[]>([]);
  useEffect(() => {
    let live = true; const who = currentUser();
    const read = () => void outbox.list(who).then((p) => { if (live) setParcels(p); }).catch(() => undefined);
    read(); const off = outbox.subscribe(read); return () => { live = false; off(); };
  }, []);
  return parcels;
}

/** Sends what is waiting: on opening the app, when the internet returns, and once a minute while something waits. */
export function useOutboxSender(onSent: (messages: { ticketId: number; message: string }[]) => void) {
  const told = useRef(onSent); told.current = onSent;
  useEffect(() => {
    const go = () => { if (navigator.onLine) void outbox.send(currentUser()).then((s) => { if (s.length) told.current(s); }).catch(() => undefined); };
    go(); window.addEventListener("online", go); const t = window.setInterval(go, 60_000);
    return () => { window.removeEventListener("online", go); window.clearInterval(t); };
  }, []);
}
