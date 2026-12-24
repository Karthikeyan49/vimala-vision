import { apiBlob, apiFetch, apiUpload } from "./client";
import { compressImage, makeThumbnail } from "@/lib/image";
import { forgetFile, loadFileUrl } from "@/lib/fileCache";
import type { ApiEnvelope, FileEntityType, FileKind, FileRow, FileVariant } from "@/types/common";

/**
 * Stored files — customer, fabric, sample and reference photos, documents and
 * supplier vouchers.
 *
 * Most screens use the components instead: <PhotoUploader>, <DocumentUploader>
 * and <FilePhoto>. Use these directly when a file must wait for a record that
 * does not exist yet (e.g. New Booking: `preparePhoto` on pick, `upload` after
 * the order is saved and has an id).
 */

export const PHOTO_MAX_EDGE = 1280;
/** Every photo is saved at 20 KB or less. */
export const PHOTO_TARGET_BYTES = 20 * 1024;
export const THUMB_EDGE = 320;

export interface PreparedPhoto {
  file: File;
  thumb: Blob | null;
}

/** Compress to 20 KB or less and make the ~320px thumbnail, in parallel. */
export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  const [compressed, thumb] = await Promise.all([
    compressImage(file, { maxEdge: PHOTO_MAX_EDGE, targetBytes: PHOTO_TARGET_BYTES }),
    makeThumbnail(file, THUMB_EDGE),
  ]);
  return { file: compressed, thumb };
}

export interface UploadFileParams {
  entityType: FileEntityType;
  entityId: number;
  kind: FileKind;
  file: File | Blob;
  /** Needed when `file` is a bare Blob. */
  fileName?: string;
  thumb?: Blob | null;
  caption?: string | null;
  onProgress?: (fraction: number) => void;
  /** One key per file, reused if that file's upload is retried. */
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** GET-cache prefixes to drop on success. Omit = clear all. */
  invalidates?: readonly string[];
}

export const filesApi = {
  /** One multipart request carrying the file and (optionally) its thumbnail. */
  upload: async (params: UploadFileParams): Promise<FileRow> => {
    const form = new FormData();
    const name = params.fileName ?? (params.file instanceof File ? params.file.name : "upload");
    form.append("file", params.file, name);
    if (params.thumb) form.append("thumb", params.thumb, "thumb.jpg");
    form.append("entity_type", params.entityType);
    form.append("entity_id", String(params.entityId));
    form.append("kind", params.kind);
    if (params.caption) form.append("caption", params.caption);
    const res = await apiUpload<ApiEnvelope<FileRow>>("/files", form, {
      onProgress: params.onProgress,
      idempotencyKey: params.idempotencyKey,
      signal: params.signal,
      invalidates: params.invalidates,
    });
    return res.data;
  },

  /** The files stored on one record (newest first). */
  list: async (entityType: FileEntityType, entityId: number): Promise<FileRow[]> =>
    (await apiFetch<ApiEnvelope<FileRow[]>>(`/files?entity_type=${entityType}&entity_id=${entityId}`, { skipCache: true })).data,

  remove: async (id: number, invalidates?: readonly string[]): Promise<void> => {
    await apiFetch<ApiEnvelope<null>>(`/files/${id}`, { method: "DELETE", invalidates });
    forgetFile(id);
  },

  /** A cached object URL — for <img>. Do NOT revoke it; the cache owns it. */
  cachedUrl: (id: number, variant: FileVariant = "thumb"): Promise<string> => loadFileUrl(id, variant),

  /**
   * The raw bytes, uncached — for FilePreviewDialog / downloads:
   *   fetchBlobUrl={() => filesApi.blob(id).then(URL.createObjectURL)}
   * (that dialog revokes the URL it is given when it closes).
   */
  blob: (id: number, variant: FileVariant = "full", signal?: AbortSignal): Promise<Blob> =>
    apiBlob(`/files/${id}?variant=${variant}`, { signal }),
};
