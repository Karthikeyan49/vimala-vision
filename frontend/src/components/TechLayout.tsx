import { useEffect, useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { CalendarCheck, CheckCircle2, ClipboardList, LogOut, UserRound } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { disableBackgroundPush, startJobWatch } from "@/lib/techNotify";
import { TechPermissionGate } from "@/components/TechPermissionGate";
import { cn } from "@/lib/utils";

/**
 * Shell for the Field Technician portal (req.md §3 / §5.1).
 *
 * Deliberately NOT DashboardLayout, and for a different reason than the Operator
 * portal. An operator is kept out of MP TV's modules because they are a separate
 * company. A technician is staff — they were being kept out by a filtered
 * sidebar, which worked, but left them holding a desktop ERP on a phone at a
 * customer's door: a tab strip, a modules dialog, and nine menu items to reach
 * the one screen their whole job runs through.
 *
 * So this shell is built for the device rather than the role. Four destinations,
 * fixed to the bottom where a thumb reaches, each a full tap target. No sidebar,
 * no tab strip, no search. The server enforces what a technician may touch
 * exactly as before (AdminMiddleware + Mptv::scopeToOwnEmployee); nothing here is
 * a permission boundary and nothing here should be trusted as one.
 */
const NAV = [
  { to: "/tech",          label: "Jobs",     icon: ClipboardList, end: true  },
  // Machines is gone from the bar. It was the whole inventory catalogue on a
  // phone, browsed by nobody; the units a technician is actually holding are on
  // Me, which is where they are asked about. Finished takes the slot because
  // "did I close that one" is a real question, asked often.
  { to: "/tech/finished", label: "Finished", icon: CheckCircle2,  end: false },
  // Check in and check out, on the bar. It is the most-tapped thing in the
  // portal — twice a day, every day, with a clock attached — and it used to be
  // a card inside Me, which is otherwise made of things opened roughly never.
  // The one action with a deadline on it was filed behind the settings screen.
  { to: "/tech/attendance", label: "Attendance", icon: CalendarCheck, end: false },
  { to: "/tech/me",       label: "Me",       icon: UserRound,     end: false },
];

export function TechLayout({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const { logout, userName, hubNames } = useAuth();

  const handleLogout = async () => {
    await disableBackgroundPush().catch(() => undefined);
    logout();
    navigate("/login", { replace: true });
  };

  /*
   * Job notifications.
   *
   * The watch starts straight away, so somebody who has already granted
   * permission is told about a new job without having to touch the screen. The
   * permission itself is no longer coaxed out of the first tap — TechPermissionGate
   * (below) demands location AND notifications up front and requests them off its
   * own button, which is the user gesture the browser needs.
   */
  useEffect(() => {
    const stop = startJobWatch();
    return () => { stop(); };
  }, []);

  return (
    /*
     * h-screen, not min-h-screen — the shell owns its scrolling.
     *
     * This layout used to let the DOCUMENT scroll. index.css sets
     * `html, body { overflow: hidden }` (that is what stopped the admin shell
     * showing two vertical scrollbars), so the moment that landed, the portal
     * could not scroll at all: /tech had 3358px of jobs inside an 844px phone
     * viewport with 2514px of it unreachable. The admin side was unaffected
     * because DashboardLayout already scrolls its own <main>; this one did not.
     *
     * Fixed height + a scrolling <main> is also simply the right shape for a
     * phone app: the header and the bottom tabs stay put, only the content
     * moves, and nothing rubber-bands the whole page away.
     */
    <div className="h-screen bg-background flex flex-col overflow-hidden">
      {/* Location + notifications are mandatory here — this blocks the portal
          until both are granted. */}
      <TechPermissionGate />
      <header className="border-b bg-card sticky top-0 z-30">
        <div className="mx-auto w-full max-w-2xl px-4 py-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-base font-semibold text-card-foreground truncate">
              {userName || "Field Technician"}
            </p>
            {/* The company name is gone from under the technician's own name.
                They know which company they work for; it was the only thing on
                a 430px header that told them nothing. What goes there instead
                is where they are posted — and ALL of it, since a technician
                mapped to three hubs was being told, on every screen, that they
                belonged to one. */}
            <p className="text-xs text-muted-foreground truncate">
              {hubNames.length > 1
                ? `${hubNames[0]} +${hubNames.length - 1} more`
                : (hubNames[0] ?? "Field Technician")}
            </p>
          </div>
          {/* Sign out lives in the header, not buried in a menu — a shared
              handset gets passed around and the next person must be able to
              get the last one off it. */}
          <button
            type="button"
            onClick={handleLogout}
            aria-label="Sign out"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
          >
            <LogOut className="h-5 w-5" />
          </button>
        </div>
      </header>

      {/* pb-24 clears the fixed bar below so the last card is never trapped
          underneath it. */}
      {/* eco-noscrollbar: this is used as an installed mobile app, where a
          visible scrollbar track is desktop furniture — the content still
          scrolls by touch and wheel, the bar just is not painted.
          overscroll-contain stops a flick at the end of the list from chaining
          to the page behind it. */}
      <main className="flex-1 overflow-y-auto overscroll-contain eco-noscrollbar mx-auto w-full max-w-2xl px-4 py-4 pb-24">
        {children}
      </main>

      <nav className="fixed bottom-0 inset-x-0 z-30 border-t bg-card pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto grid max-w-2xl grid-cols-4">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                cn(
                  "flex min-h-16 flex-col items-center justify-center gap-1 text-xs font-medium transition-colors",
                  isActive ? "text-primary" : "text-muted-foreground",
                )
              }
            >
              {({ isActive }) => (
                <>
                  <item.icon className={cn("h-6 w-6 shrink-0", isActive && "text-primary")} />
                  {item.label}
                </>
              )}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}
