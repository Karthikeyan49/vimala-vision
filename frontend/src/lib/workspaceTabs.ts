/**
 * Open-page tabs for the header strip.
 *
 * The list logic lives here rather than inside the component so the awkward
 * parts — which tab to land on after closing the one you are looking at, which
 * one to evict, what pinning does to the cap — are testable without rendering
 * a router.
 */

export interface WorkspaceTab {
  /** Route path. Also the identity of the tab: one tab per path. */
  url: string;
  title: string;
  /** Pinned tabs are exempt from the cap and cannot be closed by eviction. */
  pinned?: boolean;
  /**
   * When this tab was last *visited* — not when it was opened.
   *
   * Eviction reads this, so a page you keep returning to survives even though
   * it was opened first. Written on every visit, including revisits that
   * change nothing else.
   */
  visitedAt?: number;
}

/**
 * How many UNPINNED pages stay open at once.
 *
 * Four is a working set, not a history. Past that the tabs are narrower than
 * their labels and finding one is harder than using the sidebar — at which
 * point the strip has become its own navigation problem rather than a shortcut
 * around one.
 *
 * Pinned tabs sit outside this count deliberately: pinning is an explicit act,
 * so how many you keep is the operator's business, not the app's.
 */
export const MAX_TABS = 4;

export const TABS_STORAGE_KEY = "eco_workspace_tabs";

/** Pinned first, in their existing order; then the unpinned, in theirs. */
function partition(tabs: WorkspaceTab[]): [WorkspaceTab[], WorkspaceTab[]] {
  return [tabs.filter((t) => t.pinned), tabs.filter((t) => !t.pinned)];
}

/**
 * Drop the least-recently-visited unpinned tab until the cap is met.
 *
 * Three things are never evicted: pinned tabs (that is what pinning means), the
 * page currently on screen (closing what you are looking at is never the right
 * answer), and — implicitly — nothing at all when those two rules leave no
 * candidate. In that last case the strip **stays over the cap**. A cap is worth
 * less than not yanking a page out from under someone.
 */
function evict(tabs: WorkspaceTab[], protectedUrl: string): WorkspaceTab[] {
  const [pinned, unpinned] = partition(tabs);
  if (unpinned.length <= MAX_TABS) return [...pinned, ...unpinned];

  const survivors = [...unpinned];
  while (survivors.length > MAX_TABS) {
    let victim = -1;
    let oldest = Infinity;
    for (let i = 0; i < survivors.length; i++) {
      if (survivors[i].url === protectedUrl) continue;
      const seen = survivors[i].visitedAt ?? 0;
      if (seen < oldest) { oldest = seen; victim = i; }
    }
    // Everything left is either pinned or on screen — stop rather than close it.
    if (victim === -1) break;
    survivors.splice(victim, 1);
  }

  return [...pinned, ...survivors];
}

/**
 * Record a visit.
 *
 * Revisiting an open page moves nothing: a strip that reordered itself under
 * the pointer would make the tab you were aiming for slide away. Only
 * `visitedAt` changes, which is invisible until something has to be evicted.
 *
 * New pages are appended after the pinned block, so the unpinned run reads in
 * the order you opened things while the pinned ones stay put on the left.
 */
export function openTab(
  tabs: WorkspaceTab[],
  tab: WorkspaceTab,
  now: number = Date.now(),
): WorkspaceTab[] {
  if (tabs.some((t) => t.url === tab.url)) {
    return tabs.map((t) =>
      // Keep the position and the pin, but let a renamed page (a receipt id
      // resolving late) correct its own label.
      t.url === tab.url ? { ...t, title: tab.title, visitedAt: now } : t,
    );
  }

  const [pinned, unpinned] = partition(tabs);
  const next = [...pinned, ...unpinned, { ...tab, visitedAt: now }];
  return evict(next, tab.url);
}

export function closeTab(tabs: WorkspaceTab[], url: string): WorkspaceTab[] {
  return tabs.filter((t) => t.url !== url);
}

/**
 * Pin or unpin, keeping the pinned block on the left.
 *
 * Unpinning can put the strip over the cap — the tab was exempt a moment ago
 * and now is not. It is evicted on the next navigation rather than vanishing
 * under the click that unpinned it, which would read as "unpin closed my tab".
 */
export function togglePin(tabs: WorkspaceTab[], url: string): WorkspaceTab[] {
  const flipped = tabs.map((t) => (t.url === url ? { ...t, pinned: !t.pinned } : t));
  const [pinned, unpinned] = partition(flipped);
  return [...pinned, ...unpinned];
}

export function isPinned(tabs: WorkspaceTab[], url: string): boolean {
  return !!tabs.find((t) => t.url === url)?.pinned;
}

/**
 * Clear the strip, keeping the page in view and anything pinned.
 *
 * Dropping every tab including the open one would leave the strip empty while
 * that page is still on screen — and the next render would put its tab straight
 * back, so the button would look broken. Pinned tabs survive for the same
 * reason they survive eviction: you asked for them.
 */
export function clearOthers(tabs: WorkspaceTab[], keepUrl: string): WorkspaceTab[] {
  return tabs.filter((t) => t.url === keepUrl || t.pinned);
}

/**
 * Where to go when the tab being closed is the one on screen.
 *
 * Falls to the right-hand neighbour first — closing a run of tabs left to right
 * then keeps working without the selection jumping backwards each time — and to
 * the left only at the end of the strip. Null means nothing is left to show.
 */
export function neighbourOf(tabs: WorkspaceTab[], url: string): string | null {
  const i = tabs.findIndex((t) => t.url === url);
  if (i === -1) return null;
  const right = tabs[i + 1];
  if (right) return right.url;
  const left = tabs[i - 1];
  return left ? left.url : null;
}

/**
 * Should the strip be on screen at all?
 *
 * One tab that is the page you are on would only repeat the heading. But
 * hiding the strip when the last unpinned tab closed beside a pinned one
 * looked exactly like the pin had been closed too — so anything pinned keeps
 * the strip visible on its own.
 */
export function shouldShowStrip(tabs: WorkspaceTab[]): boolean {
  return tabs.length > 1 || tabs.some((t) => t.pinned);
}

/**
 * Read the strip back after a reload, ignoring anything malformed.
 *
 * Tabs stored before pinning existed have neither field; they read back as
 * unpinned with `visitedAt: 0`, which sends them to the front of the eviction
 * queue. That is the right answer for a tab whose last visit predates the
 * feature — it is the oldest thing in the strip by definition.
 */
export function readStoredTabs(raw: string | null): WorkspaceTab[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const tabs = parsed
      .filter(
        (t): t is WorkspaceTab =>
          !!t &&
          typeof (t as WorkspaceTab).url === "string" &&
          typeof (t as WorkspaceTab).title === "string",
      )
      .map((t) => ({
        url: t.url,
        title: t.title,
        pinned: t.pinned === true,
        visitedAt: typeof t.visitedAt === "number" ? t.visitedAt : 0,
      }));

    // Trust the cap over the stored list: MAX_TABS may have come down since
    // this was written. Pinned tabs are kept whatever the count.
    const [pinned, unpinned] = partition(tabs);
    return [...pinned, ...unpinned.slice(-MAX_TABS)];
  } catch {
    return [];
  }
}
