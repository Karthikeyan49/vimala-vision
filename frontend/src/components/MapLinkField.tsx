import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isShortMapsLink, parseLocationUrl } from "@/lib/geo";
import { documentApi as mapLinkApi } from "@/lib/api/mptv/documents";

/**
 * Paste a Google Maps link, get coordinates.
 *
 * The only way anyone actually has a location to hand: somebody drops a pin,
 * hits share, and sends the link over WhatsApp. Typing latitude and longitude
 * from a phone screen is how digits get transposed, and "use my current
 * location" only ever answers where the person filling the form is standing —
 * which for a hub or an operator is usually an office, miles from the thing
 * being recorded.
 *
 * Both link shapes work:
 *
 *   long   — the coordinates are in the URL, read here
 *   short  — maps.app.goo.gl carries nothing but a redirect, and the browser
 *            cannot follow it (cross-origin, and Google sends no CORS headers),
 *            so the server follows it and hands back the long URL
 *
 * A bare "12.9249, 79.3308" is accepted too, because somebody will paste that.
 *
 * Extracted from `LocationFields` so the Hub form can have the same behaviour
 * without also inheriting that component's address block, which hubs do not
 * share. One implementation, so the two screens cannot drift apart.
 */
export function MapLinkField({
  id,
  onResolved,
  label = "Location link",
  hint,
}: {
  id: string;
  /** Called with the coordinates once a link has been read. */
  onResolved: (lat: number, lng: number) => void;
  label?: string;
  /** Replaces the default line under the field. */
  hint?: string;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  /** Why the pasted link could not be read. Shown under the field, not as a toast. */
  const [problem, setProblem] = useState("");

  /*
   * The link reads itself — there is no Fill button.
   *
   * A button makes pasting a two-step job and, worse, leaves a form where the
   * link says one place and the coordinates below still say another because
   * nobody pressed it. Typing settles for half a second, then the link is read.
   *
   * `onResolved` is held in a ref so this effect depends on the typed text
   * alone: the callback is a fresh function on every render of the parent form,
   * and in the dependency list it would re-run the lookup on every keystroke
   * anywhere on the page.
   */
  const appliedRef = useRef("");
  const onResolvedRef = useRef(onResolved);
  onResolvedRef.current = onResolved;

  useEffect(() => {
    const raw = url.trim();
    if (!raw || raw === appliedRef.current) { setProblem(""); return; }

    let cancelled = false;
    const timer = setTimeout(() => { void read(raw); }, 500);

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
          if (!cancelled) setBusy(false);
        }
        if (!point) {
          if (!cancelled) {
            setProblem("That short link could not be opened. Open it in Maps, then copy the full URL from the address bar.");
          }
          return;
        }
      }

      if (cancelled) return;

      if (!point) {
        // Said inline, not as a toast that fires while somebody is still typing.
        setProblem("No coordinates in that link yet. Paste a Google Maps URL, or type “12.9249, 79.3308”.");
        return;
      }

      setProblem("");
      appliedRef.current = text;
      onResolvedRef.current(point.lat, point.lng);
    }

    return () => { cancelled = true; clearTimeout(timer); };
  }, [url]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="Paste any Google Maps link — short or long — or 12.9249, 79.3308"
        // Enter inside a form would submit it, and there is nothing here for
        // that to do any more: the link reads itself.
        onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
      />
      {problem ? (
        <p className="text-xs text-destructive">{problem}</p>
      ) : (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {busy && <Loader2 className="h-3 w-3 animate-spin" />}
          {busy
            ? "Reading the link…"
            : hint ?? "Paste and the coordinates below fill themselves. Short maps.app.goo.gl links are followed for you."}
        </p>
      )}
    </div>
  );
}
