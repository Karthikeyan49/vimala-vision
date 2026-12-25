import { api } from "@/lib/api/admin";
import { isApiError } from "@/lib/api/errors";
import { getAuthToken, newIdempotencyKey } from "@/lib/api/client";

/**
 * Finished jobs that still have to be sent. A job is written on the phone first and sent from there, so a lost
 * connection in the middle never loses a photo. Every part carries one key for its whole life: when an answer gets lost
 * and the part is sent again, the server gives the first answer back instead of saving twice (RequestKeys.php).
 */
export interface Parcel {
  id: string;
  /** Whose job it is: another person's login on the same phone never sends it. */
  who: string;
  ticketId: number;
  title: string;
  photos: { type: "issue" | "power"; file: Blob; name: string; key: string; sent: boolean }[];
  body: Record<string, unknown>;
  finishKey: string;
  createdAt: number;
  /** Why the server refused it. It stays until the person has seen it. */
  problem?: string;
}

export interface Shelf { all: () => Promise<Parcel[]>; put: (p: Parcel) => Promise<void>; del: (id: string) => Promise<void> }
export interface Post { photo: (p: Parcel, i: number) => Promise<void>; finish: (p: Parcel) => Promise<string> }
export type Sent = { id: string; ticketId: number; message: string };

/** The rules, apart from where the parcels lie and how they are sent, so they can be tested. */
export function createOutbox(shelf: Shelf, post: Post) {
  let running: Promise<Sent[]> | null = null;
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((f) => f());

  async function work(who: string): Promise<Sent[]> {
    const done: Sent[] = [];
    for (const p of (await shelf.all()).filter((x) => x.who === who && !x.problem).sort((a, b) => a.createdAt - b.createdAt)) {
      try {
        for (let i = 0; i < p.photos.length; i++) {
          if (p.photos[i].sent) continue;
          await post.photo(p, i);
          p.photos[i] = { ...p.photos[i], sent: true };
          await shelf.put(p);
        }
        const message = await post.finish(p);
        await shelf.del(p.id);
        done.push({ id: p.id, ticketId: p.ticketId, message });
      } catch (e) {
        // Refused: sending it again cannot help. No connection, a busy server or an ended login: later.
        if (isApiError(e) && e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status)) await shelf.put({ ...p, problem: e.message });
        else break;
      } finally { tell(); }
    }
    return done;
  }

  return {
    /** Written down first; nothing is sent by this. */
    add: async (p: Omit<Parcel, "id" | "createdAt" | "finishKey" | "photos"> & { photos: { type: "issue" | "power"; file: File }[] }) => {
      const parcel: Parcel = { ...p, id: newIdempotencyKey(), createdAt: Date.now(), finishKey: newIdempotencyKey(), photos: p.photos.map((x) => ({ type: x.type, file: x.file, name: x.file.name, key: newIdempotencyKey(), sent: false })) };
      await shelf.put(parcel); tell(); return parcel.id;
    },
    /** One at a time, however many screens ask for it. */
    send: (who: string) => (running ??= work(who).finally(() => { running = null; })),
    list: async (who: string) => (await shelf.all()).filter((x) => x.who === who),
    drop: async (id: string) => { await shelf.del(id); tell(); },
    subscribe: (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; },
  };
}

const DB = "vv-outbox";
const run = <T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => open.result.createObjectStore("parcels", { keyPath: "id" });
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const tx = open.result.transaction("parcels", mode); const req = work(tx.objectStore("parcels"));
    tx.oncomplete = () => { open.result.close(); resolve(req.result); };
    tx.onerror = tx.onabort = () => { open.result.close(); reject(tx.error); };
  };
});

export const outbox = createOutbox(
  { all: () => run("readonly", (s) => s.getAll() as IDBRequest<Parcel[]>), put: async (p) => { await run("readwrite", (s) => s.put(p)); }, del: async (id) => { await run("readwrite", (s) => s.delete(id)); } },
  {
    photo: async (p, i) => {
      const form = new FormData(); const x = p.photos[i];
      form.append("type", x.type); form.append("photo", new File([x.file], x.name || "photo.jpg", { type: x.file.type || "image/jpeg" }));
      await api.post(`/admin/tech/tickets/${p.ticketId}/photos`, form, { idempotencyKey: x.key });
    },
    finish: async (p) => (await api.post(`/admin/tech/tickets/${p.ticketId}/finish`, p.body, { idempotencyKey: p.finishKey })).message ?? "Sent",
  },
);

/** The person signed in on this phone. */
export function currentUser(): string {
  try { return String(JSON.parse(atob((getAuthToken() ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub ?? ""); } catch { return ""; }
}
