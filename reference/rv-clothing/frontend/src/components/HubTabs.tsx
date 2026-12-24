import { Fragment } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { activeTab, HUBS, hubTabsFor, type HubKey } from "@/lib/hubs";
import { cn } from "@/lib/utils";

/**
 * The tab strip drawn above every page of a hub (ADR-15). Each tab is a link
 * to its own route, so the address bar, the back button and old links all keep
 * working.
 *
 * Every module here lists its screens in the sidebar instead (`pages: true`),
 * so this strip is drawn only for a hub that opts out.
 */
export function HubTabs({ hub }: { hub: HubKey }) {
  const { permissions } = useAuth();
  const { pathname } = useLocation();
  const def = HUBS[hub];
  const tabs = hubTabsFor(hub, permissions);
  const current = activeTab(tabs, pathname);
  if (tabs.length < 2) return null;

  return (
    // Wraps rather than scrolls: every page stays in sight on a laptop.
    <nav aria-label={`${def.title} pages`}>
      <ol className="flex flex-wrap items-center gap-1">
        {tabs.map((t) => {
          const active = current?.url === t.url;
          const Icon = t.icon;
          return (
            <Fragment key={t.url}>
              <li className="max-w-full">
                <Link
                  to={t.url}
                  title={t.description}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex max-w-full cursor-pointer items-center gap-2 whitespace-nowrap max-sm:whitespace-normal rounded-lg border px-2.5 py-1.5 text-sm leading-tight transition-colors",
                    active
                      ? "border-primary bg-primary font-semibold text-primary-foreground shadow-sm"
                      : "border-input bg-card font-medium text-foreground hover:border-primary/50 hover:bg-muted",
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{t.title}</span>
                </Link>
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
