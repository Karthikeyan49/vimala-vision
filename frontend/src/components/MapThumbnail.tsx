import { useMemo } from "react";
import { MapPin, MapPinOff } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * A small map of one place, for the top of a record page.
 *
 * ## Why a picture and not a coordinate pair
 *
 * "12.92490, 79.33080" is a fact nobody can read. On a hub — a record whose
 * whole point is *where it is* — the header was spending its most valuable
 * space on two numbers that had to be copied into another tab before they told
 * anyone anything. A tile of the actual place answers the question on sight,
 * and clicking it still hands over to real maps for the directions.
 *
 * ## The coverage ring
 *
 * Given `radiusKm`, the ring is drawn to scale and the zoom is CHOSEN to fit
 * it, rather than the other way round. A fixed zoom would show a 3 km hub and a
 * 40 km hub at the same size, which makes the ring decoration; sizing the map
 * to the ring makes it a measurement — the circle really is the ground the hub
 * covers, and the towns inside it really are the ones it reaches.
 *
 * ## How it draws
 *
 * The same keyless OpenStreetMap basemap the coverage map already uses, so this
 * adds no key, no SDK and no new host to the CSP. Tiles are plain `<img>`s laid
 * out on the Web Mercator grid — enough for a static panel, and none of the
 * pan, zoom, cluster and label machinery `HubGeoMap` needs for the whole
 * network at once.
 *
 * A record with no coordinates gets an honest empty state rather than a map of
 * the Atlantic, which is where 0,0 lands.
 */
const TILE_SIZE = 256;

/** Matches the coverage map, including its env override. */
const TILE_URL =
  (import.meta.env.VITE_MAP_TILE_URL as string | undefined) ??
  "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";

const SUBDOMAINS = ["a", "b", "c"];

/** Metres per pixel at zoom 0 on the equator — the constant Web Mercator turns on. */
const EQUATOR_MPP = 156543.03392;

/** Close enough to read street names, when there is no radius to fit instead. */
const DEFAULT_ZOOM = 13;

/**
 * How big the coverage ring should come out, in pixels, when we pick the zoom.
 *
 * Sized to sit inside a header panel with its surroundings still visible: much
 * larger and the ring is all you see, much smaller and the hub is a dot on a
 * map of the state.
 */
const TARGET_RADIUS_PX = 74;

/** Tiles either side of centre. Wide and short, because the panel is. */
const SPREAD_X = 2;
const SPREAD_Y = 1;

function metresPerPixel(lat: number, zoom: number) {
  return (EQUATOR_MPP * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

function project(lat: number, lng: number, zoom: number) {
  const scale = TILE_SIZE * 2 ** zoom;
  const sin = Math.sin((lat * Math.PI) / 180);
  return {
    x: ((lng + 180) / 360) * scale,
    // Clamped the same way the coverage map clamps it: tan() runs away at the
    // poles, and one bad row should not send the view to infinity.
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

export interface MapThumbnailProps {
  latitude: number | string | null | undefined;
  longitude: number | string | null | undefined;
  /** Shown on the floating chip, e.g. the hub name. */
  label: string;
  /** Second line on the chip, e.g. "20 km radius". */
  caption?: string;
  /** Draws the coverage ring to scale, and decides the zoom. */
  radiusKm?: number | null;
  /** Overrides the fitted zoom. Higher is closer in. */
  zoom?: number;
  className?: string;
}

export function MapThumbnail({
  latitude,
  longitude,
  label,
  caption,
  radiusKm,
  zoom,
  className,
}: MapThumbnailProps) {
  const lat = Number(latitude);
  const lng = Number(longitude);
  // 0,0 is the Atlantic, and it is what an unfilled coordinate column holds.
  const plottable =
    Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);

  const radius = Number(radiusKm);
  const hasRadius = Number.isFinite(radius) && radius > 0;

  // Fitted to the ring when there is one, so the picture is at the scale of the
  // thing it is about. Rounded to a whole zoom, because tiles only exist there.
  const level = useMemo(() => {
    if (zoom !== undefined) return zoom;
    if (!plottable || !hasRadius) return DEFAULT_ZOOM;
    const ideal = Math.log2(
      (EQUATOR_MPP * Math.cos((lat * Math.PI) / 180) * TARGET_RADIUS_PX) / (radius * 1000),
    );
    return Math.min(16, Math.max(3, Math.round(ideal)));
  }, [zoom, plottable, hasRadius, lat, radius]);

  // Measured back off the zoom we actually got, not the one we asked for, so
  // the ring stays true after the rounding above.
  const ringPx = plottable && hasRadius ? (radius * 1000) / metresPerPixel(lat, level) : 0;

  const tiles = useMemo(() => {
    if (!plottable) return [];
    const { x, y } = project(lat, lng, level);
    const centreTileX = Math.floor(x / TILE_SIZE);
    const centreTileY = Math.floor(y / TILE_SIZE);
    // Offset of the point inside its own tile, so the marker lands on the place
    // rather than on the middle of whichever tile happens to contain it.
    const offsetX = x - centreTileX * TILE_SIZE;
    const offsetY = y - centreTileY * TILE_SIZE;

    const out: Array<{ key: string; src: string; left: number; top: number }> = [];
    for (let dx = -SPREAD_X; dx <= SPREAD_X; dx++) {
      for (let dy = -SPREAD_Y; dy <= SPREAD_Y; dy++) {
        const tx = centreTileX + dx;
        const ty = centreTileY + dy;
        const max = 2 ** level;
        if (ty < 0 || ty >= max) continue;
        const wrappedX = ((tx % max) + max) % max;
        out.push({
          key: `${wrappedX}-${ty}`,
          src: TILE_URL
            .replace("{s}", SUBDOMAINS[Math.abs(wrappedX + ty) % SUBDOMAINS.length])
            .replace("{z}", String(level))
            .replace("{x}", String(wrappedX))
            .replace("{y}", String(ty)),
          // Placed relative to a container whose centre is the point itself.
          left: dx * TILE_SIZE - offsetX,
          top: dy * TILE_SIZE - offsetY,
        });
      }
    }
    return out;
  }, [lat, lng, level, plottable]);

  if (!plottable) {
    return (
      <div
        className={cn(
          "flex min-h-[9rem] flex-col items-center justify-center gap-2 rounded-xl border bg-muted/30 p-4 text-center",
          className,
        )}
      >
        <MapPinOff className="h-5 w-5 text-muted-foreground" aria-hidden />
        <p className="text-xs text-muted-foreground">No coordinates recorded</p>
      </div>
    );
  }

  return (
    <a
      href={`https://www.google.com/maps/search/?api=1&query=${lat},${lng}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${label} on the map`}
      className={cn(
        "group relative block min-h-[9rem] overflow-hidden rounded-xl border bg-muted",
        className,
      )}
    >
      {/* Centred on the point: the tile grid is positioned from the middle out,
          so 50%/50% is the coordinate itself, not the middle of a tile. */}
      <div className="absolute left-1/2 top-1/2 h-0 w-0">
        {tiles.map((tile) => (
          <img
            key={tile.key}
            src={tile.src}
            alt=""
            aria-hidden
            loading="lazy"
            draggable={false}
            width={TILE_SIZE}
            height={TILE_SIZE}
            className="absolute max-w-none select-none"
            style={{ left: tile.left, top: tile.top }}
          />
        ))}
      </div>

      {ringPx > 0 && (
        <span
          aria-hidden
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary/40 bg-primary/10"
          style={{ width: ringPx * 2, height: ringPx * 2 }}
        />
      )}

      {/* The exact coordinate, so the chip beside it reads as a label rather
          than as the marker itself. */}
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary ring-2 ring-card"
      />

      <span className="pointer-events-none absolute left-1/2 top-1/2 ml-3 flex max-w-[60%] -translate-y-1/2 items-center gap-2 rounded-lg border bg-card/95 px-2.5 py-1.5 shadow-sm backdrop-blur-sm">
        <MapPin className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        <span className="min-w-0">
          <span className="block truncate text-xs font-medium text-card-foreground">{label}</span>
          {caption && <span className="block truncate text-[0.6875rem] text-muted-foreground">{caption}</span>}
        </span>
      </span>

      {/* Required by the tile licence, and kept out of the way of the chip. */}
      <span className="pointer-events-none absolute bottom-1 right-1 rounded bg-card/80 px-1 text-[0.5625rem] leading-4 text-muted-foreground">
        © OpenStreetMap
      </span>
    </a>
  );
}

export default MapThumbnail;
