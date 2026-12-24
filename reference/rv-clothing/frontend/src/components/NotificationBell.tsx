import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle, Bell, Boxes, CalendarClock, CheckCheck, CheckCircle2, ClockAlert, Hourglass, Inbox, PackageCheck, Scissors, Store, Trash2, Truck, UserX,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { API_WRITE_EVENT } from "@/lib/api/client";
import { notificationsApi, type AppNotification } from "@/lib/api/notifications";
import { timeAgo } from "@/lib/timeAgo";
import { onUserActivity } from "@/lib/userActivity";
import { cn } from "@/lib/utils";

/** While the screen is being used, the bell asks at most this often (never on a timer). */
const POLL_MS = 30_000;
/** Writes often come in a burst (a movement, then its lines); one refresh after they settle. */
const AFTER_WRITE_MS = 600;

/** A glyph and a tint per kind of alert, so the list can be scanned before it is read. */
const KINDS: Record<string, { icon: LucideIcon; tone: string }> = {
  approval_pending: { icon: Inbox,        tone: "bg-primary/10 text-primary" },
  approval_aged:    { icon: ClockAlert,   tone: "bg-rose-100 text-rose-700" },
  approval_outcome: { icon: CheckCircle2, tone: "bg-emerald-100 text-emerald-700" },
  plan_release:     { icon: Scissors,     tone: "bg-emerald-100 text-emerald-700" },
  low_stock:        { icon: Boxes,        tone: "bg-amber-100 text-amber-700" },
  transfer:         { icon: Truck,        tone: "bg-primary/10 text-primary" },
  po_late:          { icon: CalendarClock,tone: "bg-rose-100 text-rose-700" },
  wo_late:          { icon: Hourglass,    tone: "bg-rose-100 text-rose-700" },
  variance:         { icon: AlertTriangle,tone: "bg-amber-100 text-amber-700" },
  adjustment:       { icon: PackageCheck, tone: "bg-violet-100 text-violet-700" },
  proof:            { icon: Scissors,     tone: "bg-primary/10 text-primary" },
  sync:             { icon: UserX,        tone: "bg-rose-100 text-rose-700" },
  settlement:       { icon: Store,        tone: "bg-amber-100 text-amber-700" },
};
const FALLBACK = { icon: Bell, tone: "bg-muted text-muted-foreground" };

/**
 * The bell in the header: an unread badge,
 * the live alerts for this person, "Mark all as read", "Clear all", and every
 * row a way into the page it is about.
 *
 * Near-real-time without a push channel: it asks every 30 seconds while the tab
 * is visible, again the moment the tab comes back, whenever it is opened, and
 * straight after any write made in this tab (API_WRITE_EVENT).
 */
export function NotificationBell() {
  const navigate = useNavigate();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const unread = items.filter((n) => !n.read).length;

  const load = useCallback(() => {
    notificationsApi.list().then((r) => setItems(r.data ?? [])).catch(() => {
      // A failed poll leaves the bell as it was; the next one tries again.
    });
  }, []);

  useEffect(() => {
    let last = Date.now();
    const loadNow = () => { last = Date.now(); load(); };
    loadNow();
    const whenVisible = () => { if (document.visibilityState === "visible") loadNow(); };
    // An untouched screen sends nothing: the bell re-asks when the screen is used.
    const stopActivity = onUserActivity(() => { if (Date.now() - last >= POLL_MS) loadNow(); });
    let settle: number | undefined;
    const onWrite = (event: Event) => {
      const path = (event as CustomEvent<{ path?: string }>).detail?.path ?? "";
      if (path.startsWith("/notifications") || path.startsWith("/admin/notifications")) return; // the bell's own writes
      window.clearTimeout(settle);
      settle = window.setTimeout(loadNow, AFTER_WRITE_MS);
    };
    document.addEventListener("visibilitychange", whenVisible);
    window.addEventListener("focus", whenVisible);
    window.addEventListener(API_WRITE_EVENT, onWrite);
    return () => {
      stopActivity();
      window.clearTimeout(settle);
      document.removeEventListener("visibilitychange", whenVisible);
      window.removeEventListener("focus", whenVisible);
      window.removeEventListener(API_WRITE_EVENT, onWrite);
    };
  }, [load]);

  // The list you open is never thirty seconds old.
  useEffect(() => { if (open) load(); }, [open, load]);

  const markAllRead = async () => {
    const keys = items.filter((n) => !n.read).map((n) => n.key);
    if (!keys.length || busy) return;
    setBusy(true);
    const previous = items;
    setItems((xs) => xs.map((n) => ({ ...n, read: true })));
    try {
      await notificationsApi.readAll(keys);
    } catch {
      // Put them back rather than show a bell the server does not agree with.
      setItems(previous);
      toast.error("Could not mark notifications as read");
    } finally {
      setBusy(false);
    }
  };

  const clearAll = async () => {
    const keys = items.map((n) => n.key);
    if (!keys.length || busy) return;
    setBusy(true);
    const previous = items;
    setItems([]);
    try {
      await notificationsApi.clearAll(keys);
    } catch {
      setItems(previous);
      toast.error("Could not clear notifications");
    } finally {
      setBusy(false);
    }
  };

  /** A notification is about something; clicking it goes to that thing and counts as reading it. */
  const openOne = (n: AppNotification) => {
    setOpen(false);
    if (!n.read) {
      setItems((xs) => xs.map((x) => (x.key === n.key ? { ...x, read: true } : x)));
      notificationsApi.read(n.key).catch(() => {});
    }
    navigate(n.link);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="relative cursor-pointer rounded-lg p-2 transition-colors hover:bg-muted"
          aria-label={unread ? `Notifications — ${unread} unread` : "Notifications"}
        >
          <Bell className="h-5 w-5 text-muted-foreground" />
          {unread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] flex items-center justify-center bg-destructive text-destructive-foreground text-[10px] font-bold rounded-full px-1">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(24rem,calc(100vw-1.5rem))] p-0" align="end">
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b">
          <div className="min-w-0">
            <h4 className="text-sm font-semibold text-card-foreground">Notifications</h4>
            <p className="text-xs text-muted-foreground">{unread ? `${unread} unread` : items.length ? "All read" : "Nothing needs you right now"}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {unread > 0 && (
              <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void markAllRead()}>
                <CheckCheck className="h-3.5 w-3.5" /> Mark all as read
              </Button>
            )}
            {items.length > 0 && (
              <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void clearAll()}>
                <Trash2 className="h-3.5 w-3.5" /> Clear all
              </Button>
            )}
          </div>
        </div>
        <div className="max-h-[26rem] overflow-y-auto">
          {items.length === 0 && (
            <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
              <Bell className="h-6 w-6" /> No notifications
            </div>
          )}
          {items.map((n) => {
            const { icon: Icon, tone } = KINDS[n.type] ?? FALLBACK;
            return (
              <button
                key={n.key}
                type="button"
                onClick={() => openOne(n)}
                className={cn(
                  "w-full flex items-start gap-3 px-4 py-3 border-b last:border-0 text-left transition-colors hover:bg-muted",
                  !n.read && "bg-primary/[0.04]",
                )}
              >
                <span className={cn("mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg", tone)}><Icon className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1">
                  <span className={cn("block text-sm leading-snug text-card-foreground", !n.read && "font-semibold")}>{n.title}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{n.message}</span>
                  <span className="mt-1 block text-[11px] text-muted-foreground/80">{timeAgo(n.time)}</span>
                </span>
                {!n.read && <span className="h-2 w-2 bg-primary rounded-full mt-1.5 shrink-0" aria-label="Unread" />}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default NotificationBell;
