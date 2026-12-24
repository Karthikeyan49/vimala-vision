// Headset, not LifeBuoy: the ring-and-spokes life ring reads as a wheel or a
// target at 20px, which is not "talk to someone".
import { Bell, ChevronDown, ShoppingCart, MessageSquare, Maximize2, Minimize2, Headset, Settings, LogOut, UserRound, PackageCheck, AlertTriangle, ClipboardList } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { useAuth } from "@/contexts/AuthContext";
import { STAFF_ROLE_TITLES, canOpenPath, getDefaultSection, resolveStoredSection, sectionsForRole, ACTIVE_MODULE_STORAGE_KEY } from "@/lib/navigation";
import { useState, useEffect, useMemo, useCallback } from "react";
import { apiFetch } from "@/lib/api/client";
import { watchActivity } from "@/lib/activityRefresh";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { useDashboardLayout } from "@/hooks/useDashboardLayout";
import { WorkspaceTabs } from "@/components/WorkspaceTabs";
import { GlobalSearch } from "@/components/GlobalSearch";
import { cn } from "@/lib/utils";
import { sectionIcons } from "@/components/ModulesDialog";
import { toast } from "sonner";

interface Notification {
  id: number;
  icon: React.ElementType;
  iconColor: string;
  message: string;
  time: string;
  read: boolean;
}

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

export function TopNavbar() {
  const { adminEmail, userName, staffRole, modules, logout } = useAuth();
  const { setModulesDialogOpen } = useDashboardLayout();
  const [notifications, setNotifications] = useState<ApiNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [bellOpen, setBellOpen] = useState(false);
  const [markingRead, setMarkingRead] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const isSettings = location.pathname.startsWith("/settings");
  const activeModule = useMemo(() => {
    const visible = sectionsForRole(staffRole, modules);
    const path = location.pathname !== "/" && location.pathname.endsWith("/")
      ? location.pathname.slice(0, -1)
      : location.pathname;
    const direct = visible.find((section) => section.items.some((item) =>
      path === item.url || (item.url !== "/" && path.startsWith(item.url + "/")),
    ));
    if (direct) return direct;

    const stored = localStorage.getItem(ACTIVE_MODULE_STORAGE_KEY);
    return (stored && resolveStoredSection(stored, staffRole, modules))
      || getDefaultSection(staffRole, modules);
  }, [location.pathname, staffRole, modules]);
  const ActiveModuleIcon = sectionIcons[activeModule.label] ?? activeModule.items[0]?.icon;

  // Keep the icon in sync with the browser's fullscreen state — including when the
  // user presses Esc to exit (no click), which still fires `fullscreenchange`.
  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch((err) => {
        console.warn("Fullscreen request failed:", err);
      });
    } else {
      document.exitFullscreen();
    }
  };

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
    <header className="shrink-0 border-b bg-card shadow-sm">
    {/* A brand wash fading left-to-right, so the bar is tied to the navy rail
        it sits beside instead of reading as one more sheet of white. It stays
        under 10% so the controls on top keep full contrast. */}
    <div className="h-14 flex items-center justify-between px-3 md:px-6 gap-2 bg-gradient-to-r from-primary/[0.09] via-primary/[0.03] to-transparent">
      <div className="flex items-center gap-2 md:gap-3 min-w-0">
        <SidebarTrigger className="lg:hidden shrink-0" />
        <button
          onClick={() => setModulesDialogOpen(true)}
          className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-card-foreground shadow-sm transition-colors hover:bg-muted"
          title={`Switch module — currently ${activeModule.label}`}
          aria-label={`Switch module — currently ${activeModule.label}`}
        >
          {ActiveModuleIcon && <ActiveModuleIcon className="h-5 w-5 text-primary" />}
          <span className="max-w-32 truncate">{activeModule.label}</span>
          {/* The chip has always opened the module switcher, but it looked like
              a label of where you are rather than a control that takes you
              somewhere else — so people did not know the switcher was there.
              A chevron is the convention for "this opens". */}
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
        {/* The section · page block that sat here is gone: the tab strip below
            already names the open page, and the sidebar already shows the
            section, so it was saying the same thing a third time. */}
      </div>
      {/* Search takes the middle and grows into it. Pinned to the right beside
          the icons it was a token control on a bar that was mostly empty, and
          too narrow to hint at what it searches. */}
      <div className="hidden sm:flex flex-1 justify-center px-2 md:px-4">
        <div className="w-full max-w-xl"><GlobalSearch /></div>
      </div>

      <div className="flex items-center gap-1 md:gap-2 shrink-0">
        {/* Narrow screens have no room for the middle column, so the search
            travels here as an icon rather than disappearing. */}
        <div className="sm:hidden"><GlobalSearch compact /></div>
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
        {/* Settings sits with the utilities, not in the rail. It is one page
            that belongs to no module, and pinned to the bottom of the sidebar
            it was taking a permanent slot from the modules — which is what
            made the rail run out of room once a few were open. */}
        {/* Follows the same grant as the Settings menu item. This is a direct
            link, so filtering the sidebar by role left the gear sitting here for
            a Field Technician — who then landed on a redirect. Driven off the
            owner's Access Control setting now, so the gear and the menu entry
            can never disagree about who has Settings. */}
        {canOpenPath(staffRole, "/settings", modules) && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              to="/settings"
              aria-label="Settings"
              className={cn(
                "rounded-lg p-2 transition-colors hover:bg-muted",
                // The open page gets the brand, the same signal the rail gives
                // its active item — otherwise this is the one destination in
                // the app with no way of telling you that you are on it.
                isSettings ? "bg-primary/10 text-primary" : "text-muted-foreground",
              )}
            >
              <Settings className="h-5 w-5" />
            </Link>
          </TooltipTrigger>
          <TooltipContent side="bottom">Settings</TooltipContent>
        </Tooltip>
        )}
        <button
          onClick={toggleFullscreen}
          title={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          className="p-2 rounded-lg hover:bg-muted transition-colors"
        >
          {isFullscreen
            ? <Minimize2 className="h-5 w-5 text-muted-foreground" />
            : <Maximize2 className="h-5 w-5 text-muted-foreground" />}
        </button>
        {/* Support, not a settings page — it answers "something is wrong, who
            do I tell", which is why it sits with the utilities rather than in
            a module's menu. */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              to="/contact"
              aria-label="Contact and support"
              className="rounded-lg p-2 transition-colors hover:bg-muted"
            >
              <Headset className="h-5 w-5 text-muted-foreground" />
            </Link>
          </TooltipTrigger>
          <TooltipContent side="bottom">Contact &amp; support</TooltipContent>
        </Tooltip>
        <div className="h-6 w-px bg-border shrink-0 hidden md:block" />
        {/* Avatar only. The address was the widest thing in the bar and told
            you something you already know — it is on hover for the moment you
            actually want it, which is checking which account you are in. */}
        {/* The avatar is the account menu. It used to be an inert button with a
            tooltip, which meant this shell had no way to sign out at all —
            logout() existed in AuthContext and nothing called it. */}
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={adminEmail ? `Account — signed in as ${adminEmail}` : "Account"}
              // brand-ink, not bg-sidebar. This borrowed the rail's colours
              // only because the rail happened to be navy; when the rail went
              // light the avatar would have turned into a pale disc on a white
              // bar and vanished.
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-ink text-brand-ink-foreground text-xs font-semibold uppercase transition-opacity hover:opacity-90"
            >
              {(userName || adminEmail || "?").charAt(0)}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-64 p-0">
            <div className="p-3 border-b">
              <p className="text-sm font-medium text-card-foreground truncate">
                {userName || "Signed in"}
              </p>
              <p className="text-xs text-muted-foreground truncate mt-0.5">
                {adminEmail || "Unknown account"}
              </p>
              {staffRole && (
                <span className="mt-2 inline-block rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                  {STAFF_ROLE_TITLES[staffRole] ?? staffRole}
                </span>
              )}
            </div>
            {/* Where somebody looks for their own account, so this is where it
                is. The email above it is the thing this changes. */}
            <button
              type="button"
              onClick={() => navigate("/profile")}
              className="flex w-full items-center gap-2 border-b px-3 py-2.5 text-sm text-card-foreground hover:bg-muted transition-colors"
            >
              <UserRound className="h-4 w-4 text-muted-foreground" /> My profile
            </button>
            <button
              type="button"
              onClick={logout}
              className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-destructive hover:bg-destructive/10 transition-colors"
            >
              <LogOut className="h-4 w-4" /> Sign out
            </button>
          </PopoverContent>
        </Popover>
      </div>
    </div>
    <WorkspaceTabs />
    </header>
  );
}
