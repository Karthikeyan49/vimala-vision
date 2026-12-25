import { useContext, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { StatCard } from "@/components/StatCard";
import type { Accent } from "@/lib/accents";
import { cn } from "@/lib/utils";
import { InPanelContext, InRecordContext } from "@/lib/panelContext";
import { figureIcon } from "./sectionIcon";

export interface Figure {
  label: string;
  value: ReactNode;
  tone?: "default" | "warn" | "good";
  /** One short line under the number ("₹6,250.00 GST inside"). */
  sub?: ReactNode;
  /** Left out: chosen from the label. */
  icon?: LucideIcon;
}

const HUES: Accent[] = ["brand", "violet", "emerald", "amber"];

/** The key figures: number cards on a record (four fit best), one quiet strip above a list. */
export function FigureRow({ items, className }: { items: Figure[]; className?: string }) {
  const inRecord = useContext(InRecordContext);
  const nested = useContext(InPanelContext);
  if (!items.length) return null;
  if (inRecord && !nested) {
    const withSub = items.some((i) => i.sub !== undefined && i.sub !== null);
    return (
      <div data-detail-stats="" data-figure-row="" data-count={items.length} className={className}>
        {items.map((i, n) => (
          <StatCard key={i.label} title={i.label} value={i.value} tone={i.tone} icon={i.icon ?? figureIcon(i.label, i.value)} accent={HUES[n % 4]} subtitle={withSub ? i.sub ?? "" : undefined} />
        ))}
      </div>
    );
  }
  return (
    <div data-figure-row="" className={cn("grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border sm:flex sm:flex-wrap", className)}>
      {items.map((i) => (
        <div key={i.label} className="min-w-0 bg-card px-4 py-2.5 last:odd:col-span-2 sm:min-w-[8.5rem] sm:flex-1">
          <p className="text-xs text-muted-foreground">{i.label}</p>
          <p className={cn("mt-0.5 break-words text-lg font-semibold tabular-nums", i.tone === "warn" && "text-warning", i.tone === "good" && "text-success")}>{i.value}</p>
          {i.sub && <p className="text-xs text-muted-foreground">{i.sub}</p>}
        </div>
      ))}
    </div>
  );
}

export default FigureRow;
