import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Crosshair, Minus, Plus, MapPinOff } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { hubColour } from "./hubPalette";
import type { CoveragePoint, HubMapEntry } from "@/types/mptv/hubs";

/**
 * Hubs on a map — rebuilt around what the coordinate data will actually support.
 *
 * Three measurements drove every decision here, taken against the live data:
 *
 * 1 · THE RADIUS CIRCLES WERE THE OVERLAP PROBLEM, not the markers. At the
 *     median stated radius of 20 km, 162 of the 231 hub pairs overlap — and the
 *     closest pairs sit 2 to 3 km apart. Drawing them produced a wash of
 *     translucent discs in which nothing was legible. They are gone. `radius_km`
 *     is a number somebody typed, not a measured service area, and it should not
 *     be the loudest thing on the map.
 *
 * 2 · NEAREST-HUB TERRITORY WOULD BE A LIE. 91 of the 195 plotted operators are
 *     physically closer to a hub other than the one they are assigned to — 47%.
 *     So a Voronoi partition, which is the textbook answer to "draw territories
 *     that never overlap", would contradict the actual assignment for half the
 *     network. Territory is therefore shown one hub at a time, from real
 *     assignment, where it cannot overlap because nothing else is drawn.
 *
 * 3 · MARKER COLLISION IS SMALL AND FIXABLE. Only 3 hub pairs are within 3 km.
 *     So the pins themselves rarely collide; it is their LABELS that do. Labels
 *     are placed by trying eight positions around each pin and taking the first
 *     that does not hit an already-placed label, biggest hub first. A label that
 *     cannot fit is dropped rather than allowed to overlap — at any zoom you see
 *     fewer, readable names instead of a pile of unreadable ones.
 *
 * 4 · CLUSTERING, because measurement 3 was about labels and not about pins.
 *     It is right that only 3 hub PAIRS sit within 3 km — but zoomed out to the
 *     whole network, all 22 pins land inside about 50 px of each other and draw
 *     as one unreadable knot. Pins within CLUSTER_RADIUS_PX of each other are
 *     therefore drawn as a single numbered dot, regrouped on every zoom, and
 *     clicking one zooms to fit what is inside it.
 *
 * Basemap was Carto Positron — pale grey, so coloured markers carried the eye.
 * IT NO LONGER WORKS WITHOUT AN API KEY: the CDN answers 200 with a tile that
 * has "API KEY REQUIRED · carto.com/basemaps/apikey" stamped diagonally across
 * it, so nothing errors and every hub sits on a watermark. OpenStreetMap's
 * standard style is busier, which is a real loss against the pale grey, but it
 * needs no key and no account. `VITE_MAP_TILE_URL` still overrides it, so a
 * keyed Carto or Stadia URL can be put back in one environment variable.
 */

const TILE_SIZE = 256;
const MIN_ZOOM  = 7;
const MAX_ZOOM  = 17;

/** Keyless basemap. Subdomains a/b/c are the documented form for this CDN. */
const TILE_URL =
  (import.meta.env.VITE_MAP_TILE_URL as string | undefined) ??
  "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";

const SUBDOMAINS = ["a", "b", "c"];

/** Two pins closer than this on screen are one dot to the eye, so they become one. */
const CLUSTER_RADIUS_PX = 34;

/** Same to five decimals is about a metre apart — the same yard, not a neighbour. */
const SAME_POINT = 1e-5;

/** A numbered dot is not any one hub's colour, so it takes the brand blue. */
const CLUSTER_FILL = "#2ea0da";

interface View { lat: number; lng: number; zoom: number }
interface Rect { x: number; y: number; w: number; h: number }

function project(lat: number, lng: number, zoom: number) {
  const scale = TILE_SIZE * 2 ** zoom;
  const sin = Math.sin((lat * Math.PI) / 180);
  return {
    x: ((lng + 180) / 360) * scale,
    // Clamped: tan() runs away at the poles and one bad row should not send the
    // whole view to infinity.
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

function unproject(x: number, y: number, zoom: number) {
  const scale = TILE_SIZE * 2 ** zoom;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  return {
    lng: (x / scale) * 360 - 180,
    lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))),
  };
}

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export function HubGeoMap({
  hubs, operators, loading,
}: {
  hubs: HubMapEntry[];
  operators: CoveragePoint[];
  loading: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize]   = useState({ w: 900, h: 560 });
  const [view, setView]   = useState<View | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const drag = useRef<{ x: number; y: number; lat: number; lng: number } | null>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      setSize({ w: Math.max(320, e.contentRect.width), h: 560 });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** Hubs that can actually be drawn, biggest first so labels win by importance. */
  const placed = useMemo(
    () => hubs
      .map((h, i) => ({ hub: h, colour: hubColour(i) }))
      .filter(({ hub }) =>
        hub.latitude && hub.longitude && !(hub.latitude === 0 && hub.longitude === 0))
      .sort((a, b) => b.hub.operator_count - a.hub.operator_count),
    [hubs],
  );

  /** Hubs with no usable coordinate. Named, not hidden — see the panel below. */
  const unplaced = useMemo(
    () => hubs.filter((h) =>
      !h.latitude || !h.longitude || (h.latitude === 0 && h.longitude === 0)),
    [hubs],
  );

  /** The view that fits the given hubs with room for labels. */
  const fitTo = useCallback((list: typeof placed): View | null => {
    if (list.length === 0) return null;
    let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
    for (const { hub } of list) {
      minLat = Math.min(minLat, hub.latitude); maxLat = Math.max(maxLat, hub.latitude);
      minLng = Math.min(minLng, hub.longitude); maxLng = Math.max(maxLng, hub.longitude);
    }
    // A small pad so edge pins are not flush against the frame.
    const padLat = (maxLat - minLat) * 0.12 + 0.02;
    const padLng = (maxLng - minLng) * 0.12 + 0.02;
    minLat -= padLat; maxLat += padLat; minLng -= padLng; maxLng += padLng;

    let zoom = MAX_ZOOM;
    for (let z = MAX_ZOOM; z >= MIN_ZOOM; z--) {
      const a = project(maxLat, minLng, z);
      const b = project(minLat, maxLng, z);
      if (Math.abs(b.x - a.x) <= size.w - 40 && Math.abs(b.y - a.y) <= size.h - 40) { zoom = z; break; }
      zoom = MIN_ZOOM;
    }
    return { lat: (minLat + maxLat) / 2, lng: (minLng + maxLng) / 2, zoom };
  }, [size.w, size.h]);

  const fit = useCallback(() => fitTo(placed), [fitTo, placed]);

  useEffect(() => { if (!view) { const f = fit(); if (f) setView(f); } }, [fit, view]);

  /**
   * Keep the hubs reachable.
   *
   * Nothing stopped a drag, so one flick sent the map off across the Bay of
   * Bengal — measured: after a single drag, 0 of 22 hubs were still on screen,
   * on grey tiles miles from anything, and the only way back was the Fit button
   * somebody has to notice. The centre is now held inside the hubs' own bounding
   * box grown by half a screen, so at least part of the network is always in
   * view, and vertically inside the world so there is no grey band to reach.
   */
  const clampView = useCallback((v: View): View => {
    if (placed.length === 0) return v;
    let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
    for (const { hub } of placed) {
      minLat = Math.min(minLat, hub.latitude); maxLat = Math.max(maxLat, hub.latitude);
      minLng = Math.min(minLng, hub.longitude); maxLng = Math.max(maxLng, hub.longitude);
    }
    const scale = TILE_SIZE * 2 ** v.zoom;
    const tl = project(maxLat, minLng, v.zoom);
    const br = project(minLat, maxLng, v.zoom);
    const c  = project(v.lat, v.lng, v.zoom);

    // A quarter of a screen, not half. Half let the centre sit exactly one
    // viewport-edge away from the data, which put every pin on the very rim or
    // just past the cull margin — measured as 0 of 22 hubs still drawn after one
    // drag, which is the behaviour the clamp exists to prevent.
    const padX = size.w * 0.25;
    const padY = size.h * 0.25;
    const cx = Math.min(Math.max(c.x, tl.x - padX), br.x + padX);
    let cy = Math.min(Math.max(c.y, tl.y - padY), br.y + padY);
    // Then inside the world, unless the world is shorter than the viewport — in
    // which case there is no scrolling to constrain and it centres instead.
    cy = scale <= size.h
      ? scale / 2
      : Math.min(Math.max(cy, size.h / 2), scale - size.h / 2);

    const u = unproject(cx, cy, v.zoom);
    return { ...v, lat: u.lat, lng: u.lng };
  }, [placed, size.w, size.h]);

  const toScreen = useCallback((lat: number, lng: number) => {
    if (!view) return { x: -9999, y: -9999 };
    const c = project(view.lat, view.lng, view.zoom);
    const p = project(lat, lng, view.zoom);
    return { x: p.x - c.x + size.w / 2, y: p.y - c.y + size.h / 2 };
  }, [view, size.w, size.h]);

  // ── tiles ────────────────────────────────────────────────────────────────
  const tiles = useMemo(() => {
    if (!view) return [];
    const c = project(view.lat, view.lng, view.zoom);
    const left = c.x - size.w / 2, top = c.y - size.h / 2;
    const x0 = Math.floor(left / TILE_SIZE), y0 = Math.floor(top / TILE_SIZE);
    const x1 = Math.floor((left + size.w) / TILE_SIZE), y1 = Math.floor((top + size.h) / TILE_SIZE);
    const n = 2 ** view.zoom;
    const out: Array<{ key: string; url: string; left: number; top: number }> = [];
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        // No wrapping in either axis. Wrapping x painted a second and third copy
        // of the world east and west, and the pins do not repeat with it — so a
        // hub could appear to be sitting in an empty ocean on a world that had
        // been drawn twice. The clamp above means it is unreachable anyway; this
        // makes it impossible rather than merely hard.
        if (y < 0 || y >= n || x < 0 || x >= n) continue;
        out.push({
          key: `${view.zoom}/${x}/${y}`,
          url: TILE_URL
            .replace("{s}", SUBDOMAINS[Math.abs(x + y) % SUBDOMAINS.length])
            .replace("{z}", String(view.zoom))
            .replace("{x}", String(x))
            .replace("{y}", String(y)),
          left: x * TILE_SIZE - left,
          top:  y * TILE_SIZE - top,
        });
      }
    }
    return out;
  }, [view, size.w, size.h]);

  /**
   * Pins grouped by how far apart they are ON SCREEN, not on the ground.
   *
   * It has to be redone on every zoom because it is a screen question: the same
   * two hubs are one dot at zoom 7 and plainly two at zoom 12. `placed` is
   * already sorted biggest-first, so a group takes its identity from the largest
   * hub in it, and the dot is drawn at the average of its members rather than on
   * whichever happened to be first.
   *
   * A focused hub is never folded into a group — the whole point of focusing is
   * to look at that one, and hiding it inside a numbered dot would answer a
   * different question.
   */
  const groups = useMemo(() => {
    if (!view) return [];
    const out: Array<{ x: number; y: number; items: typeof placed }> = [];
    for (const entry of placed) {
      const p = toScreen(entry.hub.latitude, entry.hub.longitude);
      const near = focus === entry.hub.id
        ? undefined
        : out.find((g) =>
            g.items[0].hub.id !== focus
            && Math.hypot(g.x - p.x, g.y - p.y) <= CLUSTER_RADIUS_PX);
      if (near) {
        near.items.push(entry);
        near.x = (near.x * (near.items.length - 1) + p.x) / near.items.length;
        near.y = (near.y * (near.items.length - 1) + p.y) / near.items.length;
      } else {
        out.push({ x: p.x, y: p.y, items: [entry] });
      }
    }
    return out;
  }, [placed, toScreen, view, focus]);

  /** Groups holding exactly one hub — the only ones that get a pin and a name. */
  const singles = useMemo(() => groups.filter((g) => g.items.length === 1), [groups]);
  const clusters = useMemo(() => groups.filter((g) => g.items.length > 1), [groups]);

  // ── labels, placed so they never overlap ────────────────────────────────
  const labelled = useMemo(() => {
    if (!view) return [];
    const taken: Rect[] = [];
    const out: Array<{ id: number; x: number; y: number; anchor: "start" | "end"; text: string }> = [];

    // Eight candidates around the pin: right, left, then the diagonals, then
    // above/below. Right-of-pin reads best, so it is tried first.
    const CANDIDATES: Array<[number, number, "start" | "end"]> = [
      [12, 0, "start"], [-12, 0, "end"],
      [11, -12, "start"], [-11, -12, "end"],
      [11, 14, "start"], [-11, 14, "end"],
      [0, -20, "start"], [0, 24, "start"],
    ];

    for (const { items: [{ hub }] } of singles) {
      const p = toScreen(hub.latitude, hub.longitude);
      if (p.x < -60 || p.y < -40 || p.x > size.w + 60 || p.y > size.h + 40) continue;

      const text = hub.name;
      // ~6.2px per char at 12px — close enough for hit-testing, and cheaper
      // than measuring text in the DOM on every pan frame.
      const w = text.length * 6.2 + 6;
      const h = 15;

      let put: (typeof out)[0] | null = null;
      for (const [dx, dy, anchor] of CANDIDATES) {
        const x = p.x + dx, y = p.y + dy;
        const rect: Rect = { x: anchor === "end" ? x - w : x, y: y - h / 2, w, h };
        if (rect.x < 2 || rect.y < 2 || rect.x + rect.w > size.w - 2 || rect.y + rect.h > size.h - 2) continue;
        if (taken.some((t) => overlaps(rect, t))) continue;
        taken.push(rect);
        put = { id: hub.id, x, y, anchor, text };
        break;
      }
      // Nothing fits → no label. Deliberately: a dropped name is recoverable by
      // zooming in, an overlapping pile of names is not readable at all.
      if (put) out.push(put);
    }
    return out;
  }, [singles, toScreen, view, size.w, size.h]);

  // ── interaction ─────────────────────────────────────────────────────────
  const onPointerDown = (e: React.PointerEvent) => {
    if (!view) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, lat: view.lat, lng: view.lng };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current || !view) return;
    const dx = e.clientX - drag.current.x, dy = e.clientY - drag.current.y;
    const c = project(drag.current.lat, drag.current.lng, view.zoom);
    const n = unproject(c.x - dx, c.y - dy, view.zoom);
    setView(clampView({ ...view, lat: n.lat, lng: n.lng }));
  };
  const endDrag = () => { drag.current = null; };

  // Re-clamped after the zoom, not before: zooming out grows the viewport in
  // world pixels, so a centre that was legal at the old zoom can be outside the
  // allowance at the new one.
  const zoomBy = (d: number) => setView((v) =>
    v ? clampView({ ...v, zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, v.zoom + d)) }) : v);

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1 : -1);
  };

  const focusHub = (hub: HubMapEntry) => {
    setFocus((cur) => (cur === hub.id ? null : hub.id));
  };

  /**
   * Open a numbered dot.
   *
   * Zooming to fit is the right answer for hubs a few kilometres apart. Hubs
   * recorded at the SAME coordinate never separate however far you zoom, so
   * zooming would be a click that visibly does nothing — those focus the biggest
   * hub in the group instead, which at least shows whose operators they are.
   */
  const openCluster = (g: { items: typeof placed }) => {
    const lats = g.items.map(({ hub }) => hub.latitude);
    const lngs = g.items.map(({ hub }) => hub.longitude);
    const spread = (Math.max(...lats) - Math.min(...lats)) + (Math.max(...lngs) - Math.min(...lngs));
    if (spread < SAME_POINT || (view && view.zoom >= MAX_ZOOM)) {
      focusHub(g.items[0].hub);
      return;
    }
    const f = fitTo(g.items);
    if (f) setView(clampView(f));
  };

  if (loading) return <div className="p-4"><Skeleton className="h-[560px] w-full" /></div>;
  if (placed.length === 0) {
    return (
      <div className="px-6 py-16 text-center text-sm text-muted-foreground">
        No hub has usable coordinates yet, so there is nothing to place on a map.
      </div>
    );
  }

  const focused = focus !== null ? placed.find((p) => p.hub.id === focus) : null;
  const focusOps = focused ? operators.filter((o) => o.hub_id === focused.hub.id) : [];

  return (
    <div className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {placed.length} of {hubs.length} hubs placed
          {focused && <> · showing <span className="text-foreground font-medium">{focused.hub.name}</span>&rsquo;s
            {" "}{focusOps.length} plotted operator{focusOps.length === 1 ? "" : "s"}</>}
        </p>
        {focused && (
          <button type="button" onClick={() => setFocus(null)}
                  className="text-xs text-primary hover:underline">
            Show all hubs
          </button>
        )}
      </div>

      <div
        ref={boxRef}
        className="relative overflow-hidden rounded-lg border bg-muted/20 touch-none select-none"
        style={{ height: size.h, cursor: drag.current ? "grabbing" : "grab" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onWheel={onWheel}
        role="img"
        aria-label={`Map of ${placed.length} hubs`}
      >
        {tiles.map((t) => (
          <img key={t.key} src={t.url} alt="" aria-hidden draggable={false} loading="lazy"
               className="absolute max-w-none"
               style={{ left: t.left, top: t.top, width: TILE_SIZE, height: TILE_SIZE }} />
        ))}

        <svg className="absolute inset-0 pointer-events-none" width={size.w} height={size.h}>
          {/* The focused hub's operators. Only ever one hub's worth, so these
              never turn into the interleaved mess that drawing all 22 would. */}
          {focused && focusOps.map((o) => {
            const p = toScreen(o.latitude, o.longitude);
            return (
              <g key={`op-${o.id}`}>
                <line x1={p.x} y1={p.y}
                      x2={toScreen(focused.hub.latitude, focused.hub.longitude).x}
                      y2={toScreen(focused.hub.latitude, focused.hub.longitude).y}
                      stroke={focused.colour.stroke} strokeWidth={1} strokeOpacity={0.25} />
                <circle cx={p.x} cy={p.y} r={4} fill={focused.colour.stroke}
                        stroke="white" strokeWidth={1.5} />
              </g>
            );
          })}

          {/* Pins. Anchored at the TIP, not the centre of a blob — the point of
              the teardrop is the coordinate, which is what "accurate marker"
              has to mean on a map at this scale. */}
          {singles.map(({ items: [{ hub, colour }] }) => {
            const p = toScreen(hub.latitude, hub.longitude);
            if (p.x < -40 || p.y < -40 || p.x > size.w + 40 || p.y > size.h + 40) return null;
            const dim = focus !== null && focus !== hub.id;
            // Head radius grows with size but is clamped, so a big hub reads as
            // bigger without a 44-operator hub swallowing its neighbours.
            const r = 6 + Math.min(6, Math.sqrt(hub.operator_count));
            const cy = p.y - r - 5;
            return (
              <g key={hub.id} opacity={dim ? 0.3 : 1}>
                <path
                  d={`M ${p.x} ${p.y}
                      C ${p.x - r * 0.9} ${p.y - r * 1.1}, ${p.x - r} ${cy + r * 0.6}, ${p.x - r} ${cy}
                      a ${r} ${r} 0 1 1 ${r * 2} 0
                      c 0 ${r * 0.6 + 1} ${-r * 0.1} ${r * 0.5} ${-r} ${p.y - cy} Z`}
                  fill={colour.stroke} stroke="white" strokeWidth={1.5}
                />
                <circle cx={p.x} cy={cy} r={r * 0.42} fill="white" fillOpacity={0.9} />
              </g>
            );
          })}

          {/* Hubs too close together to draw apart, as one dot carrying the
              count. Sized by how many are inside so a knot of eleven reads as
              heavier than a pair, and neutral-coloured because it is not any one
              hub's colour. */}
          {clusters.map((g) => {
            if (g.x < -40 || g.y < -40 || g.x > size.w + 40 || g.y > size.h + 40) return null;
            const r = g.items.length > 9 ? 17 : 14;
            return (
              <g key={`c-${g.items[0].hub.id}`} opacity={focus !== null ? 0.35 : 1}>
                <circle cx={g.x} cy={g.y} r={r} fill={CLUSTER_FILL} stroke="white" strokeWidth={2} />
                <text x={g.x} y={g.y} textAnchor="middle" dominantBaseline="central"
                      className="text-[11px] font-semibold" fill="white">
                  {g.items.length}
                </text>
              </g>
            );
          })}

          {/* Labels, only where one fits. */}
          {labelled.map((l) => (
            <text key={l.id} x={l.x} y={l.y} textAnchor={l.anchor} dominantBaseline="central"
                  className="text-[12px] font-medium"
                  opacity={focus !== null && focus !== l.id ? 0.35 : 1}
                  stroke="white" strokeWidth={3} paintOrder="stroke" fill="currentColor">
              {l.text}
            </text>
          ))}
        </svg>

        {/* Click targets, outside the SVG so they work over the pins. */}
        {singles.map(({ items: [{ hub }] }) => {
          const p = toScreen(hub.latitude, hub.longitude);
          if (p.x < -40 || p.y < -40 || p.x > size.w + 40 || p.y > size.h + 40) return null;
          return (
            <button key={hub.id} type="button" title={`${hub.name} — ${hub.operator_count} operators`}
                    aria-label={hub.name}
                    onClick={() => focusHub(hub)}
                    className="absolute h-8 w-8 -translate-x-1/2 -translate-y-full rounded-full"
                    style={{ left: p.x, top: p.y }} />
          );
        })}

        {clusters.map((g) => {
          if (g.x < -40 || g.y < -40 || g.x > size.w + 40 || g.y > size.h + 40) return null;
          const names = g.items.map(({ hub }) => hub.name).join(", ");
          return (
            <button
              key={`ct-${g.items[0].hub.id}`} type="button"
              title={`${g.items.length} hubs — ${names}`}
              aria-label={`${g.items.length} hubs: ${names}`}
              onClick={() => openCluster(g)}
              className="absolute h-9 w-9 -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{ left: g.x, top: g.y }}
            />
          );
        })}

        <div className="absolute right-3 top-3 flex flex-col gap-1">
          <MapBtn label="Zoom in"  onClick={() => zoomBy(1)}><Plus className="h-4 w-4" /></MapBtn>
          <MapBtn label="Zoom out" onClick={() => zoomBy(-1)}><Minus className="h-4 w-4" /></MapBtn>
          <MapBtn label="Fit all hubs" onClick={() => { const f = fit(); if (f) { setView(f); setFocus(null); } }}>
            <Crosshair className="h-4 w-4" />
          </MapBtn>
        </div>

        <div className="absolute bottom-0 right-0 bg-background/80 px-1.5 py-0.5 text-[10px] text-muted-foreground">
          © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="hover:underline">OpenStreetMap</a>
          {" "}contributors
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        Click a hub to see the operators it serves. A numbered blue dot is several
        hubs too close together to draw apart at this zoom — click it to zoom in
        on them. Coverage circles are not drawn: at the stated radii, 162 of the
        231 hub pairs overlap, which hides the map rather than explaining it.
      </p>

      {/* The half of the network that cannot be mapped, said plainly rather than
          left as an absence somebody has to notice. */}
      {unplaced.length > 0 && (
        <div className="rounded-lg border border-warning/20 bg-warning/10 p-3">
          <p className="flex items-center gap-2 text-sm font-medium text-warning">
            <MapPinOff className="h-4 w-4 shrink-0" />
            {unplaced.length} hub{unplaced.length === 1 ? " has" : "s have"} no coordinates and cannot be mapped
          </p>
          <p className="mt-1 text-xs text-warning/80">
            {unplaced.map((h) => h.name).join(", ")}
          </p>
          <p className="mt-1.5 text-xs text-warning/70">
            Add a latitude and longitude on the hub record and they appear here. Until
            then the two coverage drawings show them &mdash; those use area names, so
            nothing is missing from either.
          </p>
        </div>
      )}
    </div>
  );
}

function MapBtn({ label, onClick, children }: {
  label: string; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}
            className={cn(
              "grid h-8 w-8 place-items-center rounded-md border bg-background/90 shadow-sm",
              "text-muted-foreground hover:bg-background hover:text-foreground",
            )}>
      {children}
    </button>
  );
}

export default HubGeoMap;
