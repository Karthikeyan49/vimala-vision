import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Circle, Download, FileText, Info, Loader2, MoreVertical, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { documentApi } from "@/lib/api/mptv/documents";
import { compressImage } from "@/lib/image";
import type { AttachedDocument, OperatorDocuments as Docs } from "@/types/mptv/documents";
import { cn } from "@/lib/utils";
import { FilePreviewDialog } from "@/components/FilePreviewDialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/**
 * The three documents §1.8 wants on file for an operator — Aadhaar, PAN and the
 * MIB licence.
 *
 * A scanned PDF or a phone photo (JPG / PNG) — offices file these both ways.
 * A PDF is shrunk on the server by Ghostscript; a photo is shrunk here in the
 * browser, like the operator photo, because Ghostscript is a PDF tool.
 *
 * Files ARE compressed server-side — Ghostscript at /ebook, see PdfCompressor.
 * An earlier version of this comment said the hosting had no Ghostscript and
 * capped uploads at 5 MB instead; that was wrong, and the cap was doing a job
 * compression should have been doing. The client limit below is therefore the
 * pre-compression one, and it is generous: a 300 dpi ID scan lands under 400 KB
 * after gs, so the number a user sees here is about catching a wrong file, not
 * about storage.
 *
 * ## Two modes
 *
 * With an `operatorId` the slots talk to the server directly — upload, replace
 * and remove all land immediately.
 *
 * Without one, the operator does not exist yet: nothing can hang off it, and
 * there is no record to attach to. The slots then STAGE — the chosen files are
 * held by the parent form and posted the moment the operator is created. This
 * matters because the previous behaviour was a dead end: the create page showed
 * "save the operator first", so filing the three documents meant saving, finding
 * the new record and coming back to edit it. The documents are part of taking a
 * new operator on, so they belong on the page where that happens.
 *
 * Reading a document goes through /admin/operators/{id}/documents/{att}/file
 * rather than the generic attachment route, because only the former is governed
 * by the Operators permission — see the controller.
 */

/**
 * Pre-compression ceiling, client side only.
 *
 * FileStore's 5 MB cap is applied AFTER Ghostscript, so a file has to pass this
 * gate before the server ever gets a chance to shrink it. Holding this at 5 MB
 * too would have bounced exactly the oversized scans compression exists to
 * rescue. 25 MB covers a 600 dpi colour scan; past that something else is wrong.
 */
const MAX_BYTES = 25 * 1024 * 1024;

/** What the three document slots take: a scanned PDF, or a photo of the card. */
const DOC_ACCEPT = "application/pdf,.pdf,image/jpeg,image/png,.jpg,.jpeg,.png";

/**
 * A photographed document is read for its small print — the Aadhaar number, the
 * PAN — so it keeps more pixels and quality than the profile photo does. A
 * 4–8 MB camera shot still lands well under FileStore's 5 MB document cap.
 */
const DOC_IMAGE_COMPRESSION = { maxEdge: 2400, quality: 0.85 };
const DOC_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Shared by both modes: a PDF goes as it is (the server shrinks it), a JPG or
 * PNG is shrunk here, and anything else is refused with what IS accepted.
 */
async function prepareDocument(picked: File): Promise<File | null> {
  const name = picked.name.toLowerCase();
  const isPdf = picked.type === "application/pdf" || name.endsWith(".pdf");
  const isImage = picked.type === "image/jpeg" || picked.type === "image/png" || /\.(jpe?g|png)$/.test(name);
  if (isPdf) {
    if (picked.size > MAX_BYTES) {
      toast.error(`That file is ${prettySize(picked.size)}. The limit is 25 MB — rescan at a lower DPI.`);
      return null;
    }
    return picked;
  }
  if (!isImage) {
    toast.error("PDF, JPG or PNG only");
    return null;
  }
  const shrunk = await compressImage(picked, DOC_IMAGE_COMPRESSION);
  if (shrunk.size > DOC_IMAGE_MAX_BYTES) {
    toast.error(`That photo is still ${prettySize(shrunk.size)} after compression. The limit is 5 MB.`);
    return null;
  }
  return shrunk;
}

/**
 * The three slots, mirroring AdminOperatorController::REQUIRED_DOCS.
 *
 * The server sends these back in `required` for a saved operator. A brand-new
 * one has no record to ask about, so the list has to exist client-side as well.
 * Key and label must match the controller — the key is what POST validates.
 */
export const OPERATOR_DOC_SLOTS: Array<{ key: string; label: string }> = [
  { key: "aadhar_card", label: "Aadhaar Card" },
  { key: "pan_card",    label: "PAN Card" },
  { key: "tcl_licence", label: "MIB Licence" },
];

/**
 * The operator's photograph — an image slot beside the three PDF ones.
 *
 * Optional by design (AdminOperatorController::PHOTO_DOCS, not REQUIRED_DOCS),
 * so it never makes an existing operator read as incomplete.
 */
const PHOTO_KEY = "operator_photo";
export const OPERATOR_PHOTO_SLOT = { key: PHOTO_KEY, label: "Operator Photo" };

/** Every slot this component can post — used by the parent for its labels. */
export const OPERATOR_UPLOAD_SLOTS = [...OPERATOR_DOC_SLOTS, OPERATOR_PHOTO_SLOT];

const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";

/** FileStore's ceiling for `operator_photo`. Checked AFTER compression. */
const PHOTO_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Compression settings for a portrait.
 *
 * The completion-photo default is quality 0.7, which is right for evidence
 * nobody studies. A photo of a person on their profile IS looked at, so this
 * holds 0.9 — a 4-8 MB camera original still lands a few hundred KB, and the
 * difference is not something the eye picks up. 1600px on the long edge is more
 * than any screen in the office shows.
 */
const PHOTO_COMPRESSION = { maxEdge: 1600, quality: 0.9 };

/** Shared by both modes: reject a non-image, shrink it, reject a still-huge one. */
async function preparePhoto(picked: File): Promise<File | null> {
  if (!picked.type.startsWith("image/")) {
    toast.error("Choose an image — JPG, PNG or WebP");
    return null;
  }
  const shrunk = await compressImage(picked, PHOTO_COMPRESSION);
  if (shrunk.size > PHOTO_MAX_BYTES) {
    toast.error(`That photo is still ${prettySize(shrunk.size)} after compression. The limit is 8 MB.`);
    return null;
  }
  return shrunk;
}

function prettySize(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function OperatorDocuments({
  operatorId,
  readOnly = false,
  staged,
  onStagedChange,
  compact = false,
  onDocsChange,
}: {
  /** null while an operator is still being created — nothing can hang off it yet. */
  operatorId: number | null;
  readOnly?: boolean;
  /** Compact document rows used on the Operator Detail sidebar. */
  compact?: boolean;
  /**
   * Create mode only: files chosen but not yet posted, keyed by slot.
   *
   * Owned by the parent form rather than held here, because the parent is what
   * knows the operator was created and can post them. Held locally it would be
   * unmounted by the navigation that follows a successful save.
   */
  staged?: Record<string, File>;
  onStagedChange?: (next: Record<string, File>) => void;
  /**
   * Told whenever the filed documents are loaded, uploaded or removed, so the
   * page around this panel can react — the operator page shows the photo in
   * its header, and must change it the moment a new one is filed.
   */
  onDocsChange?: (docs: Docs | null) => void;
}) {
  const [docs, setDocs]       = useState<Docs | null>(null);
  // A ref, so a parent passing a fresh arrow each render cannot re-run the effect.
  const docsChanged = useRef(onDocsChange);
  docsChanged.current = onDocsChange;
  useEffect(() => { docsChanged.current?.(docs); }, [docs]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  // This must be above the create-mode return. A component that transitions
  // from staged files to a saved operator must preserve hook order.
  const [previewing, setPreviewing] = useState<AttachedDocument | null>(null);
  const [removing, setRemoving] = useState<{ key: string; doc: AttachedDocument; label: string } | null>(null);

  /*
   * One hidden <input type="file"> per slot, opened by its button.
   *
   * The button used to BE a <label> wrapping an `sr-only` input, and clicking it
   * focused that input. `sr-only` is `position:absolute`, so the input sat at its
   * static position — a couple of thousand pixels down a long form — and the
   * browser scrolled it into view. `<main>` already had it in view, so what moved
   * was the ROOT: `<html>` is `overflow:hidden` and shows no scrollbar, but a
   * browser will still scroll it programmatically. The whole app column went
   * ~2200px above the viewport and the page looked blank, with the sidebar left
   * behind because it is positioned separately.
   *
   * `hidden` (display:none) takes the input out of layout entirely, so it has no
   * position to be scrolled to, and a programmatic .click() opens the picker
   * without moving focus. This is the pattern EntityDocumentsPanel already uses.
   */
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    if (!operatorId) { setLoading(false); return; }
    setLoading(true);
    documentApi.operatorDocs(operatorId)
      .then((res) => setDocs(res.data))
      .catch(() => toast.error("Could not load documents"))
      .finally(() => setLoading(false));
  }, [operatorId]);

  // ── Create mode ──────────────────────────────────────────────────────────
  // No record to attach to yet, so the slots collect files and the parent posts
  // them after the operator exists.
  if (!operatorId) {
    const stagedFiles = staged ?? {};

    const stage = (key: string, file: File | null) => {
      if (!onStagedChange) return;
      const next = { ...stagedFiles };
      if (file) next[key] = file; else delete next[key];
      onStagedChange(next);
    };

    return (
      <div className="space-y-3">
        {OPERATOR_UPLOAD_SLOTS.map((slot) => {
          const file = stagedFiles[slot.key];
          const isPhoto = slot.key === PHOTO_KEY;
          return (
            <div
              key={slot.key}
              className={cn(
                "flex flex-wrap items-center gap-3 rounded-lg border p-3",
                file ? "bg-card" : "bg-muted/30 border-dashed",
              )}
            >
              {file
                ? <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
                : <Circle className="h-4 w-4 shrink-0 text-muted-foreground" />}

              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-card-foreground">{slot.label}</p>
                {file ? (
                  <p className="truncate text-xs text-muted-foreground">
                    {file.name} · {prettySize(file.size)} · uploads when you save
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Not chosen · {isPhoto ? "JPG, PNG or WebP" : "PDF, JPG or PNG"}, compressed on upload
                  </p>
                )}
              </div>

              {!readOnly && (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <input
                    ref={(el) => { inputs.current[slot.key] = el; }}
                    type="file"
                    accept={isPhoto ? PHOTO_ACCEPT : DOC_ACCEPT}
                    className="hidden"
                    onChange={async (e) => {
                          const picked = e.target.files?.[0];
                          e.target.value = "";
                          if (!picked) return;
                          if (isPhoto) {
                            // Shrunk here, not at save time: staging the small
                            // file means the post is quick and the size shown
                            // below is the size that will actually be sent.
                            const shrunk = await preparePhoto(picked);
                            if (shrunk) stage(slot.key, shrunk);
                            return;
                          }
                          // A photo is shrunk now, for the same reason as the
                          // profile photo; a PDF is staged as picked.
                          const ready = await prepareDocument(picked);
                          if (ready) stage(slot.key, ready);
                    }}
                  />
                  <Button type="button" variant={file ? "ghost" : "outline"} size="sm"
                          onClick={() => inputs.current[slot.key]?.click()}>
                    <Upload className="h-4 w-4" /> {file ? "Replace" : "Choose"}
                  </Button>

                  {file && (
                    <Button type="button" variant="ghost" size="icon"
                            onClick={() => stage(slot.key, null)}>
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}

        <p className="text-xs text-muted-foreground">
          Filed against the operator as soon as it is created. Nothing is sent before you save.
        </p>
      </div>
    );
  }

  const byCategory = new Map<string, AttachedDocument>();
  for (const d of docs?.documents ?? []) {
    // Newest first from the server, so the first one wins if a slot was
    // uploaded to twice.
    if (!byCategory.has(d.category)) byCategory.set(d.category, d);
  }

  const upload = async (key: string, file: File) => {
    const isPhoto = key === PHOTO_KEY;
    setBusyKey(key);
    try {
      // Images (the photo, or a photographed card) are shrunk in the browser;
      // PDFs are shrunk on the server by Ghostscript.
      const toSend = isPhoto ? await preparePhoto(file) : await prepareDocument(file);
      if (!toSend) return;
      const res = await documentApi.uploadOperatorDoc(operatorId, key, toSend);
      setDocs(res.data);
      toast.success(isPhoto ? "Photo uploaded" : "Document uploaded");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setBusyKey(null);
    }
  };

  const remove = async (key: string, attachmentId: number) => {
    setBusyKey(key);
    try {
      const res = await documentApi.removeOperatorDoc(operatorId, attachmentId);
      setDocs(res.data);
      toast.success("Document removed");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove it");
    } finally {
      setBusyKey(null);
    }
  };

  /*
   * Looking at a document opens it HERE, not in a tab.
   *
   * This used to fetch the blob and then window.open it. The fetch is needed —
   * the route wants the Bearer token — but awaiting it ends the user gesture,
   * so by the time open() ran the browser treated it as an unsolicited popup:
   * blocked, or a tab that just sat there white. Nothing was wrong with the
   * upload; the viewer never rendered. FilePreviewDialog does the same fetch
   * and shows the file in place (§12).
   */
  /**
   * Save the file to disk.
   *
   * View was the only action here, and it is the wrong one for the common job:
   * these get emailed to a distributor or attached to a compliance return, and
   * "open a blob tab, then work out how to save it" is not that. The route is
   * authenticated, so a plain <a href download> would 401 — the blob has to be
   * fetched with the token first, which is what operatorDocBlob does.
   */
  const download = async (attachmentId: number, filename: string) => {
    try {
      const url = await documentApi.operatorDocBlob(operatorId, attachmentId);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Revoked on a delay: Chrome cancels an in-flight save if the object URL
      // disappears in the same tick as the click.
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not download the document");
    }
  };

  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}
      </div>
    );
  }

  // Required three first, then the optional photo. The server sends both.
  const slots = [...(docs?.required ?? []), ...(docs?.optional ?? [])];

  return (
    <div className={cn("space-y-3", compact && "operator-docs-compact")}>
      {slots.map((slot) => {
        const doc     = byCategory.get(slot.key);
        const busy    = busyKey === slot.key;
        const isPhoto = slot.key === PHOTO_KEY;

        return (
          <div
            key={slot.key}
            className={cn(
              "flex flex-wrap items-center gap-3 rounded-lg border p-3",
              doc ? "bg-card" : "bg-muted/30 border-dashed",
              compact && "operator-document-row",
            )}
          >
            {doc
              ? <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
              : <Circle className="h-4 w-4 shrink-0 text-muted-foreground" />}

            <div className="min-w-0 flex-1" title={doc?.original_name ?? undefined}>
              <p className="text-sm font-medium text-card-foreground">{slot.label}</p>
              {doc ? (
                <p className="truncate text-xs text-muted-foreground">
                  {doc.original_name ?? "document.pdf"}
                  {doc.size_bytes !== null && ` · ${prettySize(doc.size_bytes)}`}
                  {" · "}{new Date(doc.created_at).toLocaleDateString("en-IN")}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Not on file · {isPhoto ? "JPG, PNG or WebP" : "PDF, JPG or PNG"}, compressed on upload
                </p>
              )}
            </div>

            {/*
              flex-wrap, because this same row is rendered in the operator
              form'''s narrow right-hand column. View + Download + Replace + the
              delete button do not fit across it there, and with no wrapping the
              last of them — the red trash — was pushed out through the side of
              the card.

              Wrapped lines start at the left, not the right. Right-aligning
              them left a hole under the first button and set the second line
              adrift from everything else in the card, which all runs off the
              left edge; the four buttons now stack into a tidy two-by-two under
              the file name. A row that still fits beside the text is unaffected
              — the name block'''s flex-1 pushes it over there either way.
            */}
            <div className="flex flex-wrap items-center justify-start gap-2">
              {doc && !compact && (
                <>
                  <Button type="button" variant="outline" size="sm" onClick={() => setPreviewing(doc)}>
                    <FileText className="h-4 w-4" /> View
                  </Button>
                  <Button
                    type="button" variant="outline" size="sm"
                    onClick={() => download(
                      doc.attachment_id,
                      doc.original_name
                        || `${slot.label.toLowerCase().replace(/\s+/g, "-")}.${isPhoto ? "jpg" : "pdf"}`,
                    )}
                  >
                    <Download className="h-4 w-4" /> Download
                  </Button>
                </>
              )}

              {!readOnly && (
                <>
                  <input
                    ref={(el) => { inputs.current[slot.key] = el; }}
                    type="file"
                    data-document-category={slot.key}
                    accept={isPhoto ? PHOTO_ACCEPT : DOC_ACCEPT}
                    className="hidden"
                    disabled={busy}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      // Reset so re-picking the same file fires change again.
                      e.target.value = "";
                      if (file) upload(slot.key, file);
                    }}
                  />
                  {(!compact || !doc) && <Button type="button" variant={doc ? "ghost" : "outline"} size="sm" disabled={busy}
                          onClick={() => inputs.current[slot.key]?.click()}>
                    {busy
                      ? <><Loader2 className="h-4 w-4 animate-spin" /> Uploading…</>
                      : <><Upload className="h-4 w-4" /> {doc ? "Replace" : "Upload"}</>}
                  </Button>}

                  {doc && !compact && (
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button type="button" variant="ghost" size="icon" disabled={busy}>
                          <Trash2 className="h-4 w-4 text-destructive" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Remove the {slot.label}?</AlertDialogTitle>
                          <AlertDialogDescription>
                            The file is deleted from the server. This cannot be undone —
                            you would have to upload it again.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction onClick={() => remove(slot.key, doc.attachment_id)}>
                            Remove
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  )}
                </>
              )}
              {compact && doc && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" type="button" disabled={busy} aria-label={`Actions for ${slot.label}`}>
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoreVertical className="h-4 w-4" />}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setPreviewing(doc)}><FileText className="mr-2 h-4 w-4" /> View</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void download(doc.attachment_id, doc.original_name || "document.pdf")}><Download className="mr-2 h-4 w-4" /> Download</DropdownMenuItem>
                    {!readOnly && <>
                      <DropdownMenuItem onSelect={() => inputs.current[slot.key]?.click()}><Upload className="mr-2 h-4 w-4" /> Replace</DropdownMenuItem>
                      <DropdownMenuItem className="text-destructive" onSelect={() => setRemoving({ key: slot.key, doc, label: slot.label })}><Trash2 className="mr-2 h-4 w-4" /> Remove</DropdownMenuItem>
                    </>}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
        );
      })}

      {/* Both arrays are checked, not just `docs`. A response missing them —
          an older API, a proxy that mangled it — used to reach `.length` on
          undefined, and because this panel renders inside the operator page it
          took the whole record down with it. A documents panel failing should
          cost the documents panel. */}
      {docs && !docs.complete && Array.isArray(docs.missing) && Array.isArray(docs.required) && (
        <p className={cn("text-xs text-muted-foreground", compact && "operator-document-summary")}>
          {compact && <Info className="h-4 w-4" aria-hidden />}
          <span>
          {docs.missing.length} of {docs.required.length} still missing:{" "}
          {docs.missing.map((m) => m.label).join(", ")}.
          </span>
        </p>
      )}

      <AlertDialog open={removing !== null} onOpenChange={(open) => { if (!open && !busyKey) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the {removing?.label}?</AlertDialogTitle>
            <AlertDialogDescription>The file is deleted from the server. You would need to upload it again to restore it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={!!busyKey}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={!!busyKey} onClick={() => {
              if (!removing) return;
              void remove(removing.key, removing.doc.attachment_id);
              setRemoving(null);
            }}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {previewing && (
        <FilePreviewDialog
          open
          onOpenChange={(v) => { if (!v) setPreviewing(null); }}
          fetchBlobUrl={() => documentApi.operatorDocBlob(operatorId, previewing.attachment_id)}
          fileName={previewing.original_name ?? "document"}
          mimeType={previewing.mime_type}
          sizeBytes={previewing.size_bytes}
          title={previewing.label ?? previewing.original_name ?? "Document"}
        />
      )}
    </div>
  );
}

export default OperatorDocuments;
