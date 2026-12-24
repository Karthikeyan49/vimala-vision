import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { ChevronLeft, ChevronRight, Pin, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { routeIcon, routeTitle } from "@/lib/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import {
  clearOthers,
  closeTab as closeTabIn,
  neighbourOf,
  openTab,
  readStoredTabs,
  TAB_TITLE_EVENT,
  tabHref,
  TABS_STORAGE_KEY,
  togglePin,
  type WorkspaceTab,
} from "@/lib/workspaceTabs";

/**
 * The strip of open pages under the header.
 *
 * Navigating anywhere leaves a tab behind, so getting back to a page you were
 * halfway through is one click rather than a trip through the module menu —
 * the thing the sidebar alone is bad at, because it only ever shows one
 * section at a time.
 *
 * State is local to the header: nothing else needs to read it, so a context
 * would only add indirection.
 */
export function WorkspaceTabs() {
  const location = useLocation();
  const navigate = useNavigate();
  const confirmDiscard = useDiscardConfirm();
  const { can, homePath } = useAuth();
  const canSeeDashboard = can("dashboard.view");
  const [tabs, setTabs] = useState<WorkspaceTab[]>(() =>
    readStoredTabs(typeof window === "undefined" ? null : sessionStorage.getItem(TABS_STORAGE_KEY)),
  );
  const activeRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  /** Whether the strip actually overflows, so the arrows stay hidden until needed. */
  const [overflowing, setOverflowing] = useState(false);

  const path = location.pathname;
  const search = location.search;
  const hash = location.hash;
  const navType = useNavigationType();
  const prevPath = useRef(path);

  // Record the visit. Runs after navigation, so the tab for the page you are
  // on always exists — including on a cold load straight into a deep link.
  // Also remembers the last query/hash per pathname so returning via the tab
  // strip restores the selected sub-tab or filters (GA4C-20).
  useEffect(() => {
    const from = prevPath.current;
    const samePath = from === path;
    prevPath.current = path;
    if (path === "/" && !canSeeDashboard) return;
    setTabs((prev) => {
      const replaced = navType === "REPLACE" && !samePath && !prev.find((t) => t.url === from)?.pinned ? closeTabIn(prev, from) : prev;
      return openTab(replaced, { url: path, search, hash, title: routeTitle(path) }, Date.now(), samePath);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, search, hash, canSeeDashboard]);

  // A record page names its own tab once it knows its document number.
  useEffect(() => {
    const rename = (e: Event) => {
      const { url, title } = (e as CustomEvent<{ url: string; title: string }>).detail ?? {};
      if (url && title) setTabs((prev) => prev.map((t) => (t.url === url ? { ...t, title } : t)));
    };
    window.addEventListener(TAB_TITLE_EVENT, rename);
    return () => window.removeEventListener(TAB_TITLE_EVENT, rename);
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(tabs));
    } catch {
      // A full or disabled sessionStorage must not break navigation.
    }
  }, [tabs]);

  // Keep the open page's tab in view when the strip has scrolled — reopening a
  // page from the sidebar should not leave its tab off the left edge.
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [path, tabs.length]);

  // Arrows appear only once the strip is wider than the space for it — two
  // dead controls flanking four tabs would be worse than none.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const check = () => setOverflowing(el.scrollWidth > el.clientWidth + 2);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tabs.length]);

  /**
   * Jump roughly ten tabs.
   *
   * Sized from the ten tabs nearest the start rather than a fixed pixel step,
   * because tab widths follow their labels — "Reports" and "Other Components"
   * are not the same size, so a fixed step would land mid-tab on one strip and
   * skip whole tabs on another. Falls back to one visible width if the strip
   * is somehow empty.
   */
  const jump = (direction: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    const kids = Array.from(el.children) as HTMLElement[];
    const step = kids.slice(0, 10).reduce((sum, k) => sum + k.offsetWidth, 0) || el.clientWidth;
    el.scrollBy({ left: direction * step, behavior: "smooth" });
  };

  const close = (url: string) => {
    // Work out where to go *before* dropping it, while the neighbours are
    // still in the list.
    const goTo = url === path ? neighbourOf(tabs, url) : null;
    const remove = () => {
      setTabs((prev) => closeTabIn(prev, url));
      if (url === path) navigate(goTo ?? homePath);
    };
    // Keep the tab until discard is accepted. An inactive tab holds no mounted
    // draft; closing it does not leave the active form.
    if (url === path) confirmDiscard(remove);
    else remove();
  };

  /**
   * Pin or unpin from the right-click menu.
   *
   * The browser menu is suppressed because this row already has one meaning
   * for a right-click; offering both would make the gesture ambiguous.
   */
  const pin = (e: React.MouseEvent, url: string) => {
    e.preventDefault();
    setTabs((prev) => togglePin(prev, url));
  };

  // Always shown, even with one tab: a strip that appeared on the first move to another page pushed the page down.
  return (
    <div className="flex h-11 items-stretch border-t border-border bg-muted/40">
      {overflowing && (
        <button
          type="button"
          onClick={() => jump(-1)}
          aria-label="Scroll tabs left"
          title="Earlier tabs"
          className="flex shrink-0 cursor-pointer items-center border-r border-border/70 px-1.5 text-foreground/75 transition-colors hover:bg-card hover:text-foreground"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      )}

      <div ref={scrollerRef} className="flex flex-1 items-stretch overflow-x-auto eco-tabstrip pl-2 md:pl-4">
        {tabs.map((tab, i) => {
          const active = tab.url === path;
          const prevActive = i > 0 && tabs[i - 1].url === path;
          const Icon = routeIcon(tab.url);
          return (
            <div
              key={tab.url}
              ref={active ? activeRef : undefined}
              onContextMenu={(e) => pin(e, tab.url)}
              title={tab.pinned ? "Pinned — right-click to unpin" : "Right-click to pin"}
              className={cn(
                "group relative flex shrink-0 items-center text-xs transition-colors",
                // Flat tabs, not chips. The open one lifts onto the card
                // surface and is underlined in the brand — that reads as "this
                // one is in front" the way a row of outlined boxes never did,
                // because a box around every tab gives none of them primacy.
                active
                  ? "bg-card text-foreground font-semibold"
                  : "text-muted-foreground hover:bg-card/60 hover:text-foreground",
              )}
            >
              {/* Hairline between tabs, suppressed either side of the open one
                  so the raised tab isn't fenced in by rules. */}
              {i > 0 && !active && !prevActive && (
                <span aria-hidden className="absolute left-0 top-1/2 h-4 w-px -translate-y-1/2 bg-border" />
              )}
              {active && (
                <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />
              )}
              <button
                type="button"
                onClick={() => navigate(tabHref(tab))}
                className="flex cursor-pointer items-center gap-1.5 py-2.5 pl-3 pr-1.5"
                title={tab.title}
              >
                {/* The same glyph the sidebar gives this page, so a tab is
                    recognised by shape before its label is read — which is
                    what makes a long strip scannable rather than a wall of
                    similar-length words. */}
                <Icon className={cn("h-3.5 w-3.5 shrink-0", active && "text-primary")} />
                <span className="block max-w-[16rem] truncate">{tab.title}</span>
              </button>
              {/* A pinned tab has no close button: you asked for it to stay, so
                  it should not sit one stray click from gone. The pin itself is
                  the control — right-click to unpin, then close. Showing the
                  state on the tab rather than only in a menu is what makes the
                  missing X read as deliberate instead of broken. */}
              {tab.pinned ? (
                <span
                  aria-label={`${tab.title} is pinned`}
                  className="mr-2 p-0.5 text-primary"
                >
                  <Pin className="h-3 w-3 rotate-45 fill-current" />
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => close(tab.url)}
                  aria-label={`Close ${tab.title}`}
                  title={`Close ${tab.title}`}
                  className={cn(
                    "mr-2 cursor-pointer rounded p-0.5 transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100",
                    // Kept out of the way until the tab is pointed at, so a row
                    // of tabs reads as labels rather than close buttons.
                    active ? "opacity-70" : "opacity-0 group-hover:opacity-70",
                  )}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {overflowing && (
        <button
          type="button"
          onClick={() => jump(1)}
          aria-label="Scroll tabs right"
          title="Later tabs"
          className="flex shrink-0 cursor-pointer items-center border-l border-border/70 px-1.5 text-foreground/75 transition-colors hover:bg-card hover:text-foreground"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      )}

      {/* Pinned outside the scrolling row: with many tabs open — exactly
          when this is wanted — a button that scrolled away with them would be
          unreachable without first scrolling to the end. */}
      <div className="flex shrink-0 items-center border-l border-border/70 pl-2 pr-2 md:pr-4">
        <button
          type="button"
          onClick={() => setTabs((prev) => clearOthers(prev, path))}
          title="Close every tab except the page you are on and anything pinned"
          className="cursor-pointer rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
        >
          Clear all
        </button>
      </div>
    </div>
  );
}
