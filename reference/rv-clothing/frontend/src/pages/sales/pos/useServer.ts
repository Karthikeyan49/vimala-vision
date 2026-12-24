import { useCallback, useEffect, useRef, useState } from "react";
import { useOnline } from "@/hooks/useOnline";
import { api } from "@/lib/api/admin";
import { isApiError } from "@/lib/api/errors";

/** Asked every half minute while it answers, sooner while it does not; no answer in this time counts as none. */
const EVERY = 30_000, AGAIN = 10_000, WAIT = 8_000;
const silent = (e: unknown) => !isApiError(e) || e.isNetworkError || e.status === 502 || e.status === 504;

/**
 * Can this counter reach the server? The browser only knows whether a cable or Wi-Fi is there, so a page opened with the
 * internet off, or on stall Wi-Fi with nothing behind it, called itself online. The server itself is asked instead.
 * `known` is false until its first answer.
 */
export function useServer(): { online: boolean; known: boolean; check: () => void } {
  const network = useOnline();
  const [reached, setReached] = useState<boolean | null>(null);
  const live = useRef(true), asking = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const check = useCallback(() => {
    if (!navigator.onLine || asking.current) return;
    asking.current = true;
    let timer = 0;
    void Promise.race([
      api.get("/health").then(() => true, (e) => !silent(e)),
      new Promise<boolean>((no) => { timer = window.setTimeout(() => no(false), WAIT); }),
    ]).then((ok) => { window.clearTimeout(timer); asking.current = false; if (live.current) setReached(ok); });
  }, []);
  // The network came back: believe it at once, so waiting bills go up, and ask.
  useEffect(() => { if (network) { setReached((r) => (r === false ? null : r)); check(); } }, [network, check]);
  useEffect(() => {
    if (!network) return;
    const t = window.setInterval(() => { if (reached === false || document.visibilityState !== "hidden") check(); }, reached === false ? AGAIN : EVERY);
    return () => window.clearInterval(t);
  }, [network, reached, check]);
  return { online: network && reached !== false, known: !network || reached !== null, check };
}
