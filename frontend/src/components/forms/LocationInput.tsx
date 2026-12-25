import { useEffect, useRef, useState } from "react";
import { ExternalLink, LocateFixed, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { getPosition, isShortMapsLink, parseLocationUrl } from "@/lib/geo";
import { useFormTouch } from "@/components/erp/useTouchedForm";

export interface Place { latitude: number | null; longitude: number | null }

/** Opens the place in Google Maps, with directions on a phone. */
export const mapsLink = (p: Place) => `https://www.google.com/maps/search/?api=1&query=${p.latitude},${p.longitude}`;

/**
 * A place on the map: paste a Google Maps link (long or short) or "13.0846, 79.6705", or take where this phone or
 * computer is now. The value is two numbers; the box shows them once they are read.
 */
export function LocationInput({ value, onChange, here = true }: { value: Place; onChange: (p: Place) => void; here?: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const touch = useFormTouch();
  const set = useRef(onChange);
  set.current = onChange;
  const known = value.latitude !== null && value.latitude !== undefined;

  useEffect(() => {
    const raw = text.trim();
    setProblem("");
    if (!raw) return;
    let live = true;
    const t = setTimeout(async () => {
      let point = parseLocationUrl(raw);
      if (!point && isShortMapsLink(raw)) {
        setBusy(true);
        try { point = parseLocationUrl((await api.get<{ url: string }>("/admin/geo/resolve", { url: raw })).data.url); } catch { point = null; }
        if (live) setBusy(false);
      }
      if (!live) return;
      if (point) { set.current({ latitude: point.lat, longitude: point.lng }); setText(""); } else setProblem("No place found in that. Open it in Google Maps and copy the full link.");
    }, 500);
    return () => { live = false; clearTimeout(t); };
  }, [text]);

  /** Leaving the box reads it at once: Save pressed right after pasting must not miss the place. */
  const readNow = () => { const point = parseLocationUrl(text.trim()); if (point) { onChange({ latitude: point.lat, longitude: point.lng }); setText(""); } };

  const locate = async () => {
    setBusy(true); setProblem("");
    try { const p = await getPosition(); touch(); onChange({ latitude: p.latitude, longitude: p.longitude }); } catch (e) { setProblem(errorMessage(e, "Location is not available")); }
    setBusy(false);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {known ? (
          <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-md border border-input bg-field px-3 text-sm tabular-nums">
            <span className="min-w-0 flex-1 truncate">{Number(value.latitude).toFixed(5)}, {Number(value.longitude).toFixed(5)}</span>
            <a href={mapsLink(value)} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary hover:underline">Open <ExternalLink className="h-3 w-3" /></a>
            <button type="button" aria-label="Remove the location" onClick={() => { touch(); onChange({ latitude: null, longitude: null }); }} className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-4 w-4" /></button>
          </div>
        ) : (
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste a Google Maps link" className="min-w-0 flex-1" onBlur={readNow} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
        )}
        {here && <Button type="button" variant="field" className="h-10 shrink-0" disabled={busy} onClick={() => void locate()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <LocateFixed className="h-4 w-4" />} I am here</Button>}
      </div>
      {problem && <p className="text-xs text-destructive">{problem}</p>}
    </div>
  );
}
