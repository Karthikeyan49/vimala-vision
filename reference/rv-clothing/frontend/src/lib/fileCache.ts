import { apiBlob } from "@/lib/api/client";
import { AUTH_EXPIRED_EVENT } from "@/lib/api/session";
import type { FileVariant } from "@/types/common";

/**
 * Object URLs for stored files, cached so a list re-render never refetches.
 *
 * Photos are private: they are fetched WITH the bearer token (`apiBlob`) and
 * shown from a `blob:` URL — a token is never put in an <img src>. Each blob
 * holds the image in memory, so the cache is bounded (LRU, 200 entries). An
 * entry a mounted <AuthImage> is showing is RETAINED and never evicted —
 * revoking a URL still on screen would blank the picture on the next layout.
 *
 * Cleared on sign-out and session expiry, and a fetch that was in flight when
 * that happened is discarded, so one person's photos never outlive their
 * session on a shared counter machine.
 */

const MAX_ENTRIES = 200;

interface Entry {
  url: string;
  refs: number;
}

/** Map order is recency: an entry is re-inserted each time it is used. */
const entries = new Map<string, Entry>();
const pending = new Map<string, Promise<string>>();
let generation = 0;

const keyOf = (id: number, variant: FileVariant) => `${id}:${variant}`;

function touch(key: string, entry: Entry): void {
  entries.delete(key);
  entries.set(key, entry);
}

function evict(protectKey: string): void {
  if (entries.size <= MAX_ENTRIES) return;
  for (const [key, entry] of entries) {
    if (entries.size <= MAX_ENTRIES) break;
    if (entry.refs > 0 || key === protectKey) continue;
    URL.revokeObjectURL(entry.url);
    entries.delete(key);
  }
}

/** The cached URL, if there is one. Synchronous, so a re-render paints at once. */
export function peekFileUrl(id: number, variant: FileVariant): string | null {
  const key = keyOf(id, variant);
  const entry = entries.get(key);
  if (!entry) return null;
  touch(key, entry);
  return entry.url;
}

/** The URL for a file, fetching it once however many components ask at the same time. */
export function loadFileUrl(id: number, variant: FileVariant): Promise<string> {
  const key = keyOf(id, variant);
  const cached = peekFileUrl(id, variant);
  if (cached) return Promise.resolve(cached);
  const inflight = pending.get(key);
  if (inflight) return inflight;

  const startedIn = generation;
  const promise = apiBlob(`/files/${id}?variant=${variant}`)
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      if (startedIn !== generation) {
        // Signed out while this was loading — hand it to nobody.
        URL.revokeObjectURL(url);
        throw new DOMException("The session ended", "AbortError");
      }
      entries.set(key, { url, refs: 0 });
      evict(key);
      return url;
    })
    .finally(() => {
      if (pending.get(key) === promise) pending.delete(key);
    });

  pending.set(key, promise);
  return promise;
}

/** Mark a URL as on screen. Call the returned function when it no longer is. */
export function retainFileUrl(id: number, variant: FileVariant): () => void {
  const entry = entries.get(keyOf(id, variant));
  if (!entry) return () => {};
  entry.refs += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.refs = Math.max(0, entry.refs - 1);
  };
}

/** Drop both variants of one file — after it is deleted or replaced. */
export function forgetFile(id: number): void {
  for (const variant of ["thumb", "full"] as const) {
    const key = keyOf(id, variant);
    const entry = entries.get(key);
    if (entry) {
      URL.revokeObjectURL(entry.url);
      entries.delete(key);
    }
  }
}

/** Revoke everything. Called on sign-in, sign-out and session expiry. */
export function clearFileCache(): void {
  generation += 1;
  for (const entry of entries.values()) URL.revokeObjectURL(entry.url);
  entries.clear();
  pending.clear();
}

if (typeof window !== "undefined") {
  window.addEventListener(AUTH_EXPIRED_EVENT, clearFileCache);
}
