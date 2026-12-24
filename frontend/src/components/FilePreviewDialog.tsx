import { useEffect, useState } from "react";
import { Download, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

/**
 * Look at a stored document before deciding what to do with it.
 *
 * Never open one with a plain <a href> or window.open. Two things go wrong, and
 * both look like the app is broken rather than like a mistake anyone made:
 *
 *   - The route is authenticated. A plain navigation carries no Bearer token,
 *     so the new tab shows a 401 page — silently, from the desk's point of view.
 *   - Fetching the blob first fixes the token but breaks the user gesture: by
 *     the time the await resolves, `window.open` is no longer a click, so the
 *     browser blocks the popup or opens a tab that stays white. That is the
 *     "uploading shows white" the operator page was reporting — the upload had
 *     worked; the viewer never rendered.
 *
 * So the file is fetched with the token and rendered HERE: images inline, PDFs
 * in an iframe, and a plain card with the size for anything the browser will
 * not display. Download lives inside the dialog, which also puts the decision
 * in the right order — see it, then save it.
 *
 * `fetchBlobUrl` is passed in rather than a URL, because every module fetches
 * its own documents from its own route; the dialog only needs the promise.
 */
export function FilePreviewDialog({
  open, onOpenChange, fetchBlobUrl, fileName, mimeType, sizeBytes, title,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Fetches the file WITH the auth token and hands back an object URL. */
  fetchBlobUrl: () => Promise<string>;
  fileName: string;
  mimeType?: string | null;
  sizeBytes?: number | null;
  /** Heading. Defaults to the file's own name. */
  title?: string;
}) {
  const [url, setUrl]         = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed]   = useState<string | null>(null);

  /*
   * Fetched on open and revoked on close.
   *
   * The object URL holds the whole file in memory, so leaving it alive after
   * the dialog closes leaks a few megabytes per document looked at — which on a
   * desk that spends the morning checking licences is the tab slowing down for
   * no visible reason.
   */
  useEffect(() => {
    if (!open) return;
    let dead = false;
    let created: string | null = null;

    setLoading(true);
    setFailed(null);
    fetchBlobUrl()
      .then((next) => {
        created = next;
        if (dead) { URL.revokeObjectURL(next); return; }
        setUrl(next);
      })
      .catch((error) => {
        if (!dead) setFailed(error instanceof Error ? error.message : "Could not open the document");
      })
      .finally(() => { if (!dead) setLoading(false); });

    return () => {
      dead = true;
      if (created) URL.revokeObjectURL(created);
      setUrl(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const mime    = (mimeType ?? "").toLowerCase();
  const isImage = mime.startsWith("image/");
  const isPdf   = mime === "application/pdf" || fileName.toLowerCase().endsWith(".pdf");

  const save = () => {
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName || "document";
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast.success("Saved to your downloads");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="truncate">{title ?? fileName}</DialogTitle>
          <DialogDescription>
            {[mimeType || "Unknown type", sizeBytes ? formatBytes(sizeBytes) : null]
              .filter(Boolean).join(" · ")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-64 items-center justify-center rounded-lg border bg-muted/30">
          {loading && (
            <p className="flex items-center gap-2 py-16 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Opening…
            </p>
          )}

          {!loading && failed && (
            <p className="px-6 py-16 text-center text-sm text-destructive">{failed}</p>
          )}

          {!loading && !failed && url && isImage && (
            <img src={url} alt={fileName} className="max-h-[60vh] w-auto rounded-md object-contain" />
          )}

          {!loading && !failed && url && isPdf && (
            <iframe src={url} title={fileName} className="h-[60vh] w-full rounded-md" />
          )}

          {/* Anything the browser will not render on its own. Saying what it is
              and how big beats an empty frame that looks like a failure. */}
          {!loading && !failed && url && !isImage && !isPdf && (
            <div className="px-6 py-16 text-center">
              <FileText className="mx-auto h-8 w-8 text-muted-foreground" />
              <p className="mt-3 text-sm text-card-foreground">{fileName}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {mimeType || "Unknown type"}
                {sizeBytes ? ` · ${formatBytes(sizeBytes)}` : ""}
              </p>
              <p className="mt-3 text-xs text-muted-foreground">
                This type cannot be shown here — download it to open it.
              </p>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          <Button type="button" onClick={save} disabled={!url}>
            <Download className="h-4 w-4" /> Download
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** `1536` → `1.5 KB`. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export default FilePreviewDialog;
