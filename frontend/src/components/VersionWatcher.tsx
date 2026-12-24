import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { toast } from "sonner";
import { watchActivity } from "@/lib/activityRefresh";

/**
 * Picks up a new deploy in a tab that was left open across it.
 *
 * The service worker only reloads the page when sw.js itself changes, so an
 * ordinary deploy went unnoticed: a desk left open all week kept running last
 * week's screens against this week's server. This compares the bundle the tab
 * is running with the one index.html names now — while somebody is using the
 * app, at most every five minutes, and straight away on coming back to the
 * tab — says so once when they differ, and reloads at the next page change.
 * Never mid-form: the reload waits for a navigation, and UnsavedChangesGuard
 * already stops a navigation away from a half-filled form.
 */
const ENTRY = /\/assets\/index-[\w-]+\.js/;
const CHECK_GAP_MS = 5 * 60_000;

function runningEntry(): string | null {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]');
  return script?.src.match(ENTRY)?.[0] ?? null;
}

async function latestEntry(): Promise<string | null> {
  // A query string the service worker leaves to the network, and no-store so
  // the browser cache cannot answer with the page this tab already has.
  const res = await fetch(`/index.html?version-check=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) return null;
  return (await res.text()).match(ENTRY)?.[0] ?? null;
}

export function VersionWatcher() {
  const { pathname } = useLocation();
  const stale = useRef(false);
  const firstPath = useRef(pathname);

  useEffect(() => {
    const running = runningEntry();
    if (!running) return; // the dev server has no hashed entry to compare
    return watchActivity(async () => {
      if (stale.current) return;
      try {
        const latest = await latestEntry();
        if (latest && latest !== running) {
          stale.current = true;
          toast.info("A new version of the app is ready. It will load when you open the next page.");
        }
      } catch {
        // Offline or the server is busy: the next check tries again.
      }
    }, CHECK_GAP_MS);
  }, []);

  useEffect(() => {
    if (pathname === firstPath.current) return;
    firstPath.current = pathname;
    if (stale.current) window.location.reload();
  }, [pathname]);

  return null;
}
