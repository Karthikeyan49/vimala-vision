import { useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  formatCoord,
  isShortMapsLink,
  parseLocationUrl,
  reverseGeocode,
} from "@/lib/geo";
import { documentApi as mapLinkApi } from "@/lib/api/mptv/documents";

/**
 * The location half of the Customer and Operator forms.
 *
 * One component rather than two copies: lat/lng are mandatory on both records
 * (req.md §1.9 / §1.10) and both are entered by the same people, so the paste
 * behaviour must not drift between the two screens.
 *
 * The order on screen is the order the work happens in — paste the link first,
 * everything below fills itself, correct what is wrong. Coordinates sit above
 * the address because they are the mandatory pair; the address is not.
 */

export interface LocationValue {
  latitude: string;
  longitude: string;
  address: string;
  area: string;
  city: string;
  district: string;
  state: string;
  pincode: string;
  /** Operators only — `customers` has no taluk column to save it to. */
  taluk?: string;
}

interface Props {
  value: LocationValue;
  onChange: (patch: Partial<LocationValue>) => void;
  /** Keeps input ids unique when two forms are mounted at once. */
  idPrefix: string;
  /**
   * Show the Taluk field. Off by default because only Operators store one —
   * rendering it on the Customer form would collect a value with nowhere to go.
   */
  showTaluk?: boolean;
  /**
   * Renders only the controls, without this component's own bordered section
   * heading. A parent form can then place the shared location controls inside
   * its own visual section without nesting two competing card headers.
   */
  bare?: boolean;
}

export function LocationFields({ value, onChange, idPrefix, showTaluk = false, bare = false }: Props) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  /** Why the pasted link could not be read. Shown under the field, not as a toast. */
  const [problem, setProblem] = useState("");
  // Lets a second paste cancel the first one's lookup, so a slow reply can
  // never land on top of newer coordinates.
  const abortRef = useRef<AbortController | null>(null);

  const id = (s: string) => `${idPrefix}-${s}`;

  /**
   * Fill the address fields from coordinates. Best-effort by design: the
   * coordinates are already saved by the time this runs, so a failure here
   * leaves the form usable rather than blocked.
   *
   * Only empty fields are overwritten. Somebody who has already corrected the
   * city should not have it silently replaced by a worse guess.
   */
  const fillAddress = async (lat: number, lng: number) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setBusy(true);
    try {
      const found = await reverseGeocode(lat, lng, ctrl.signal);
      if (!found || ctrl.signal.aborted) {
        if (!ctrl.signal.aborted) {
          toast.info("Coordinates filled. The address lookup found nothing — type it in.");
        }
        return;
      }

      const patch: Partial<LocationValue> = {};
      const keys = ["address", "area", "city", "district", "state", "pincode"] as const;
      for (const k of keys) {
        if (found[k] && !value[k].trim()) patch[k] = found[k];
      }

      if (Object.keys(patch).length === 0) {
        toast.success("Coordinates filled. Address fields already had values, so nothing was changed.");
      } else {
        onChange(patch);
        toast.success(`Location filled — ${Object.keys(patch).length} address field(s) completed`);
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  };

  /*
   * The link reads itself.
   *
   * There was a Fill button beside this field, which made pasting a link a
   * two-step job and — worse — left a form where the link said one place and
   * the coordinates below still said another, because nobody had pressed it.
   * Typing settles for half a second, then the link is parsed and the
   * coordinates follow it. The two cannot disagree.
   *
   * Both callbacks are read through refs so this depends on the typed text
   * alone: `value` and `onChange` are fresh objects on every render of the
   * parent form, and in the dependency list they would re-run the lookup on
   * every keystroke anywhere on the page.
   */
  const appliedRef = useRef("");
  const onChangeRef = useRef(onChange);
  const fillAddressRef = useRef(fillAddress);
  onChangeRef.current = onChange;
  fillAddressRef.current = fillAddress;

  useEffect(() => {
    const raw = url.trim();
    if (!raw || raw === appliedRef.current) { setProblem(""); return; }

    const timer = setTimeout(() => { void read(raw); }, 500);

    /*
     * Long links are read here; short ones are read by the server.
     *
     * A maps.app.goo.gl link carries no coordinates, only a redirect to a long
     * URL that does — and the browser cannot follow it, because the request is
     * cross-origin and Google sends no CORS headers. The desk used to be told
     * to open it in Maps and copy the full URL, which works and which nobody
     * does while a customer is reading a link out over the phone. The server
     * follows the redirect and hands back the long URL; the same parser reads
     * both.
     */
    async function read(text: string) {
      let point = parseLocationUrl(text);

      if (!point && isShortMapsLink(text)) {
        setProblem("");
        setBusy(true);
        try {
          const res = await mapLinkApi.resolveMapLink(text);
          point = parseLocationUrl(res.data?.url ?? "");
        } catch {
          point = null;
        } finally {
          setBusy(false);
        }
        if (!point) {
          setProblem("That short link could not be opened. Open it in Maps, then copy the full URL from the address bar.");
          return;
        }
      }

      if (!point) {
        // Said inline, not as a toast that fires while somebody is still typing.
        setProblem("No coordinates in that link yet. Paste a Google Maps URL, or type \u201c12.9249, 79.3308\u201d.");
        return;
      }

      setProblem("");
      appliedRef.current = text;
      onChangeRef.current({ latitude: formatCoord(point.lat), longitude: formatCoord(point.lng) });
      void fillAddressRef.current(point.lat, point.lng);
    }

    return () => clearTimeout(timer);
  }, [url]);

  const lat = Number(value.latitude);
  const lng = Number(value.longitude);
  const mapHref = value.latitude.trim() && value.longitude.trim()
    && !Number.isNaN(lat) && !Number.isNaN(lng)
    ? `https://www.google.com/maps?q=${lat},${lng}`
    : "";

  return (
    <section className={bare ? "space-y-3" : "space-y-3 border-t pt-4"}>
      {!bare && <h3 className="text-sm font-semibold text-foreground">Location</h3>}

      <div className="space-y-1.5">
        <Label htmlFor={id("url")}>Location link</Label>
        <Input
          id={id("url")}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Paste any Google Maps link — short or long — or 12.9249, 79.3308"
          // Enter inside a dialog form would submit the whole form, and there
          // is nothing here for it to do any more — the link reads itself.
          onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
        />
        {problem ? (
          <p className="text-xs text-destructive">{problem}</p>
        ) : (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {busy && <Loader2 className="h-3 w-3 animate-spin" />}
            {busy
              ? "Reading the link\u2026"
              : "Paste and the coordinates below fill themselves, then the address. Short maps.app.goo.gl links are followed for you."}
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor={id("lat")}>Latitude</Label>
          <Input id={id("lat")} value={value.latitude} inputMode="decimal" placeholder="12.9249"
                 onChange={(e) => onChange({ latitude: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("lng")}>Longitude</Label>
          <Input id={id("lng")} value={value.longitude} inputMode="decimal" placeholder="79.3308"
                 onChange={(e) => onChange({ longitude: e.target.value })} />
        </div>
      </div>

      {/* Opens whatever is in the two boxes above — so the link that was pasted
          and the coordinates that were saved can be checked against each other
          on the map, rather than taken on trust. */}
      {mapHref && (
        <a
          href={mapHref}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          Open these coordinates in Maps
        </a>
      )}

      <div className="space-y-1.5">
        <Label htmlFor={id("address")}>Address</Label>
        <Textarea id={id("address")} rows={2} value={value.address}
                  onChange={(e) => onChange({ address: e.target.value })}
                  placeholder="Door no. and street" />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor={id("city")}>City / Town</Label>
          <Input id={id("city")} value={value.city}
                 onChange={(e) => onChange({ city: e.target.value })} placeholder="Arcot" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("district")}>District</Label>
          <Input id={id("district")} value={value.district}
                 onChange={(e) => onChange({ district: e.target.value })} placeholder="Ranipet" />
        </div>
      </div>

      {showTaluk && (
        <div className="space-y-1.5">
          <Label htmlFor={id("taluk")}>Taluk</Label>
          <Input id={id("taluk")} value={value.taluk ?? ""}
                 onChange={(e) => onChange({ taluk: e.target.value })} placeholder="Nemili" />
          <p className="text-xs text-muted-foreground">
            The revenue taluk, between city and district. Reverse lookup does not
            return it — type it in.
          </p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor={id("state")}>State</Label>
          <Input id={id("state")} value={value.state}
                 onChange={(e) => onChange({ state: e.target.value })} placeholder="Tamil Nadu" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("pincode")}>Pincode</Label>
          <Input id={id("pincode")} value={value.pincode} inputMode="numeric" maxLength={10}
                 onChange={(e) => onChange({ pincode: e.target.value })} placeholder="632503" />
        </div>
      </div>
    </section>
  );
}
