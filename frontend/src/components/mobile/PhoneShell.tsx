import { useEffect, useRef, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { isPhoneTab, PHONE_TABS } from "@/lib/phoneApps";
import { cn } from "@/lib/utils";
import { UnsavedChangesGuard } from "@/components/UnsavedChangesGuard";
import { DialogHost } from "@/components/erp/DialogHost";
import { PullIndicator, usePullToRefresh } from "./PullToRefresh";

/**
 * The frame of a phone app, laid out like a phone app: the
 * app's tabs at the bottom on the main screens only (an opened record or a form has its back
 * arrow instead), every new screen starts at the top, and pulling down at the top reloads.
 */
export function PhoneShell({ children, badges }: { children: ReactNode; /** Counts on the tabs, by path. */ badges?: Record<string, number> }) {
  const { pathname } = useLocation();
  const tab = isPhoneTab(pathname);
  const main = useRef<HTMLElement>(null);
  useEffect(() => { main.current?.scrollTo(0, 0); }, [pathname]);
  const pull = usePullToRefresh(main);

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-background">
      <UnsavedChangesGuard />
      <DialogHost />
      <PullIndicator {...pull} />
      <main ref={main} className="flex-1 overflow-y-auto overscroll-contain">
        <div className={cn("mx-auto w-full max-w-2xl px-4", tab ? "pb-24" : "pb-6")}>{children}</div>
      </main>
      {tab && <PhoneBottomNav badges={badges} />}
    </div>
  );
}

/** The bottom tab bar, with an optional count badge per tab (e.g. tasks still to do). */
export function PhoneBottomNav({ badges = {} }: { badges?: Record<string, number> }) {
  return (
    <nav className="shrink-0 border-t bg-card pb-[env(safe-area-inset-bottom)]" aria-label="Pages">
      <div className="mx-auto grid max-w-2xl" style={{ gridTemplateColumns: `repeat(${PHONE_TABS.length}, minmax(0, 1fr))` }}>
        {PHONE_TABS.map(({ path, icon: Icon, label }) => (
          <NavLink key={path} to={path} end
            className={({ isActive }) => cn("flex min-h-16 flex-col items-center justify-center gap-1 text-xs", isActive ? "font-semibold text-foreground" : "font-medium text-muted-foreground")}>
            {({ isActive }) => (
              <>
                <span className={cn("relative flex h-8 w-14 items-center justify-center rounded-full", isActive && "bg-primary/15 text-primary")}>
                  <Icon className="h-6 w-6" />
                  {(badges[path] ?? 0) > 0 && (
                    <span className="absolute -right-0.5 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-bold text-white">{badges[path]}</span>
                  )}
                </span>
                {label}
              </>
            )}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}

export default PhoneShell;
