import { useCallback, useEffect, useState } from "react";
import { Download, FileText, Image as ImageIcon, Loader2, Paperclip, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { filesApi, preparePhoto } from "@/lib/api/files";
import { formatDate } from "@/lib/format";
import type { FileEntityType, FileKind, FileRow } from "@/types/common";

interface Props {
  entityType: FileEntityType;
  entityId: number;
  kind?: FileKind;
  accept?: string;
  /** Left out inside a section that is already called Files. */
  title?: string;
  compact?: boolean;
  refreshKey?: number;
  onChanged?: (rows: FileRow[]) => void;
}

/** Shared attachment viewer/uploader/downloader for procurement records (GA2-05 / GA2-07). */
export function AttachmentsPanel({
  entityType,
  entityId,
  kind = "document",
  accept = ".pdf,image/*",
  title,
  compact = false,
  refreshKey = 0,
  onChanged,
}: Props) {
  const { can } = useAuth();
  const [rows, setRows] = useState<FileRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await filesApi.list(entityType, entityId);
      setRows(list);
      onChanged?.(list);
      for (const f of list) {
        if (f.mime_type?.startsWith("image/")) {
          void filesApi.cachedUrl(f.id, "thumb").then((url) => {
            setThumbs((prev) => (prev[f.id] === url ? prev : { ...prev, [f.id]: url }));
          }).catch(() => undefined);
        }
      }
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [entityType, entityId, onChanged]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const onUpload = async (file: File) => {
    setUploading(true);
    try {
      const isImg = file.type.startsWith("image/");
      if (isImg) {
        const prepared = await preparePhoto(file);
        await filesApi.upload({ entityType, entityId, kind, file: prepared.file, thumb: prepared.thumb });
      } else {
        await filesApi.upload({ entityType, entityId, kind, file });
      }
      toast.success("Attachment uploaded");
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setUploading(false);
    }
  };

  const onDownload = async (f: FileRow) => {
    try {
      const blob = await filesApi.blob(f.id, "full");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = f.original_name || `file-${f.id}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const onDelete = async (f: FileRow) => {
    if (!(await confirmAction({ title: `Remove ${f.original_name}?`, body: "This attachment will be removed from the record.", confirmLabel: "Remove" }))) return;
    try {
      await filesApi.remove(f.id);
      toast.success("Attachment removed");
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className={compact ? "space-y-2" : "space-y-3"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {title ? `${title} ${rows.length > 0 ? `(${rows.length})` : ""}` : null}
        </p>
        {can("files.upload") && (
          <label className={`${buttonVariants({ variant: "outline", size: "sm" })} cursor-pointer`}>
            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Paperclip className="h-3.5 w-3.5" />}
            {uploading ? "Uploading…" : "Upload"}
            <input
              type="file"
              className="hidden"
              accept={accept}
              disabled={uploading}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void onUpload(file);
              }}
            />
          </label>
        )}
      </div>
      {loading ? (
        <p className="text-xs text-muted-foreground">Loading files…</p>
      ) : !rows.length ? (
        <p className="text-xs text-muted-foreground">No files yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((f) => {
            const isImg = f.mime_type?.startsWith("image/");
            const thumbUrl = thumbs[f.id];
            return (
              <li key={f.id} className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-xs">
                {isImg && thumbUrl ? (
                  <img src={thumbUrl} alt={f.original_name} className="h-9 w-9 shrink-0 rounded object-cover border" />
                ) : isImg ? (
                  <ImageIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                ) : (
                  <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-foreground" title={f.original_name}>{f.original_name}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {formatDate(f.created_at)}{f.size_bytes ? ` · ${Math.max(1, Math.round(f.size_bytes / 1024))} KB` : ""}
                  </p>
                </div>
                <Button type="button" size="sm" variant="ghost" className="h-7 px-2" title="Download" onClick={() => void onDownload(f)}>
                  <Download className="h-3.5 w-3.5" />
                </Button>
                {can("files.upload") && (
                  <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-destructive hover:text-destructive" title="Remove" onClick={() => void onDelete(f)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Tiny inline thumbnail for an RFQ sample swatch photo (GA2-07 / GA2-10). */
export function SamplePhotoThumb({ photoId, alt = "Sample swatch" }: { photoId?: number | null; alt?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!photoId) { setUrl(null); return; }
    let active = true;
    void filesApi.cachedUrl(photoId, "thumb").then((u) => { if (active) setUrl(u); }).catch(() => { if (active) setUrl(null); });
    return () => { active = false; };
  }, [photoId]);
  if (!photoId || !url) return null;
  return <img src={url} alt={alt} className="h-10 w-10 shrink-0 rounded border object-cover" />;
}
