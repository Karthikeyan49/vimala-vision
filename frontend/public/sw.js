/* eslint-env serviceworker */
/* global self, caches, clients */

/**
 * Vimala Vision field-technician PWA service worker.
 *
 * The whole point of this file is to make the portal open at a customer's door
 * on a bad 2G signal. That is worth very little if it also means a technician is
 * stuck on last month's bundle, so the rules below are deliberately lopsided:
 * only things that CANNOT go stale are cached aggressively.
 *
 *   navigations   → network first, cached shell only when the network fails
 *   /assets/*     → cache first (Vite content-hashes these; a new build is a new
 *                   URL, so a cache hit is by definition the right file)
 *   icons, manifest → stale-while-revalidate (not hashed, so they must self-heal)
 *   everything else, and ANY authenticated API call → straight to the network,
 *                   never read from and never written to a cache
 *
 * Bump CACHE_VERSION whenever this file's caching rules change. Old caches are
 * deleted on activate, so a bump is also the escape hatch if a cache ever goes bad.
 */

/*
 * v3 — adds Web Push delivery for technician job assignments.
 * v4 — survives the push service rotating a subscription (pushsubscriptionchange).
 * v5 — makes tapping a notification actually open the job.
 *
 *      v4 handed the path to the open page with postMessage({type:"NAVIGATE"})
 *      and a comment saying techNotify listened for it. Nothing did, anywhere in
 *      the app — so a tap on a portal that was already open did nothing at all:
 *      no navigation, no error, nothing to notice. v5 keeps the in-place route
 *      (it is the right one) but waits for the page to acknowledge it, and falls
 *      back to a real navigation when nothing answers — which is the state every
 *      handset already in the field is in until it picks this worker up.
 *
 *      It also stops reusing an unrelated window, and refuses a payload whose
 *      url is not a /tech path.
 *
 * SHELL_CACHE holds one copy of index.html, and index.html is what names the
 * hashed bundle every other file resolves through. A worker that fell back to
 * that copy (a navigation slower than NAV_TIMEOUT_MS, or an installed PWA
 * resuming without navigating) served a build from before the daily-attendance
 * gate was removed — and because /assets/* is immutable, the old bundle it
 * named loaded perfectly from cache. Activating under a new version name drops
 * both old caches and re-precaches the current shell.
 *
 * Bumping this MUST be paired with bumping `/sw.js?v=N` in index.html. The two
 * are separate cache layers: this name evicts the CDN-independent Cache Storage
 * entries, the query string is what gets a new file past Cloudflare's edge.
 */
const CACHE_VERSION = "v13";
const SHELL_CACHE = `mptv-shell-${CACHE_VERSION}`;
const ASSET_CACHE = `mptv-assets-${CACHE_VERSION}`;

/**
 * Deliberately NOT versioned.
 *
 * This holds the push state — the application server key this device
 * subscribed with, and any subscription the browser handed us while no page was
 * open. Wiping it on a worker upgrade would lose exactly the thing that has to
 * outlive one: which key to re-subscribe with when the push service rotates.
 */
const STATE_CACHE = "mptv-push-state";
/** Synthetic key. Never fetched, never navigated to — a Cache Storage row. */
const STATE_URL = "/__mptv-push-state";

const OWNED_CACHES = [SHELL_CACHE, ASSET_CACHE, STATE_CACHE];

/** The offline shell. index.html is an SPA entry, so it is all any route needs. */
const SHELL_URL = "/index.html";
const PRECACHE = [
  SHELL_URL,
  "/manifest.webmanifest",
  "/app-icons/icon-192.png",
  "/app-icons/icon-512.png",
  "/app-icons/icon-maskable-192.png",
  "/app-icons/icon-maskable-512.png",
  "/app-icons/apple-touch-icon.png",
];

/** How long a navigation waits for the network before falling back to the shell. */
const NAV_TIMEOUT_MS = 4000;

/**
 * How long a notification tap waits for the open page to say it took the route.
 *
 * This is a postMessage to a page that is already focused and running, so the
 * reply is back within a frame or two when there is a listener at all. The only
 * thing this budget really buys is the case where there ISN'T one — an open
 * portal on a bundle older than this worker — and there the cost of waiting is
 * paid once, on a tap, before a full navigation takes over. Long enough not to
 * race a busy main thread, short enough not to feel like a hang.
 */
const NAV_ACK_TIMEOUT_MS = 400;

// ── Install ──────────────────────────────────────────────────────────────────

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // `cache: "reload"` bypasses the HTTP cache, so a deploy cannot precache
      // the previous index.html out of the browser's own cache.
      await Promise.all(
        PRECACHE.map(async (url) => {
          try {
            const res = await fetch(new Request(url, { cache: "reload" }));
            if (res.ok) await cache.put(url, res);
          } catch {
            // A missing shell entry must not fail the whole install — the worker
            // is still useful for everything else it handles.
          }
        }),
      );
      // Take over immediately rather than waiting for every tab to close. A
      // technician keeps the portal open all day; "waiting" would mean a fix
      // shipped on Monday reaches them on Friday.
      await self.skipWaiting();
    })(),
  );
});

// ── Activate ─────────────────────────────────────────────────────────────────

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n.startsWith("mptv-") && !OWNED_CACHES.includes(n))
          .map((n) => caches.delete(n)),
      );
      await self.clients.claim();
    })(),
  );
});

/** Explicit update path, for a page that wants to apply an update on demand. */
self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING" || event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }
  // The page hands us the VAPID public key it subscribed with, because a
  // pushsubscriptionchange can fire when no page is open to ask.
  if (event.data?.type === "PUSH_SERVER_KEY" && typeof event.data.key === "string") {
    event.waitUntil(writeState({ serverKey: event.data.key }));
  }
});

// ── Push state (survives worker upgrades) ────────────────────────────────────

async function readState() {
  try {
    const cache = await caches.open(STATE_CACHE);
    const stored = await cache.match(STATE_URL);
    return stored ? await stored.json() : {};
  } catch {
    // Storage denied (private mode, or the OS reclaimed it). Push still works
    // for as long as the current subscription lives; only the self-heal is lost.
    return {};
  }
}

async function writeState(patch) {
  try {
    const cache = await caches.open(STATE_CACHE);
    const next = { ...(await readState()), ...patch };
    await cache.put(
      STATE_URL,
      new Response(JSON.stringify(next), { headers: { "Content-Type": "application/json" } }),
    );
  } catch { /* see readState */ }
}

/** applicationServerKey has to be raw bytes, and the API sends it base64url. */
function base64UrlToBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/")
    + "=".repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

// ── Routing ──────────────────────────────────────────────────────────────────

/**
 * Anything that could carry or return a logged-in technician's data.
 *
 * Caching one of these would put another person's jobs on a shared handset, and
 * would let a stale reply look like a fresh one — the failure mode this worker
 * exists to avoid. They are never read from the cache and never written to it.
 */
function isPrivateRequest(request, url) {
  if (request.headers.has("Authorization")) return true;
  if (url.pathname.startsWith("/api/")) return true;
  if (url.pathname.includes("/admin/")) return true;
  return false;
}

/** Vite's dev-server plumbing. Caching it would break HMR for no benefit. */
function isDevRequest(url) {
  return url.pathname.startsWith("/@")
    || url.pathname.startsWith("/src/")
    || url.pathname.startsWith("/node_modules/")
    || url.searchParams.has("import")
    || url.searchParams.has("t");
}

/** Content-hashed build output: the URL changes whenever the bytes change. */
function isImmutableAsset(url) {
  return url.pathname.startsWith("/assets/");
}

/** Not hashed, so it must be allowed to change under the same URL. */
function isRevalidatingAsset(url) {
  return url.pathname.startsWith("/app-icons/")
    || url.pathname === "/manifest.webmanifest"
    || url.pathname === "/favicon.ico"
    || url.pathname === "/favicon.svg"
    || url.pathname === "/vimala-logo.png";
}

function isCacheable(response) {
  return !!response
    && response.status === 200
    && (response.type === "basic" || response.type === "default");
}

self.addEventListener("fetch", (event) => {
  const { request } = event;

  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // The API is a different origin in most deployments; either way it is left
  // entirely alone, along with fonts and any other third party.
  if (url.origin !== self.location.origin) return;
  if (isPrivateRequest(request, url)) return;
  if (isDevRequest(url)) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  if (isImmutableAsset(url)) {
    event.respondWith(cacheFirst(request, ASSET_CACHE));
    return;
  }

  if (isRevalidatingAsset(url)) {
    event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
    return;
  }

  // Everything else goes to the network untouched.
});

// ── Strategies ───────────────────────────────────────────────────────────────

/**
 * Network first, with the cached shell as the fallback.
 *
 * This is what stops a deploy from pinning anyone: every time the portal is
 * opened or reloaded, index.html comes from the server, so the hashed asset
 * URLs it points at are always the current build's. The cache is only ever
 * reached for when there is genuinely no network.
 */
async function networkFirstNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);

  try {
    const response = await withTimeout(fetch(request), NAV_TIMEOUT_MS);
    if (isCacheable(response)) {
      // Store under the shell key, not the requested URL: /tech/jobs/17 and
      // /tech/machines are the same SPA document, and keeping one copy means
      // the offline fallback works for routes never visited online.
      cache.put(SHELL_URL, response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    const cached = (await cache.match(request)) || (await cache.match(SHELL_URL));
    if (cached) return cached;
    return new Response(
      "<!doctype html><meta charset=utf-8><title>Offline</title>"
      + "<body style=\"font-family:system-ui;padding:2rem\">"
      + "<h1>No connection</h1><p>Open this again once you have signal.</p>",
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }
}

/** Safe only for URLs whose content can never change — i.e. hashed filenames. */
async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (isCacheable(response)) cache.put(request, response.clone()).catch(() => undefined);
  return response;
}

/** Serve what we have, then quietly replace it for next time. */
async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const network = fetch(request)
    .then((response) => {
      if (isCacheable(response)) cache.put(request, response.clone()).catch(() => undefined);
      return response;
    })
    .catch(() => null);

  if (cached) return cached;
  const response = await network;
  if (response) return response;
  return new Response("", { status: 504, statusText: "Offline" });
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err)   => { clearTimeout(timer); reject(err); },
    );
  });
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Notifications
 *
 * Tapping a "new job" notification should land on that job, not on a fresh copy
 * of the app. So an already-open window is focused and navigated; only if none
 * exists is a new one opened.
 *
 * A push event is delivered even when the PWA has no open page. Its payload is
 * encrypted by the API using the browser's subscription key, so only this
 * worker can read the job title and route.
 * ────────────────────────────────────────────────────────────────────────────*/
/**
 * The only kind of destination a notification is allowed to name.
 *
 * The previous check was `startsWith("/")`, which "//evil.example" passes — and
 * a browser resolves that as a protocol-relative URL, so openWindow() would
 * leave this origin entirely on a notification tap. The payload is written by
 * our own API, but it reaches this worker through a third party's push service,
 * so the shape of it is checked here as well as there. Anything that is not a
 * /tech path is not something this app has a screen for.
 */
function safeTechPath(value) {
  return typeof value === "string" && /^\/tech(\/|$)/.test(value) && !value.includes("\\")
    ? value
    : null;
}

/** Is this open window the technician portal on our own origin? */
function isPortalUrl(href) {
  try {
    const parsed = new URL(href);
    return parsed.origin === self.location.origin && /^\/tech(\/|$)/.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * Hand a route to the running app, and report whether it actually took it.
 *
 * The acknowledgement is not ceremony. postMessage into a page with no listener
 * for it fails silently — that is exactly how v4 shipped a notification tap that
 * did nothing — and every handset already in the field is running such a page
 * until it picks this worker up. A reply proves somebody is home; no reply
 * inside the budget means the caller must fall back to a real navigation.
 */
function postNavigate(client, url) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => finish(true);
      client.postMessage({ type: "NAVIGATE", url }, [channel.port2]);
      setTimeout(() => finish(false), NAV_ACK_TIMEOUT_MS);
    } catch {
      // Some engines refuse a transfer list on a WindowClient. Treat it exactly
      // as an unanswered message: the navigation fallback still gets there.
      finish(false);
    }
  });
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : "You have a new update." };
  }

  const target = safeTechPath(payload.url) || "/tech";
  const options = {
    body: typeof payload.body === "string" ? payload.body : "You have a new job assigned.",
    icon: "/app-icons/icon-192.png",
    badge: "/app-icons/icon-192.png",
    tag: typeof payload.tag === "string" ? payload.tag : "mptv-job",
    renotify: true,
    data: { url: target },
  };

  event.waitUntil(
    self.registration.showNotification(
      typeof payload.title === "string" ? payload.title : "Vimala Vision",
      options,
    ),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = safeTechPath(event.notification.data && event.notification.data.url) || "/tech";

  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });

    /*
     * ONLY a window already inside the technician portal is reused.
     *
     * v4 said this in a comment — "reusing a window sitting on the desktop ERP
     * would navigate somebody's other work away, and on a shared office machine
     * that is a real loss" — and then fell back to `|| wins[0]` and did exactly
     * that. Anything that is not the portal now gets its own window instead of
     * having its page taken.
     */
    const portal = wins.find((win) => isPortalUrl(win.url));

    if (portal && "focus" in portal) {
      // Focus FIRST. Android drops a navigate() on a window that has not been
      // brought forward yet, which lands the technician on the job list rather
      // than the job — the one thing tapping the notification is meant to do.
      await portal.focus().catch(() => undefined);

      /*
       * Route IN PLACE when the portal is already open.
       *
       * WindowClient.navigate() is a real document navigation: it tears the SPA
       * down and boots it again, session restore and all. That is both slower
       * than it needs to be and actively wrong here — the boot re-runs the
       * role-resolution redirect, which throws the deep link away and drops the
       * technician on the job LIST. Handing the path to the running app instead
       * (src/lib/techNotify.ts holds the listener, and answers on the port this
       * sends) keeps the router where it is and opens the job.
       *
       * The fallback is what makes this safe to ship: a portal window running a
       * bundle older than this worker has no listener, the message lands
       * nowhere, and without the acknowledgement the tap would silently do
       * nothing — the v4 bug. An unanswered message means navigate() instead,
       * and index.html's deep-link stash survives the boot redirect that causes.
       */
      const handled = await postNavigate(portal, target);
      if (!handled && "navigate" in portal) {
        await portal.navigate(target).catch(() => undefined);
      }
      return;
    }

    // Nothing open, or nothing that belongs to the portal: a cold start.
    // index.html stashes the requested /tech path before the app boots so the
    // role-resolution redirect cannot lose it, and techNotify puts it back.
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});

/* ─────────────────────────────────────────────────────────────────────────────
 * pushsubscriptionchange
 *
 * The push service can retire a subscription on its own — Chrome does it when
 * the app is restored to a new device, when storage is reclaimed, and when the
 * application server key changes. The endpoint we have stored server-side then
 * points at nothing, the API gets a 404/410 and prunes it, and the technician
 * stops being told about jobs with no error anywhere and nothing to notice.
 *
 * The browser fires this event whether or not a page is open, so this is the
 * only place the app can react at the moment it happens. Re-subscribe with the
 * key we saved, park the new subscription where the page can find it, and nudge
 * any open page to upload it right away. The upload itself has to be the page's
 * job: it needs the technician's bearer token, which deliberately does not live
 * in the worker.
 * ────────────────────────────────────────────────────────────────────────────*/
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    let subscription = event.newSubscription || null;

    if (!subscription) {
      const state = await readState();
      const key = typeof state.serverKey === "string" ? state.serverKey : "";
      if (!key) return;   // never subscribed from this device — nothing to renew
      try {
        subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlToBytes(key),
        });
      } catch {
        return;   // permission revoked, or the vendor refused. The next portal
                  // open re-subscribes from scratch.
      }
    }

    await writeState({ pending: subscription.toJSON() });

    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const win of wins) win.postMessage({ type: "PUSH_SUBSCRIPTION_CHANGED" });
  })());
});
