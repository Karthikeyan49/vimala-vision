/**
 * Shrink a camera photo before it is uploaded.
 *
 * Two problems, one answer. A phone camera writes 4–12 MB per shot, and
 * FileStore caps an image at 8 MB — so the better the handset, the more likely
 * the completion photo is refused. And a technician standing at a customer's
 * door is usually on a poor signal, where the difference between 6 MB and
 * 300 KB is the difference between finishing the job and giving up on it.
 *
 * 1600px on the long edge is far more than enough for what the photo is for:
 * evidence that the work was done, looked at on an office screen. Nothing here
 * is zoomed into.
 *
 * Every failure path returns the ORIGINAL file. A photo that is larger than
 * ideal still finishes the job; a thrown error would not.
 */

const MAX_EDGE = 1600;
const QUALITY = 0.7;
/** Below this, re-encoding costs time and saves nothing worth having. */
const SKIP_UNDER_BYTES = 400 * 1024;

export interface CompressImageOptions {
  /** Longest edge in pixels after scaling. */
  maxEdge?: number;
  /**
   * JPEG quality, 0-1.
   *
   * 0.7 suits a proof-of-visit photo, which is only ever glanced at. Anything
   * a person is meant to LOOK at — a portrait on a profile — wants 0.9: still a
   * large saving over the camera original, with no artefacts the eye picks up.
   */
  quality?: number;
  /** Files below this are passed through untouched. */
  skipUnderBytes?: number;
}

export async function compressImage(file: File, options: CompressImageOptions = {}): Promise<File> {
  const maxEdge = options.maxEdge ?? MAX_EDGE;
  const quality = options.quality ?? QUALITY;
  const skipUnder = options.skipUnderBytes ?? SKIP_UNDER_BYTES;

  if (!file.type.startsWith("image/")) return file;
  if (file.size <= skipUnder) return file;
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return file;

  try {
    // `from-image` applies the EXIF rotation. Without it a photo taken in
    // portrait arrives on its side, which readers report as a broken upload.
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });

    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) { bitmap.close?.(); return file; }
    // JPEG has no transparency: a see-through PNG (a cropped screenshot) would
    // come out black where it was clear. Paper is white, so start from white.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", quality);
    });
    // Bigger after re-encoding happens with small or already-optimised images.
    // Keeping the original is simply the better file at that point.
    if (!blob || blob.size >= file.size) return file;

    const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg", lastModified: Date.now() });
  } catch {
    return file;
  }
}

export default compressImage;
