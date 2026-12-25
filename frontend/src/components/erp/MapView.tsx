import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { cn } from "@/lib/utils";

export interface Pin { id: string | number; latitude: number; longitude: number; /** One or two letters in the dot. */ mark: string; title: string; note?: string; color: string; onClick?: () => void }
export interface Spot { latitude: number; longitude: number; radius?: number; title?: string }

const START: [number, number] = [13.0846, 79.6705];

/** Built as nodes, never as text: a name is only ever a name. */
function dot(p: Pin): HTMLElement {
  const el = document.createElement("div"); el.textContent = p.mark; el.title = p.title;
  el.style.cssText = `width:34px;height:34px;border-radius:9999px;display:grid;place-items:center;background:${p.color};color:#fff;font:600 12px Inter,sans-serif;border:3px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.35)`;
  return el;
}
function card(p: Pin): HTMLElement { const el = document.createElement("div"); const b = document.createElement("strong"); b.textContent = p.title; el.append(b); if (p.note) { const n = document.createElement("div"); n.textContent = p.note; el.append(n); } return el; }

/** Streets from OpenStreetMap with our own dots, circles and a line on top. `fit` changes when the view should move to them. */
export function MapView({ pins, circles = [], line, fit, className, label }: { pins: Pin[]; circles?: Spot[]; line?: { latitude: number; longitude: number }[]; fit: string; className?: string; label: string }) {
  const box = useRef<HTMLDivElement>(null); const map = useRef<L.Map | null>(null); const layer = useRef<L.LayerGroup | null>(null); const [noStreets, setNoStreets] = useState(false);
  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current, { zoomControl: true, scrollWheelZoom: true }).setView(START, 14); map.current = m; m.attributionControl.setPrefix(false);
    const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" }).addTo(m);
    tiles.on("tileerror", () => setNoStreets(true)); tiles.on("tileload", () => setNoStreets(false));
    layer.current = L.layerGroup().addTo(m);
    const size = new ResizeObserver(() => m.invalidateSize()); size.observe(box.current);
    return () => { size.disconnect(); m.remove(); map.current = null; };
  }, []);
  useEffect(() => {
    const g = layer.current; if (!g) return; g.clearLayers();
    circles.forEach((c) => L.circle([c.latitude, c.longitude], { radius: c.radius ?? 100, color: "#31349c", weight: 1, fillOpacity: 0.08 }).bindTooltip(c.title ?? "").addTo(g));
    if (line && line.length > 1) L.polyline(line.map((p) => [p.latitude, p.longitude] as [number, number]), { color: "#31349c", weight: 4, opacity: 0.75 }).addTo(g);
    pins.forEach((p) => { const k = L.marker([p.latitude, p.longitude], { icon: L.divIcon({ html: dot(p), className: "", iconSize: [34, 34], iconAnchor: [17, 17] }), title: p.title, alt: p.title }).addTo(g); if (p.onClick) k.on("click", p.onClick); else k.bindPopup(card(p)); });
  }, [pins, circles, line]);
  useEffect(() => {
    const m = map.current; if (!m) return;
    const all = [...pins, ...(line ?? []), ...(pins.length || line?.length ? [] : circles)].map((p) => [p.latitude, p.longitude] as [number, number]);
    if (all.length) m.fitBounds(L.latLngBounds(all), { padding: [40, 40], maxZoom: 16 });
    // Only when asked: the map must not jump away while somebody looks at it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fit]);
  return (
    <div className={cn("relative isolate overflow-hidden rounded-xl border bg-muted", className)}>
      <div ref={box} role="application" aria-label={label} className="h-full w-full" />
      {noStreets && <p className="absolute left-14 top-3 z-[1000] rounded-lg bg-card/95 px-3 py-1.5 text-xs shadow">The streets could not be loaded. The places are still right.</p>}
    </div>
  );
}

export default MapView;
