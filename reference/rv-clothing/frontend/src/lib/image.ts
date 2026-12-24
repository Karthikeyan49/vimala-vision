/**
 * Shrink a camera photo before it is uploaded, and make its
 * list-sized thumbnail.
 *
 * A phone or tablet camera writes 4–12 MB per shot; the counter is often on a
 * shared connection. 1600px on the long edge is plenty for a customer, fabric
 * or sample photo looked at on a shop screen, and a ~320px JPEG is what every
 * list, search result and dashboard shows instead of the original.
 *
 * Every failure path returns the ORIGINAL file (or no thumbnail): a photo that
 * is larger than ideal still saves; a thrown error would not.
 */

const MAX_EDGE = 1600;
const QUALITY = 0.85;
/** Below this, re-encoding costs time and saves nothing worth having. */
const SKIP_UNDER_BYTES = 400 * 1024;

export interface CompressImageOptions {
  /** Longest edge in pixels after scaling. */
  maxEdge?: number;
  /** JPEG quality, 0-1. */
  quality?: number;
  /** Files below this are passed through untouched. */
  skipUnderBytes?: number;
  /**
   * Keep lowering quality, then size, until the photo is at most this many bytes.
   * When nothing reaches it, the smallest attempt is kept.
   */
  targetBytes?: number;
}

/** Tried in order for `targetBytes`: each edge at each quality, largest first. */
const TARGET_EDGES = [1280, 1024, 800, 640, 480, 360];
const TARGET_QUALITIES = [0.8, 0.7, 0.6, 0.5, 0.4];

function canDraw(): boolean {
  return typeof createImageBitmap === "function" && typeof document !== "undefined";
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

function drawOnCanvas(bitmap: ImageBitmap, maxEdge: number): HTMLCanvasElement | null {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(bitmap, 0, 0, width, height);
  return canvas;
}

async function drawScaled(source: Blob, maxEdge: number, quality: number): Promise<Blob | null> {
  // `from-image` applies the EXIF rotation, so a portrait photo is not stored on its side.
  const bitmap = await createImageBitmap(source, { imageOrientation: "from-image" });
  try {
    const canvas = drawOnCanvas(bitmap, maxEdge);
    return canvas ? await toJpeg(canvas, quality) : null;
  } finally {
    bitmap.close?.();
  }
}

/** The first size/quality that fits `target`, or the smallest attempt. */
async function drawUnder(source: Blob, maxEdge: number, target: number): Promise<Blob | null> {
  const bitmap = await createImageBitmap(source, { imageOrientation: "from-image" });
  try {
    let smallest: Blob | null = null;
    for (const edge of TARGET_EDGES.filter((e) => e <= maxEdge)) {
      const canvas = drawOnCanvas(bitmap, edge);
      if (!canvas) return smallest;
      for (const quality of TARGET_QUALITIES) {
        const blob = await toJpeg(canvas, quality);
        if (!blob) continue;
        if (blob.size <= target) return blob;
        if (!smallest || blob.size < smallest.size) smallest = blob;
      }
    }
    return smallest;
  } finally {
    bitmap.close?.();
  }
}

export async function compressImage(file: File, options: CompressImageOptions = {}): Promise<File> {
  const maxEdge = options.maxEdge ?? MAX_EDGE;
  const quality = options.quality ?? QUALITY;
  const target = options.targetBytes;
  const skipUnder = options.skipUnderBytes ?? target ?? SKIP_UNDER_BYTES;

  if (!file.type.startsWith("image/")) return file;
  if (file.size <= skipUnder) return file;
  if (!canDraw()) return file;

  try {
    const blob = target ? await drawUnder(file, maxEdge, target) : await drawScaled(file, maxEdge, quality);
    // Bigger after re-encoding happens with small or already-optimised images.
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg", lastModified: Date.now() });
  } catch {
    return file;
  }
}

/**
 * A small JPEG preview (default 320px long edge), or null where the browser
 * cannot decode the image (e.g. HEIC on desktop Chrome) — the upload then goes
 * without one and lists fall back to the full variant.
 */
export async function makeThumbnail(file: Blob, maxEdge = 320, quality = 0.8): Promise<Blob | null> {
  if (!file.type.startsWith("image/")) return null;
  if (!canDraw()) return null;
  try {
    return await drawScaled(file, maxEdge, quality);
  } catch {
    return null;
  }
}

export default compressImage;
