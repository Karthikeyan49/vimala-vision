import { useEffect, useRef, useState } from "react";
import { MapPinOff } from "lucide-react";
import { api } from "@/lib/api/admin";
import { isRefusal } from "@/lib/api/errors";
import { currentUser } from "@/lib/outbox";

export interface Point { at: number; latitude: number; longitude: number; accuracy: number }
const MOST = 500; const EVERY = 60; const FAR = 50;
const key = () => `vv.route:${currentUser()}`;
const load = (): Point[] => { try { return JSON.parse(localStorage.getItem(key()) ?? "[]") as Point[]; } catch { return []; } };
const save = (p: Point[]) => { try { if (p.length) localStorage.setItem(key(), JSON.stringify(p)); else localStorage.removeItem(key()); } catch { /* full: only the newest are lost */ } };
const metres = (a: Point, b: Point) => { const r = Math.PI / 180; const x = (b.longitude - a.longitude) * r * Math.cos(((a.latitude + b.latitude) / 2) * r); const y = (b.latitude - a.latitude) * r; return Math.sqrt(x * x + y * y) * 6_371_000; };

/** One point a minute, or sooner after 50 metres. Standing still needs no more. */
export function worthKeeping(last: Point | null, next: Point): boolean { return !last || next.at - last.at >= EVERY || (next.at - last.at >= 10 && metres(last, next) >= Math.max(FAR, next.accuracy)); }

/**
 * Sends where this phone is, only between the morning and the evening punch, and only while the app is open: a browser
 * cannot do more. The Android app (step 2 of the plan) goes on when the phone is locked. The server throws away what is outside.
 */
export function LocationTracker({ working }: { working: boolean }) {
  const [off, setOff] = useState(""); const last = useRef<Point | null>(null);
  useEffect(() => {
    if (!working) { setOff(""); last.current = null; return; }
    if (!navigator.geolocation) { setOff("This phone cannot say where it is."); return; }
    let live = true; let sending = false; let denied = false;
    const send = async (force = false) => {
      const points = load().slice(0, MOST); if (sending || !navigator.onLine || (!points.length && !force)) return; sending = true;
      try { const r = await api.post<{ tracking: boolean }>("/admin/tech/location", { points, location_on: !denied, sent_at: Math.floor(Date.now() / 1000) }); const until = points.length ? points[points.length - 1].at : 0; save(load().filter((p) => p.at > until)); if (!r.data.tracking) stop(); }
      catch (e) { if (isRefusal(e)) save([]); }
      finally { sending = false; }
    };
    const watch = navigator.geolocation.watchPosition((pos) => {
      if (!live) return; if (denied) { denied = false; setOff(""); }
      const p: Point = { at: Math.floor(Date.now() / 1000), latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy) };
      if (!worthKeeping(last.current, p)) return; const first = !last.current; last.current = p; save([...load(), p].slice(-MOST)); if (first) void send();
    }, (e) => { if (!live || e.code !== e.PERMISSION_DENIED) return; denied = true; setOff("Location is off. Switch it on for this app: the office sees that it is off."); void send(true); }, { enableHighAccuracy: true, maximumAge: 15_000, timeout: 60_000 });
    const timer = window.setInterval(() => void send(denied), EVERY * 1000); const online = () => void send(); window.addEventListener("online", online);
    function stop() { live = false; navigator.geolocation.clearWatch(watch); window.clearInterval(timer); window.removeEventListener("online", online); }
    return stop;
  }, [working]);
  return off ? <p role="alert" className="sticky top-0 z-30 -mx-4 flex items-center gap-2 bg-destructive px-4 py-2.5 text-sm font-medium text-destructive-foreground"><MapPinOff className="h-4 w-4 shrink-0" /> {off}</p> : null;
}
