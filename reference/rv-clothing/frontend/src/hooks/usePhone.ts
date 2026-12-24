import { useSyncExternalStore } from "react";

/** Narrower than Tailwind's `sm`: a phone held upright. */
const PHONE = "(max-width: 639.98px)";

const query = () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(PHONE) : null);
const subscribe = (changed: () => void) => {
  const mql = query();
  mql?.addEventListener?.("change", changed);
  return () => mql?.removeEventListener?.("change", changed);
};

/** True on a phone-width screen; false where matchMedia is missing (tests), so the full layout is drawn. */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, () => query()?.matches ?? false, () => false);
}
