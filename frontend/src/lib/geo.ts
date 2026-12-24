/**
 * Coordinates: parsing them out of what people paste, turning them back into
 * an address, and reading them off the device.
 */

const MAX_LAT = 90;
const MAX_LNG = 180;

/** 0,0 is in the Atlantic — always a blank field, never a real place here. */
function isValidCoord(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat) <= MAX_LAT && Math.abs(lng) <= MAX_LNG
    && !(lat === 0 && lng === 0);
}

/**
 * Pull a lat/lng out of a pasted Google Maps URL, or a plain "12.9249, 79.3308".
 *
 * The patterns are tried in order of trustworthiness. `!3d…!4d…` is the place's
 * actual pin; `@lat,lng` is only where the CAMERA was, which is close but not
 * the same thing, so it comes second.
 */
export function parseLocationUrl(raw: string | null | undefined): { lat: number; lng: number } | null {
  const text = (raw ?? "").trim();
  if (!text) return null;

  /*
   * A percent-decoded copy is searched as well as the raw text.
   *
   * A link copied out of a chat app arrives with its comma as %2C and its space
   * as %20, and every pattern below is written with literal separators. Decoded
   * first, "…/search/12.9%2C%2079.1" is the same string as the one typed by
   * hand. Malformed escapes make decodeURIComponent throw, which is not a
   * reason to reject the link — the raw form is still tried.
   */
  let decoded = text;
  try { decoded = decodeURIComponent(text); } catch { /* keep the raw text */ }

  /*
   * Separator between the two numbers, as it is actually written.
   *
   * Google's own share link redirects to `/maps/search/12.927843,+79.113922`,
   * where the `+` is a form-encoded space. Accepting comma, plus and whitespace
   * in any combination covers that, "12.9, 79.1" typed by hand, and the
   * %2C/%20 form above.
   */
  const SEP = "[,+\\s]+";
  const NUM = "(-?\\d+(?:\\.\\d+)?)";

  const patterns = [
    // The place's actual pin — the most trustworthy thing in any Maps URL.
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    // Where the CAMERA was: close to the pin, but not the same thing.
    /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/,
    // What a shortened link resolves to. Added because maps.app.goo.gl links —
    // the ones people actually share — land here, and without this the resolve
    // succeeded and the coordinates still came back empty.
    new RegExp(`/maps/(?:search|place|dir)/${NUM}${SEP}${NUM}`),
    new RegExp(`[?&](?:q|ll|sll|daddr|center)=${NUM}${SEP}${NUM}`),
    // Typed by hand.
    new RegExp(`^\\s*${NUM}\\s*,\\s*${NUM}\\s*$`),
  ];

  for (const source of [text, decoded]) {
    for (const re of patterns) {
      const m = source.match(re);
      if (!m) continue;
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (isValidCoord(lat, lng)) return { lat, lng };
    }
  }
  return null;
}

/**
 * A shortened Maps link, which carries no coordinates at all.
 *
 * Worth detecting separately so the error can say what to do — "open it and
 * copy the full URL" — instead of "no coordinates found", which sounds like the
 * link is broken when it is merely short.
 */
export function isShortMapsLink(raw: string | null | undefined): boolean {
  // Any goo.gl or g.co link, not only the two path shapes Maps used to hand
  // out. Google has shortened share links as goo.gl/maps/…, maps.app.goo.gl/…
  // and bare goo.gl/… over the years, and a link that was not recognised here
  // was never sent to be resolved at all — it failed as "no coordinates in
  // that link", which reads as a broken link rather than a short one. The
  // server keeps its own allowlist, so widening this cannot widen what is
  // actually fetched.
  return /(?:^|\/\/|\.)(?:goo\.gl|g\.co)\//i.test(raw ?? "");
}

/** Seven decimal places — about a centimetre, and what the DB columns hold. */
export function formatCoord(n: number): string {
  return n.toFixed(7);
}

export interface ResolvedAddress {
  address: string;
  area: string;
  city: string;
  district: string;
  state: string;
  pincode: string;
}

/** Coordinates → an address, via OpenStreetMap's Nominatim. Null on any failure. */
export async function reverseGeocode(
  lat: number,
  lng: number,
  signal?: AbortSignal,
): Promise<ResolvedAddress | null> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`;
  try {
    const res = await fetch(url, { signal, headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json || !json.address) return null;
    return mapNominatim(json);
  } catch {
    // Includes the abort case. The caller checks `signal.aborted` to tell a
    // cancelled lookup from a failed one.
    return null;
  }
}

/**
 * Nominatim's address object → the six fields these forms hold.
 *
 * Each field tries several keys in order, because what OSM calls a place varies
 * with how built-up it is: a town is `town`, a village is `village`, and a big
 * one is `city`. Taking only the first key would leave the field blank for most
 * of rural Tamil Nadu.
 */
function mapNominatim(json: { address?: Record<string, string> }): ResolvedAddress {
  const a = json.address ?? {};
  const pick = (...keys: string[]): string => {
    for (const k of keys) {
      const v = (a[k] ?? "").trim();
      if (v) return v;
    }
    return "";
  };

  const city = pick("city", "town", "village", "municipality", "hamlet");
  // OSM writes "Ranipet District"; the field wants "Ranipet".
  const district = pick("state_district", "county", "district").replace(/\s+district$/i, "").trim();

  return {
    address: [pick("house_number"), pick("road", "pedestrian", "footway")]
      .filter(Boolean).join(" ").trim()
      || pick("neighbourhood", "suburb", "amenity", "building"),
    area: pick("suburb", "neighbourhood", "quarter", "residential", "village"),
    city,
    district,
    state: pick("state"),
    pincode: pick("postcode"),
  };
}

// ── Reading the device's own position ───────────────────────────────────────

/**
 * Position is read from the admin HR page, the attendance-boundary editor and
 * the technician's completion photo, and all three want the same behaviour: a
 * bounded wait and a refusal that says what to do about it. Three copies of that
 * drifted apart once already, which is how daily attendance ended up recording
 * no GPS at all while job visits recorded it correctly.
 *
 * How hard to try differs per caller, so that part is passed in — see
 * PositionOptions.
 */

export interface Coords {
  latitude: number;
  longitude: number;
  /** Metres of uncertainty the device reports. Worth storing and showing. */
  accuracy: number;
}

/** Thrown with a sentence that can go straight into a toast. */
export class GeoError extends Error {}

export interface PositionOptions {
  /** How long any single attempt may take. */
  timeoutMs?: number;
  /**
   * Accept a fix the device already has, if it is no older than this.
   *
   * This was 0, which forbids the cached fix and makes the hardware start a new
   * one every single time — ten to fifteen seconds on a phone that has just
   * woken up, on every photo, while somebody stands at a customer's door. A
   * technician has not meaningfully moved in the last half minute, so the fix
   * from thirty seconds ago is the same place and arrives instantly.
   */
  maxAgeMs?: number;
  /**
   * Fall back to a network-derived fix when GPS does not answer in time.
   *
   * Off by default: attendance is geofenced, and a 500-metre wifi fix could put
   * somebody outside a boundary they are standing inside. For proof-of-visit on
   * a ticket there is no boundary test — the coordinates are stored and shown
   * with their accuracy — so a coarse fix there beats a technician who cannot
   * finish the job at all.
   */
  allowCoarse?: boolean;
}

function readPosition(
  highAccuracy: boolean,
  timeoutMs: number,
  maxAgeMs: number,
): Promise<Coords> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
      }),
      reject,
      { enableHighAccuracy: highAccuracy, timeout: timeoutMs, maximumAge: maxAgeMs },
    );
  });
}

export function getPosition(options: PositionOptions | number = {}): Promise<Coords> {
  // A bare number is the old signature; several callers still pass one.
  const opts = typeof options === "number" ? { timeoutMs: options } : options;
  const timeoutMs = opts.timeoutMs ?? 12000;
  const maxAgeMs  = opts.maxAgeMs ?? 30000;

  if (typeof navigator === "undefined" || !navigator.geolocation) {
    return Promise.reject(new GeoError("This device cannot report its location."));
  }

  const describe = (err: GeolocationPositionError): GeoError => new GeoError(
    // Three causes need three different instructions — "location failed" tells
    // nobody whether to grant a permission, move, or just retry.
    err.code === err.PERMISSION_DENIED
      ? "Location permission is blocked. Allow it for this site, then try again."
      : err.code === err.POSITION_UNAVAILABLE
        ? "Your location could not be found. Move somewhere with a clearer signal and try again."
        : "Finding your location took too long. Try again.",
  );

  return readPosition(true, timeoutMs, maxAgeMs).catch((err: GeolocationPositionError) => {
    // A refused permission will be refused again; only a slow or absent GPS fix
    // is worth a second, cheaper attempt.
    if (!opts.allowCoarse || err.code === err.PERMISSION_DENIED) throw describe(err);
    return readPosition(false, timeoutMs, Math.max(maxAgeMs, 120000)).catch(
      (second: GeolocationPositionError) => { throw describe(second); },
    );
  });
}
