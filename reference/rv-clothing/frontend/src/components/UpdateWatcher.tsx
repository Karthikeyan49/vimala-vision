import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { toast } from "sonner";
import { onUserActivity } from "@/lib/userActivity";

/** While the app is being used, it looks for a new release at most this often (never on a timer). */
const CHECK_MS = 5 * 60_000;

/** The hashed entry script this tab is running, e.g. /assets/index-Gc_Byiol.js (none in dev). */
function runningScript(): string | null {
  const s = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]');
  return s ? new URL(s.src, window.location.href).pathname : null;
}

/** The entry script the server hands out now (index.html is never cached). */
async function latestScript(): Promise<string | null> {
  const res = await fetch("/index.html", { cache: "no-store" });
  if (!res.ok) return null;
  const m = (await res.text()).match(/<script[^>]*type="module"[^>]*src="([^"]*\/assets\/[^"]+\.js)"/);
  return m ? new URL(m[1], window.location.href).pathname : null;
}

/**
 * A tab left open across a release keeps running the old screens against the new
 * server — permissions and pages can then disagree. This notices the new release
 * (when the app is used, at most every few minutes, and whenever the window
 * comes back into view), offers
 * Reload, and reloads by itself at the next page change, never in the middle of
 * a form (a half-filled form already blocks leaving the page).
 */
export function UpdateWatcher() {
  const location = useLocation();
  const [stale, setStale] = useState(false);
  const lastPath = useRef(location.pathname);

  useEffect(() => {
    const running = runningScript();
    if (!running) return;
    let alive = true;
    let last = Date.now();
    const check = async () => {
      last = Date.now();
      try {
        const latest = await latestScript();
        if (alive && latest && latest !== running) setStale(true);
      } catch {
        // Offline for a moment: try again at the next check.
      }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    const stopActivity = onUserActivity(() => { if (Date.now() - last >= CHECK_MS) void check(); });
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      stopActivity();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    if (!stale) return;
    toast("A new version of RV Clothing is ready", {
      description: "It loads by itself when you next change page.",
      duration: Infinity,
      action: { label: "Reload", onClick: () => window.location.reload() },
    });
  }, [stale]);

  useEffect(() => {
    if (stale && location.pathname !== lastPath.current) window.location.reload();
    lastPath.current = location.pathname;
  }, [location.pathname, stale]);

  return null;
}
