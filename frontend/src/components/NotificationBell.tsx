import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, Bell, ClipboardList, MessageSquare, PackageCheck, ShoppingCart } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api/client";
import { watchActivity } from "@/lib/activityRefresh";
import { cn } from "@/lib/utils";

interface ApiNotification {
  id: string;
  type: string;
  /** The headline — "PR-0007 is waiting for confirmation". */
  title?: string;
  message: string;
  time: string;
  read: boolean;
  /** Where clicking it goes — `/tickets/412`. Absent on older payloads. */
  link?: string | null;
}

function timeAgo(dateString: string) {
  const diff = Date.now() - new Date(dateString).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr${hrs > 1 ? 's' : ''} ago`;
  return `${Math.floor(hrs / 24)} days ago`;
}

export function NotificationBell() {
  const { staffRole } = useAuth();
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState<ApiNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [bellOpen, setBellOpen] = useState(false);
  const [markingRead, setMarkingRead] = useState(false);
  // Every office login has a bell; the server decides, per alert, what this
  // person may be told about (tickets, material to approve, purchase requests
  // to confirm, their own requests). Technicians are told on the job portal.
  const canSeeAlerts = staffRole !== "field_technician";

  const loadNotifications = useCallback(() => {
    // skipCache: apiFetch keeps GETs for 60s, which would hand the bell the
    // same answer for two refreshes in a row.
    apiFetch<{ data: ApiNotification[] }>('/admin/notifications', { skipCache: true })
      .then(res => {
        // The server sends `created_at` / `is_read` / `title`. This list read
        // `time` / `read` and showed only the message, so every alert looked
        // unread with no time and no headline. Read what is actually sent.
        const rows = (res.data ?? []).map((n): ApiNotification => {
          const raw = n as ApiNotification & { created_at?: string; is_read?: boolean; key?: string };
          return {
            ...raw,
            id: String(raw.key ?? raw.id),
            time: raw.time ?? raw.created_at ?? "",
            read: raw.read ?? raw.is_read ?? false,
          };
        });
        setNotifications(rows);
        setUnreadCount(rows.filter(n => !n.read).length);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!canSeeAlerts) return;
    loadNotifications();
    // The bell refreshes while somebody is using the app (at most every 30s)
    // and on coming back to the tab — not on a timer in an untouched tab.
    return watchActivity(loadNotifications, 30_000);
  }, [loadNotifications, canSeeAlerts]);

  /**
   * Acknowledge everything on show.
   *
   * This used to flip a flag on the local array and nothing else, so the next
   * 60-second poll rebuilt the list from the server and every notification came
   * straight back — the badge never moved. The server records the
   * acknowledgement per user now (migration 167), which is what makes it stick.
   *
   * The list is cleared here rather than greyed: these alerts have no read
   * state of their own to display, so "read" means "stop showing me this".
   */
  const markAllRead = async () => {
    if (markingRead) return;
    setMarkingRead(true);
    const previous = notifications;
    setNotifications([]);
    setUnreadCount(0);
    try {
      await apiFetch('/admin/notifications/read-all', { method: 'PUT' });
    } catch {
      // Put them back rather than leave a cleared bell that is not cleared on
      // the server — the next poll would return them anyway, confusingly.
      setNotifications(previous);
      setUnreadCount(previous.filter(n => !n.read).length);
      toast.error('Could not mark notifications as read');
    } finally {
      setMarkingRead(false);
    }
  };

  /** A notification is about something; clicking it should go to that thing. */
  const openNotification = (n: ApiNotification) => {
    setBellOpen(false);
    if (n.link) navigate(n.link);
  };

  return (
        <Popover open={bellOpen} onOpenChange={setBellOpen}>
          <PopoverTrigger asChild>
            <button className="relative p-2 rounded-lg hover:bg-muted transition-colors" aria-label="Notifications">
              <Bell className="h-5 w-5 text-muted-foreground" />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 h-4.5 w-4.5 min-w-[18px] flex items-center justify-center bg-destructive text-destructive-foreground text-[10px] font-bold rounded-full px-1">
                  {unreadCount}
                </span>
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-80 p-0" align="end">
            <div className="flex items-center justify-between px-4 py-3 border-b">
              <h4 className="text-sm font-semibold text-card-foreground">Notifications</h4>
              {unreadCount > 0 && (
                <Button variant="ghost" size="sm" className="text-xs h-7" disabled={markingRead}
                        onClick={() => void markAllRead()}>Mark all as read</Button>
              )}
            </div>
            <div className="max-h-80 overflow-y-auto">
              {notifications.length === 0 && (
                <div className="text-center text-sm text-muted-foreground py-8">No notifications</div>
              )}
              {notifications.map(n => {
                const Icon = n.type === 'material' ? PackageCheck
                  : n.type === 'purchase' ? ClipboardList
                  : n.type === 'escalation' ? AlertTriangle
                  : n.type === 'order' ? ShoppingCart : MessageSquare;
                const iconColor = n.type === 'escalation' ? "text-destructive"
                  : n.type === 'material' || n.type === 'purchase' || n.type === 'order' ? "text-primary" : "text-blue-500";
                // A button when there is somewhere to go, a plain row when
                // there is not — so nothing looks clickable that does nothing.
                const Row = n.link ? "button" : "div";
                return (
                  <Row
                    key={n.id}
                    {...(n.link ? { type: "button" as const, onClick: () => openNotification(n) } : {})}
                    className={cn(
                      "w-full flex items-start gap-3 px-4 py-3 border-b last:border-0 text-left transition-colors",
                      !n.read && "bg-muted/30",
                      n.link && "hover:bg-muted cursor-pointer",
                    )}
                  >
                    <div className="pt-0.5"><Icon className={`h-4 w-4 ${iconColor}`} /></div>
                    <div className="flex-1 min-w-0">
                      {n.title && <p className="text-sm font-medium text-card-foreground leading-snug">{n.title}</p>}
                      <p className={cn("leading-snug", n.title ? "text-xs text-muted-foreground mt-0.5" : "text-sm text-card-foreground")}>{n.message}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{timeAgo(n.time)}</p>
                    </div>
                    {!n.read && <span className="h-2 w-2 bg-primary rounded-full mt-1.5 shrink-0" />}
                  </Row>
                );
              })}
            </div>

          </PopoverContent>
        </Popover>
  );
}
