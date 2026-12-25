import { useEffect, useState } from "react";
import { Camera, ImageOff, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { BASE_URL, getAuthToken } from "@/lib/api/client";
import { cn } from "@/lib/utils";

/** Loads a protected picture: the browser's own <img> cannot send the login with it. */
function usePicture(path: string | null) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!path) return;
    let url = ""; let live = true;
    setSrc(null); setFailed(false);
    fetch(`${BASE_URL}${path}`, { headers: { Authorization: `Bearer ${getAuthToken() ?? ""}` } })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("no picture")))).then((b) => { url = URL.createObjectURL(b); if (live) setSrc(url); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [path]);
  return { src, failed };
}

/** One saved photo with its name; a click shows it large. */
export function PhotoTile({ path, label, note, removed, className }: { path: string; label: string; note?: string; removed?: boolean; className?: string }) {
  const { src, failed } = usePicture(removed ? null : path);
  const [open, setOpen] = useState(false);
  return (
    <figure className={cn("w-36 min-w-0", className)}>
      <button type="button" disabled={!src} onClick={() => setOpen(true)} aria-label={`Open photo: ${label}`} className="grid h-28 w-full cursor-pointer place-items-center overflow-hidden rounded-lg border bg-muted disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {src ? <img src={src} alt={label} className="h-full w-full object-cover" /> : removed || failed ? <ImageOff className="h-6 w-6 text-muted-foreground" /> : <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
      </button>
      <figcaption className="mt-1 text-xs"><span className="font-medium">{label}</span><span className="block text-muted-foreground">{removed ? "Removed in a clean-up" : failed ? "Could not be opened" : note}</span></figcaption>
      {open && src && <Dialog open onOpenChange={setOpen}><DialogContent className="max-w-3xl" aria-describedby={undefined}><DialogTitle>{label}</DialogTitle><img src={src} alt={label} className="mx-auto max-h-[75dvh] rounded-lg" /></DialogContent></Dialog>}
    </figure>
  );
}

/** Takes a photo with the phone's camera, or chooses a file on a computer. */
export function PhotoInput({ label, onPick, busy, done, camera = true }: { label: string; onPick: (file: File) => void; busy?: boolean; done?: boolean; camera?: boolean }) {
  return (
    <label className={cn("flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-3 text-sm font-medium transition-colors focus-within:ring-2 focus-within:ring-ring hover:border-primary/60 hover:bg-muted", done ? "border-emerald-300 bg-emerald-50 text-emerald-700" : "border-input text-foreground", busy && "pointer-events-none opacity-60")}>
      {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Camera className="h-5 w-5" />} {done ? `${label} taken · take again` : label}
      <input type="file" accept="image/jpeg,image/png,image/webp" capture={camera ? "environment" : undefined} className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onPick(f); }} />
    </label>
  );
}
