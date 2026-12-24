import { ticketApi } from "@/lib/api/mptv/tickets";
import { apiFetch } from "@/lib/api/client";
import { watchActivity } from "@/lib/activityRefresh";
import type { Ticket } from "@/types/mptv/tickets";

/**
 * "Tell the technician when a job lands on them."
 *
 * WHAT THIS DOES AND DOES NOT DO
 *
 * Two mechanisms, and only one of them survives a locked phone:
 *
 *   Web Push       the browser's push service holds a delivery for a device
 *                  that is asleep, closed, or evicted from memory, and wakes
 *                  the service worker to show it. This is the ONLY thing that
 *                  reaches a technician whose app is not running.
 *   the poll below foreground only. A backgrounded PWA has its timers clamped
 *                  and an installed one is usually frozen outright, so this can
 *                  never be the answer on its own. It is kept because it makes
 *                  a job that lands while the technician is looking at the app
 *                  appear immediately, and because it still works on a device
 *                  where push is unavailable.
 *
 * WHY THE STATUS PLUMBING EXISTS
 *
 * Every link in the push chain fails silently and identically: no VAPID keys on
 * the server, an app shell with no Push API (a plain WebView wrapper has none),
 * an http:// address, or a subscription minted against a key that has since
 * changed. Each one ends with a technician who is told nothing and an app that
 * looks fine — which is exactly how "notifications don't work" gets reported
 * months after it stopped. So this module reports what it actually managed to
 * do, and the portal shows that instead of implying background alerts are on.
 *
 * The seen-list lives in localStorage so a reload does not re-announce jobs the
 * technician has already been told about.
 */

const SEEN_KEY = "mptv_tech_seen_jobs";
/** Endpoints we have already fired a one-off "it works" push at. */
const TESTED_KEY = "mptv_push_tested_endpoint";

/**
 * Shared with the service worker (public/sw.js), which reads and writes the
 * same Cache Storage row. It is how the worker learns which application server
 * key to re-subscribe with when no page is open, and how it hands a renewed
 * subscription back to a page that can upload it.
 */
const STATE_CACHE = "mptv-push-state";
const STATE_URL = "/__mptv-push-state";

/*
 * The least time between two checks while the technician is using the app.
 * There is no bare timer: a backgrounded or untouched portal makes no calls,
 * Web Push covers the phone in the pocket, and coming back to the app checks
 * straight away (see watchActivity).
 */
const POLL_MS = 25_000;

/** navigator.serviceWorker.ready never rejects; it just never settles. */
const SW_READY_TIMEOUT_MS = 10_000;

type WebPushConfig = {
  data?: { enabled?: boolean; public_key?: string | null };
};

type SwState = { serverKey?: string; pending?: PushSubscriptionJSON };

/**
 * Where background delivery actually got to.
 *
 *   active       the server holds a live subscription for this handset
 *   unsupported  this app shell has no Push API — a WebView wrapper, or a
 *                browser that does not implement it
 *   insecure     not an https:// origin, so no service worker and no push
 *   denied       the technician has not granted notifications
 *   server-off   the API has no VAPID key pair configured
 *   error        something else failed; `detail` says what
 */
export type PushState =
  | "checking" | "active" | "unsupported" | "insecure" | "denied" | "server-off" | "error";

export type PushStatus = { state: PushState; detail: string };

let status: PushStatus = { state: "checking", detail: "" };
const watchers = new Set<(s: PushStatus) => void>();

function setStatus(state: PushState, detail = ""): PushStatus {
  status = { state, detail };
  watchers.forEach((fn) => {
    try { fn(status); } catch { /* one bad listener must not stop the rest */ }
  });
  return status;
}

export function getPushStatus(): PushStatus {
  return status;
}

/** Watch background-delivery status. Fires immediately with the current value. */
export function onPushStatus(fn: (s: PushStatus) => void): () => void {
  watchers.add(fn);
  fn(status);
  return () => { watchers.delete(fn); };
}

// ── base64url ────────────────────────────────────────────────────────────────

/*
 * No `: Uint8Array` return annotation on purpose.
 *
 * That annotation widens the buffer to ArrayBufferLike, and `BufferSource` — the
 * type `applicationServerKey` wants — does not accept a SharedArrayBuffer-backed
 * view. Letting the inference stand keeps the concrete ArrayBuffer-backed type,
 * which is what Uint8Array.from actually returns.
 */
function base64UrlToUint8Array(value: string) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/")
    + "=".repeat((4 - value.length % 4) % 4);
  const raw = atob(padded);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function base64UrlFromBuffer(buffer: ArrayBuffer): string {
  let binary = "";
  new Uint8Array(buffer).forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * The application server key a subscription was minted against.
 *
 * A subscription is bound to ONE key for life. Reusing one created against a
 * previous VAPID key produces an endpoint the push service refuses forever,
 * with no error visible anywhere in the app — so this is what tells us to throw
 * it away and subscribe again. Firefox has historically returned null here; a
 * null means "cannot tell", and we leave the subscription alone rather than
 * churning it on every load.
 */
function subscriptionKey(subscription: PushSubscription): string | null {
  const raw = subscription.options?.applicationServerKey;
  if (!raw) return null;
  try {
    return base64UrlFromBuffer(raw);
  } catch {
    return null;
  }
}

// ── state shared with the service worker ─────────────────────────────────────

async function readSwState(): Promise<SwState> {
  try {
    if (typeof caches === "undefined") return {};
    const cache = await caches.open(STATE_CACHE);
    const stored = await cache.match(STATE_URL);
    return stored ? ((await stored.json()) as SwState) : {};
  } catch {
    return {};
  }
}

async function putSwState(next: SwState): Promise<void> {
  try {
    if (typeof caches === "undefined") return;
    const cache = await caches.open(STATE_CACHE);
    await cache.put(STATE_URL, new Response(JSON.stringify(next), {
      headers: { "Content-Type": "application/json" },
    }));
  } catch { /* storage denied — push still works, only the self-heal is lost */ }
}

async function writeSwState(patch: SwState): Promise<void> {
  await putSwState({ ...(await readSwState()), ...patch });
}

async function clearPendingSubscription(): Promise<void> {
  const { pending: _pending, ...rest } = await readSwState();
  await putSwState(rest);
}

/** `ready` never rejects — it simply never settles if registration failed. */
function serviceWorkerReady(): Promise<ServiceWorkerRegistration | null> {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => { window.setTimeout(() => resolve(null), SW_READY_TIMEOUT_MS); }),
  ]);
}

async function uploadSubscription(json: PushSubscriptionJSON): Promise<void> {
  await apiFetch("/admin/web-push/subscriptions", {
    method: "POST",
    body: JSON.stringify(json),
  });
}

/**
 * Fire exactly one "it works" push the first time a handset registers.
 *
 * Nothing else can prove the chain to the person who has to trust it. The
 * server can only ever report that the push service ACCEPTED the message;
 * whether it reached the phone is between the push service and the handset. The
 * technician seeing it land is the confirmation, and they get it once, at the
 * moment they turn notifications on, instead of discovering months later that
 * it never worked.
 */
async function sendSelfTest(endpoint: string): Promise<void> {
  try {
    if (localStorage.getItem(TESTED_KEY) === endpoint) return;
    await apiFetch("/admin/web-push/test", { method: "POST", body: "{}" });
    localStorage.setItem(TESTED_KEY, endpoint);
  } catch { /* the subscription is registered; the test is a courtesy */ }
}

/** Register this handset with the API once notifications are allowed. */
async function enableBackgroundPush(): Promise<PushStatus> {
  if (typeof window === "undefined") return setStatus("unsupported", "No browser environment.");

  if (!window.isSecureContext) {
    return setStatus(
      "insecure",
      "Open the portal on its https:// address — browsers refuse background notifications over an insecure connection.",
    );
  }
  if (!("serviceWorker" in navigator)) {
    return setStatus("unsupported", "This app cannot run a background worker, so it cannot be reached while closed.");
  }
  if (!("PushManager" in window)) {
    // A plain Android WebView wrapper lands here: it runs service workers but
    // has no Push API at all. The portal has to be installed from Chrome, or
    // wrapped as a Trusted Web Activity, for a closed app to be reachable.
    return setStatus(
      "unsupported",
      "This app build cannot receive notifications while it is closed. Open the portal in Chrome and use “Add to Home screen”.",
    );
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") {
    return setStatus("denied", "Notifications are not allowed for this app yet.");
  }

  let publicKey: string | null = null;
  try {
    const config = await apiFetch<WebPushConfig>("/admin/web-push/public-key", { skipCache: true });
    publicKey = config.data?.enabled ? (config.data.public_key ?? null) : null;
  } catch (err) {
    return setStatus("error", err instanceof Error ? err.message : "Could not reach the server.");
  }
  if (!publicKey) {
    return setStatus(
      "server-off",
      "The server has no notification keys configured, so nothing can be delivered while the app is closed.",
    );
  }

  const registration = await serviceWorkerReady();
  if (!registration) {
    return setStatus("error", "The background worker did not start on this device.");
  }

  // Hand the key to the worker: pushsubscriptionchange can fire with no page
  // open, and re-subscribing needs this exact key.
  await writeSwState({ serverKey: publicKey });
  (registration.active ?? navigator.serviceWorker.controller)
    ?.postMessage({ type: "PUSH_SERVER_KEY", key: publicKey });

  const applicationServerKey = base64UrlToUint8Array(publicKey);
  let subscription: PushSubscription;
  let isNew = false;

  try {
    let existing = await registration.pushManager.getSubscription();

    // Bound to a key we no longer sign with: unusable, and it never fails
    // loudly. Drop it and mint one against the current key.
    const bound = existing ? subscriptionKey(existing) : null;
    if (existing && bound !== null && bound !== publicKey) {
      await existing.unsubscribe().catch(() => false);
      existing = null;
    }

    if (existing) {
      subscription = existing;
    } else {
      try {
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      } catch (err) {
        // InvalidStateError: a subscription with a DIFFERENT key already exists
        // and getSubscription() did not hand it to us. One forced retry.
        const stale = await registration.pushManager.getSubscription();
        if (!stale) throw err;
        await stale.unsubscribe().catch(() => false);
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      }
      isNew = true;
    }
  } catch (err) {
    return setStatus("error", err instanceof Error ? err.message : "The browser refused to create a push subscription.");
  }

  try {
    await uploadSubscription(subscription.toJSON());

    // A subscription the worker renewed while no page was open. Almost always
    // the same one we just uploaded; upload it too when it is not.
    const pending = (await readSwState()).pending;
    if (pending?.endpoint && pending.endpoint !== subscription.endpoint) {
      await uploadSubscription(pending);
    }
    await clearPendingSubscription();
  } catch (err) {
    return setStatus("error", err instanceof Error ? err.message : "The server would not store this device.");
  }

  const result = setStatus("active", "");
  if (isNew) void sendSelfTest(subscription.endpoint);
  return result;
}

/** Re-run registration — used by the portal's "try again" and by the worker's nudge. */
export async function refreshBackgroundPush(): Promise<PushStatus> {
  try {
    return await enableBackgroundPush();
  } catch (err) {
    return setStatus("error", err instanceof Error ? err.message : "Could not enable background notifications.");
  }
}

/** Remove a shared handset from the signed-in technician before logout. */
export async function disableBackgroundPush(): Promise<void> {
  setStatus("checking", "");
  try { localStorage.removeItem(TESTED_KEY); } catch { /* storage unavailable */ }
  // The worker must not renew a subscription on behalf of somebody who has
  // signed out — a field handset gets passed around.
  await putSwState({});

  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;

  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;

  try {
    await apiFetch("/admin/web-push/subscriptions", {
      method: "DELETE",
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
  } finally {
    await subscription.unsubscribe().catch(() => false);
  }
}

function readSeen(): Set<number> {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    return new Set<number>(raw ? (JSON.parse(raw) as number[]) : []);
  } catch {
    // A private window, or storage disabled. Announcing a job twice is a far
    // smaller problem than crashing the portal, so carry on with nothing.
    return new Set<number>();
  }
}

function writeSeen(ids: Set<number>): void {
  try {
    // Keep the list bounded; a technician's history is not interesting once the
    // job is long gone.
    localStorage.setItem(SEEN_KEY, JSON.stringify([...ids].slice(-200)));
  } catch { /* storage unavailable — see readSeen */ }
}

async function show(title: string, body: string, url: string): Promise<void> {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const reg = await navigator.serviceWorker?.getRegistration();
  const options: NotificationOptions = {
    body,
    icon: "/app-icons/icon-192.png",
    badge: "/app-icons/icon-192.png",
    tag: url,               // one notification per job, not a pile of duplicates
    data: { url },
  };
  // Through the service worker when there is one: that is what survives the tab
  // being backgrounded, and it is what the notificationclick handler listens to.
  if (reg) await reg.showNotification(title, options);
  else new Notification(title, options);
}

/** Ask once, and only when the technician is already inside the portal. */
export async function askNotificationPermission(): Promise<void> {
  if (typeof Notification === "undefined") {
    setStatus("unsupported", "This app has no notification support.");
    return;
  }
  if (Notification.permission === "default") {
    try { await Notification.requestPermission(); } catch { /* user dismissed */ }
  }
  if (Notification.permission === "granted") {
    await refreshBackgroundPush();
  } else {
    setStatus("denied", "Notifications are blocked for this app.");
  }
}

/**
 * Poll for jobs newly assigned to this technician and announce them.
 * Returns a stop function.
 */
export function startJobWatch(): () => void {
  let stopped = false;
  const seen = readSeen();
  /*
   * Prime only on the FIRST ever run, not on every app open.
   *
   * The priming pass exists so opening the portal does not fire a notification
   * for every job already on the list. But it was re-running on each launch,
   * and because it swallows whatever it finds, a job assigned while the app was
   * closed was recorded as "seen" and never announced — exactly the case the
   * notification is for. A stored history means we already know what is old, so
   * anything new is genuinely new.
   */
  let primed = seen.size > 0;

  /*
   * Re-register this handset on every portal load.
   *
   * It costs one request and it is what heals the three ways a subscription
   * quietly dies: the browser rotating it, a device that granted notifications
   * before Web Push existed here, and a VAPID key change on the server. It also
   * sets the status the portal shows, so "background alerts are off" is a
   * measured fact rather than an assumption.
   */
  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    void refreshBackgroundPush();
  } else if (typeof Notification !== "undefined" && Notification.permission === "denied") {
    setStatus("denied", "Notifications are blocked for this app.");
  }

  /*
   * The worker fires pushsubscriptionchange whether or not a page is open, but
   * it cannot upload the renewed subscription itself — that needs the
   * technician's bearer token, which deliberately does not live in the worker.
   * When a page IS open, this closes the gap immediately rather than waiting
   * for the next launch.
   */
  const onSwMessage = (event: MessageEvent) => {
    if (stopped) return;
    const data = event.data as { type?: string } | null;
    if (data?.type === "PUSH_SUBSCRIPTION_CHANGED") void refreshBackgroundPush();
  };
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", onSwMessage);
  }

  const tick = async () => {
    if (stopped) return;
    try {
      // skipCache: this shares a cache key with the jobs list, and a 60s-old
      // answer cannot tell us a job arrived twenty seconds ago.
      const res = await ticketApi.list({ per_page: "all" }, { skipCache: true });
      const rows = (res.data ?? []) as Ticket[];
      const open = rows.filter((t) => t.status !== "resolved" && t.status !== "closed");

      // First pass only records what is already there. Without this, opening the
      // app would fire a notification for every job the technician already knows
      // about, which teaches them to ignore the notifications.
      if (!primed) {
        open.forEach((t) => seen.add(t.id));
        writeSeen(seen);
        primed = true;
        return;
      }

      const fresh = open.filter((t) => !seen.has(t.id));
      for (const t of fresh) {
        seen.add(t.id);
        await show(
          "New job assigned",
          `${t.ticket_number} — ${t.title}${t.hub_name ? ` · ${t.hub_name}` : ""}`,
          `/tech/jobs/${t.id}`,
        );
      }
      if (fresh.length) writeSeen(seen);
    } catch {
      // Offline, or the session lapsed. The next tick tries again; a failed poll
      // must never surface as an error to someone standing at a customer's door.
    }
  };

  void tick();

  /*
   * Coming back to the app is the check that matters on a phone: a job assigned
   * while the technician was in WhatsApp is announced as they open the app,
   * which is the moment they can act on it. While they use the app it checks
   * at most every POLL_MS; an untouched or hidden portal makes no calls.
   */
  const stopWatching = watchActivity(tick, POLL_MS);

  return () => {
    stopped = true;
    stopWatching();
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.removeEventListener("message", onSwMessage);
    }
  };
}
