import { useEffect, useRef } from "react";
import { watchActivity } from "@/lib/activityRefresh";

/**
 * Keep a screen current without the reader having to reload it.
 *
 * Refreshes when the screen is being used — at most once per `intervalMs` while
 * somebody moves, taps, types or scrolls — and straight away when the page
 * becomes visible again, the window takes focus again, or the device is back
 * online. See watchActivity for the rules.
 *
 * There is no bare timer any more. An installed PWA has its timers frozen in
 * the background anyway, and a tab nobody is looking at should not be asking
 * the server for anything. Coming back to the app is the refresh, which is what
 * people actually do; `focus` as well as `visibilitychange` because Android
 * does not reliably send both, and `online` because a field technician's day
 * has dead zones in it.
 *
 * The callback is held in a ref so callers can pass an inline arrow without
 * wrapping it in useCallback and without re-subscribing on every render.
 */
export function useAutoRefresh(refresh: () => void | Promise<void>, intervalMs = 15_000): void {
  const latest = useRef(refresh);
  latest.current = refresh;

  useEffect(() => watchActivity(() => latest.current(), intervalMs), [intervalMs]);
}

export default useAutoRefresh;
