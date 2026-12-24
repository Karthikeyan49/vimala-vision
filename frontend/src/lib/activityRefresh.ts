/**
 * Refresh when somebody is using the screen, never on a bare timer.
 *
 * An open tab that nobody touches used to ask the server for its data every
 * 20–60 seconds, all day, from every desk and every technician's phone. Most of
 * those answers were never looked at. This runs `refresh` only:
 *
 *   on activity (pointer, key, wheel, touch, scroll) once `minGapMs` has passed
 *   straight away when the tab comes back into view, the window regains focus,
 *   or the device comes back online
 *
 * and never while the tab is hidden, while a dialog is open (a refresh there
 * resets what someone is typing), or while the previous refresh is still
 * running. An untouched tab therefore makes no calls at all.
 */

const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"] as const;

function dialogOpen(): boolean {
  return !!document.querySelector(
    '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
  );
}

export function watchActivity(
  refresh: () => void | Promise<void>,
  minGapMs: number,
): () => void {
  if (typeof document === "undefined") return () => {};

  let running = false;
  let stopped = false;
  // Counts from mount: the caller has just loaded, so the first activity
  // refresh is due one gap from now, not immediately.
  let last = Date.now();

  const run = async () => {
    if (stopped || running || document.visibilityState !== "visible" || dialogOpen()) return;
    running = true;
    last = Date.now();
    try {
      await refresh();
    } finally {
      running = false;
    }
  };

  const onActivity = () => {
    if (Date.now() - last >= minGapMs) void run();
  };
  const onReturn = () => {
    if (document.visibilityState === "visible") void run();
  };

  for (const e of ACTIVITY_EVENTS) {
    window.addEventListener(e, onActivity, { passive: true, capture: true });
  }
  document.addEventListener("visibilitychange", onReturn);
  window.addEventListener("focus", onReturn);
  window.addEventListener("online", onReturn);

  return () => {
    stopped = true;
    for (const e of ACTIVITY_EVENTS) {
      window.removeEventListener(e, onActivity, { capture: true });
    }
    document.removeEventListener("visibilitychange", onReturn);
    window.removeEventListener("focus", onReturn);
    window.removeEventListener("online", onReturn);
  };
}
