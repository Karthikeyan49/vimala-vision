import { compressImage } from "@/lib/image";

/**
 * What may be filed against a vehicle or a staff member, and how a picture is
 * prepared for it — shared by the staged slots, the saved Documents panel and
 * the photograph in a staff header, so all three decide the same way.
 */

const STAGED_DOCUMENT_MAX_BYTES = 25 * 1024 * 1024;
/** A camera original is shrunk in the browser, so this only stops something absurd. */
const IMAGE_SOURCE_MAX_BYTES = 80 * 1024 * 1024;
/** FileStore's ceiling for a stored image — checked AFTER shrinking. */
const IMAGE_STORED_MAX_BYTES = 8 * 1024 * 1024;

const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp"];
/**
 * Slots that hold a picture of a person rather than a scanned paper. A portrait
 * is looked at, so it is shrunk less than a scan that is only ever read.
 */
const PHOTO_SLOTS = new Set(["employee_photo"]);
const PHOTO_COMPRESSION = { maxEdge: 1600, quality: 0.9 };
const SCAN_COMPRESSION = { maxEdge: 2400, quality: 0.85 };

export function documentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Check a chosen file and shrink it if it is a picture — the one place both the
 * staged and the saved slots decide what is allowed.
 *
 * Judged by extension first. The browser's MIME type is whatever the file
 * picker felt like: some Android galleries report `image/jpg`, which is not a
 * real type and was refused as "not a JPG"; a file with no type at all is
 * normal. The type is only used to turn away what is plainly not a document.
 *
 * Pictures are shrunk HERE, as operators' always have been. This panel used to
 * post the camera original and rely on the server to cope — and a modern phone
 * writes 4–12 MB a shot, sometimes far more, which was either refused outright
 * (the old 25 MB wall) or died in transit on a weak signal. A 1600 px photo is
 * a few hundred KB, which is what a profile picture needs.
 */
export async function prepareEntityDocument(
  slotKey: string,
  file: File,
): Promise<{ file: File } | { error: string }> {
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  const isPdf = extension === "pdf";
  const isImage = IMAGE_EXTENSIONS.includes(extension);
  const typeIsPlausible = file.type === "" || file.type === "application/pdf" || file.type.startsWith("image/");
  if ((!isPdf && !isImage) || !typeIsPlausible) {
    return { error: "Choose a PDF, JPG, PNG or WebP file. An iPhone HEIC photo has to be saved as a JPG first." };
  }

  if (isPdf) {
    if (file.size > STAGED_DOCUMENT_MAX_BYTES) return { error: "The PDF is larger than 25 MB" };
    return { file };
  }

  if (file.size > IMAGE_SOURCE_MAX_BYTES) return { error: "That image is larger than 80 MB" };
  const shrunk = await compressImage(file, PHOTO_SLOTS.has(slotKey) ? PHOTO_COMPRESSION : SCAN_COMPRESSION);
  if (shrunk.size > IMAGE_STORED_MAX_BYTES) {
    return { error: `That image is still ${documentSize(shrunk.size)} after shrinking — the limit is 8 MB. Try a smaller one.` };
  }
  return { file: shrunk };
}
