import { useEffect, useRef } from "react";

/**
 * Telling other screens that something they show has changed.
 *
 * ## The problem this solves
 *
 * `apiFetch` already clears its GET cache on any write, so the *next* fetch is
 * fresh. That is not enough on its own: a page that is already mounted does not
 * re-fetch just because a cache emptied. Receive a goods receipt on one screen
 * and the Payables tab sitting behind it keeps showing yesterday's total until
 * something makes it load again.
 *
 * Stock, payables and ledgers move together. Any page showing one of them has
 * to be told when another writes.
 *
 * ## Contract
 *
 * A write publishes the *subjects it affected*, not the page it came from:
 *
 * ```ts
 * await purchaseApi.receive(id);
 * publishDataChange("inventory", "purchases", "payables");
 * ```
 *
 * A page subscribes to the subjects it displays:
 *
 * ```ts
 * useDataRefresh(["inventory", "stock"], load);
 * ```
 *
 * Naming subjects rather than routes is what keeps this from turning into a
 * web of page-to-page wiring: a new page that shows stock subscribes to
 * "stock" and every existing writer already reaches it, with no writer edited.
 *
 * In-process only, and deliberately so. This is not a cross-tab sync channel:
 * another tab gets fresh data from the cleared cache on its next fetch.
 */

export type DataSubject = string;

type Handler = (subject: DataSubject) => void;

/** Maps a subject to the handlers watching it. */
const subscribers = new Map<DataSubject, Set<Handler>>();

/**
 * Announce that one or more subjects changed.
 *
 * Call it AFTER the write resolves, never optimistically before. A listener
 * that reloads while the write is still in flight races the server and can
 * paint the pre-write value back over a correct one.
 */
export function publishDataChange(...subjects: DataSubject[]): void {
  // Fire each handler once even if it watches several of the published
  // subjects: a page subscribed to both "stock" and "inventory" wants one
  // reload, not two concurrent ones fighting over the same setState.
  const seen = new Set<Handler>();
  for (const subject of subjects) {
    const set = subscribers.get(subject);
    if (!set) continue;
    for (const handler of set) {
      if (seen.has(handler)) continue;
      seen.add(handler);
      try {
        handler(subject);
      } catch {
        // One page's failed reload must not stop the others being told.
      }
    }
  }
}

/**
 * Re-run `onChange` when any of `subjects` is published.
 *
 * The callback is held in a ref, so a caller passing an inline arrow, which is
 * every caller, does not resubscribe on every render.
 */
export function useDataRefresh(
  subjects: DataSubject | DataSubject[],
  onChange: () => void,
): void {
  const cb = useRef(onChange);
  cb.current = onChange;

  // Subjects are almost always an inline array literal, so a new identity each
  // render. Keying the effect on the joined string resubscribes when the
  // subjects genuinely change and not merely when the array is rebuilt.
  const list = Array.isArray(subjects) ? subjects : [subjects];
  const key = list.join(" ");

  useEffect(() => {
    const handler: Handler = () => cb.current();
    const names = key.split(" ").filter(Boolean);

    for (const name of names) {
      let set = subscribers.get(name);
      if (!set) {
        set = new Set();
        subscribers.set(name, set);
      }
      set.add(handler);
    }

    return () => {
      for (const name of names) {
        const set = subscribers.get(name);
        if (!set) continue;
        set.delete(handler);
        // Drop the empty Set so the map does not accumulate a key for every
        // subject any page has ever watched.
        if (set.size === 0) subscribers.delete(name);
      }
    };
  }, [key]);
}
