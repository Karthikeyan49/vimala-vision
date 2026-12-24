import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, FileText, Loader2, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { FilePreviewDialog } from "@/components/FilePreviewDialog";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { documentApi } from "@/lib/api/mptv/documents";
import { documentSize, prepareEntityDocument } from "@/lib/entityDocumentFile";
import { cn } from "@/lib/utils";
import type { AttachedDocument, OperatorDocuments } from "@/types/mptv/documents";

export interface EntityDocumentSlot {
  key: string;
  label: string;
}

/**
 * File slots shown before an entity has an id.
 *
 * Uploading before create is impossible because attachments need entity_id, so
 * this holds the chosen files in the parent form. The parent posts them as soon
 * as create returns the id, making "add vehicle + file its papers" one flow.
 */
export function StagedEntityDocuments({ slots, staged, onChange }: {
  slots: EntityDocumentSlot[];
  staged: Record<string, File>;
  onChange: (next: Record<string, File>) => void;
}) {
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});

  const choose = async (slot: EntityDocumentSlot, file?: File) => {
    if (!file) return;
    const prepared = await prepareEntityDocument(slot.key, file);
    if ("error" in prepared) {
      toast.error(`${slot.label}: ${prepared.error}`);
      return;
    }
    onChange({ ...staged, [slot.key]: prepared.file });
  };

  return (
    <div className="space-y-3">
      {slots.map((slot) => {
        const file = staged[slot.key];
        return (
          <div key={slot.key} className={cn(
            "flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3",
            file ? "bg-card" : "border-dashed bg-muted/30",
          )}>
            <div className="min-w-0 flex items-center gap-3">
              <div className={cn("rounded-lg p-2", file ? "bg-emerald-50 dark:bg-emerald-500/10" : "bg-muted")}>
                {file
                  ? <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  : <FileText className="h-4 w-4 text-muted-foreground" />}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-card-foreground">{slot.label}</p>
                <p className="max-w-sm truncate text-xs text-muted-foreground">
                  {file ? `${file.name} · ${documentSize(file.size)} · uploads when saved` : "Choose a PDF or image · compressed on upload"}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <input
                ref={(el) => { inputs.current[slot.key] = el; }}
                type="file"
                className="hidden"
                accept="application/pdf,image/*,.pdf,.jpg,.jpeg,.png,.webp"
                data-document-category={slot.key}
                onChange={(event) => {
                  void choose(slot, event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
              <Button type="button" size="sm" variant="outline" onClick={() => inputs.current[slot.key]?.click()}>
                <Upload className="h-4 w-4" /> {file ? "Replace" : "Choose file"}
              </Button>
              {file && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${slot.label}`}
                  onClick={() => {
                    const next = { ...staged };
                    delete next[slot.key];
                    onChange(next);
                  }}
                >
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The documents filed against a record — one slot per thing, filled or empty.
 *
 * Vehicles need this for the insurance certificate and the RC book, employees
 * for Aadhaar and PAN, and `OperatorDocuments` has done it for operators for
 * versions. The server side is already one shared helper; this is its other
 * half, so a slot behaves the same wherever it appears.
 *
 * `OperatorDocuments` is deliberately left alone. Its KYC-specific create
 * staging includes a photograph and operator-only rules. Vehicle create uses
 * the small generic staging control above; saved vehicle and employee records
 * continue to use this server-backed panel.
 */
export function EntityDocumentsPanel({ entity, id, title, description, className, onDocsChange }: {
  entity: "vehicles" | "employees";
  id: number;
  title?: string;
  description?: string;
  className?: string;
  /**
   * Told whenever the filed documents are loaded, uploaded or removed, so the
   * page around the panel can react — a staff page shows the photograph in its
   * header and has to change it the moment a new one is filed here.
   */
  onDocsChange?: (docs: OperatorDocuments | null) => void;
}) {
  const [docs, setDocs]       = useState<OperatorDocuments | null>(null);
  // A ref, so a parent passing a fresh arrow each render cannot re-run the effect.
  const docsChanged = useRef(onDocsChange);
  docsChanged.current = onDocsChange;
  useEffect(() => { docsChanged.current?.(docs); }, [docs]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<AttachedDocument | null>(null);
  const [removing, setRemoving]     = useState<AttachedDocument | null>(null);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});

  const load = useCallback(async () => {
    try {
      const res = await documentApi.entityDocs(entity, id);
      setDocs(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load the documents");
    } finally {
      setLoading(false);
    }
  }, [entity, id]);

  useEffect(() => { setLoading(true); void load(); }, [load]);

  const upload = async (key: string, picked: File) => {
    setBusyKey(key);
    try {
      const prepared = await prepareEntityDocument(key, picked);
      if ("error" in prepared) {
        toast.error(prepared.error);
        return;
      }
      const res = await documentApi.uploadEntityDoc(entity, id, key, prepared.file);
      setDocs(res.data);
      toast.success("Filed");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload it");
    } finally {
      setBusyKey(null);
      // Cleared so choosing the SAME file again still fires a change event —
      // which is exactly what happens when somebody re-scans and re-uploads.
      const input = inputs.current[key];
      if (input) input.value = "";
    }
  };

  const remove = async (doc: AttachedDocument) => {
    setBusyKey(doc.category);
    try {
      const res = await documentApi.removeEntityDoc(entity, id, doc.attachment_id);
      setDocs(res.data);
      toast.success("Removed");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove it");
    } finally {
      setBusyKey(null);
      setRemoving(null);
    }
  };

  // Newest first from the server, so the first row for a slot is the current one.
  const byCategory = new Map<string, AttachedDocument>();
  for (const d of docs?.documents ?? []) {
    if (!byCategory.has(d.category)) byCategory.set(d.category, d);
  }

  const slots = [...(docs?.required ?? []), ...(docs?.optional ?? [])];

  return (
    <div className={cn("bg-card rounded-xl border shadow-sm", className)}>
      <div className="p-4 border-b">
        <h2 className="text-base font-semibold text-card-foreground">{title ?? "Documents"}</h2>
        {description && <p className="text-xs text-muted-foreground mt-0.5">{description}</p>}
      </div>

      <div className="p-4 space-y-3">
        {loading && Array.from({ length: 2 }).map((_, i) => (
          <Skeleton key={i} className="h-16 w-full rounded-lg" />
        ))}

        {!loading && slots.length === 0 && (
          <p className="text-sm text-muted-foreground">No document slots are configured.</p>
        )}

        {!loading && slots.map((slot) => {
          const filed = byCategory.get(slot.key);
          const busy  = busyKey === slot.key;
          return (
            <div key={slot.key}
                 className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
              <div className="min-w-0 flex items-center gap-3">
                <div className={cn("rounded-lg p-2",
                  filed ? "bg-emerald-50 dark:bg-emerald-500/10" : "bg-muted")}>
                  {filed
                    ? <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    : <FileText className="h-4 w-4 text-muted-foreground" />}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-card-foreground">{slot.label}</p>
                  <p className="text-xs text-muted-foreground truncate">
                    {filed
                      ? filed.original_name ?? "On file"
                      /* Said, rather than left blank: an empty row reads as
                         "not applicable" when it means "nobody has filed it". */
                      : "Nothing filed yet"}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {filed && (
                  <Button size="sm" variant="outline" onClick={() => setPreviewing(filed)}>
                    View
                  </Button>
                )}
                <input
                  ref={(el) => { inputs.current[slot.key] = el; }}
                  type="file" className="hidden"
                  accept="application/pdf,image/*,.pdf,.jpg,.jpeg,.png,.webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void upload(slot.key, file);
                  }}
                />
                <Button size="sm" variant={filed ? "ghost" : "outline"} disabled={busy}
                        onClick={() => inputs.current[slot.key]?.click()}>
                  {busy
                    ? <><Loader2 className="h-4 w-4 animate-spin" /> Uploading…</>
                    : <><Upload className="h-4 w-4" /> {filed ? "Replace" : "Upload"}</>}
                </Button>
                {filed && (
                  <Button size="sm" variant="ghost" disabled={busy}
                          aria-label={`Remove ${slot.label}`}
                          onClick={() => setRemoving(filed)}>
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                )}
              </div>
            </div>
          );
        })}

        {/* Both arrays are checked, not just `docs` — a response missing them
            would otherwise reach `.length` on undefined and take the whole
            page down with it. */}
        {docs && !docs.complete && Array.isArray(docs.missing) && Array.isArray(docs.required) && (
          <p className="text-xs text-muted-foreground">
            {docs.missing.length} of {docs.required.length} still missing:{" "}
            {docs.missing.map((m) => m.label).join(", ")}.
          </p>
        )}
      </div>

      {previewing && (
        <FilePreviewDialog
          open
          onOpenChange={(v) => { if (!v) setPreviewing(null); }}
          fileName={previewing.original_name ?? previewing.label}
          mimeType={previewing.mime_type ?? undefined}
          sizeBytes={previewing.size_bytes ?? undefined}
          fetchBlobUrl={() => documentApi.entityDocBlob(entity, id, previewing.attachment_id)}
        />
      )}

      <ConfirmDeleteDialog
        open={!!removing}
        onOpenChange={(v) => { if (!v) setRemoving(null); }}
        title={`Remove ${removing?.label ?? "this document"}?`}
        description="The file is deleted. It can be uploaded again."
        onConfirm={() => { if (removing) void remove(removing); }}
      />
    </div>
  );
}

export default EntityDocumentsPanel;
