import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ACCENTS, type Accent } from "@/lib/accents";
import { cn } from "@/lib/utils";

/**
 * One figure: its name and a tinted icon on top, the number, then one short line about it. The icon's colour tells
 * the cards of a row apart and nothing else: good and bad are `tone`, on the number itself.
 */
export function StatCard({ title, value, subtitle, icon: Icon, accent = "brand", tone = "default", className }: {
  title: string;
  value: ReactNode;
  subtitle?: ReactNode;
  icon?: LucideIcon;
  /** Defaults to the brand navy. */
  accent?: Accent;
  tone?: "default" | "warn" | "good";
  className?: string;
}) {
  const a = ACCENTS[accent];
  return (
    <div data-stat-card="" className={cn("min-w-0 rounded-xl border bg-card p-5 shadow-sm", className)}>
      <div className="flex items-center justify-between gap-3">
        <p data-stat-label="" className="min-w-0 text-sm text-muted-foreground">{title}</p>
        {Icon && <div data-stat-icon="" className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-xl", a.tile, a.icon)}><Icon className="h-5 w-5" aria-hidden /></div>}
      </div>
      <p className={cn("eco-nums mt-1 break-words text-2xl font-bold text-card-foreground", tone === "warn" && "text-warning", tone === "good" && "text-success")}>{value}</p>
      {subtitle !== undefined && <p className="mt-1 text-xs text-muted-foreground">{subtitle || "\u00A0"}</p>}
    </div>
  );
}
