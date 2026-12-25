import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowDownRight, ArrowUpRight, type LucideIcon } from "lucide-react";
import { ACCENTS, type Accent } from "@/lib/accents";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

/** One figure: what it is, the number, how it compares, and the page behind it. */
export function Figure({ title, value, note, hint, icon: Icon, accent = "brand", to, now = 0, before, against, foot }: {
  title: string; value: string; note?: ReactNode; /** What the figure counts, on pointing at it. */ hint?: string; icon: LucideIcon; accent?: Accent; to?: string | null;
  now?: number; before?: number; /** "the day before": the period it is compared with. */ against?: string; /** The last line when it is not compared. */ foot?: string;
}) {
  const a = ACCENTS[accent];
  const change = before && before > 0 ? Math.round(((now - before) / before) * 100) : null;
  const Arrow = (change ?? 0) >= 0 ? ArrowUpRight : ArrowDownRight;
  const body = (
    <>
      <span className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-muted-foreground">{title}</span>
        <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg", a.tile, a.icon)}><Icon className="h-[1.1rem] w-[1.1rem]" aria-hidden /></span>
      </span>
      <span className="mt-1.5 break-words text-xl font-semibold leading-tight tabular-nums text-card-foreground sm:text-[1.75rem]">{value}</span>
      <span className="mb-3 mt-0.5 text-xs text-muted-foreground">{note ?? "\u00a0"}</span>
      <span className="mt-auto flex min-w-0 flex-wrap items-center gap-x-1.5 border-t pt-2.5 text-xs text-muted-foreground">
        {change === null || !against ? foot : (
          <>
            <span className={cn("inline-flex shrink-0 items-center gap-0.5 font-semibold", change === 0 ? "text-muted-foreground" : change > 0 ? "text-success" : "text-destructive")}>
              {change !== 0 && <Arrow className="h-3.5 w-3.5" aria-hidden />}{change === 0 ? "Same" : `${Math.abs(change).toLocaleString("en-IN")}% ${change > 0 ? "more" : "less"}`}
            </span>{" "}
            <span title={`${inr(before)} ${against}`}>{change === 0 ? "as" : "than"} {against}</span>
          </>
        )}
      </span>
    </>
  );
  const look = "flex min-w-0 flex-col rounded-xl border bg-card p-3.5 transition-colors sm:p-5";
  return to
    ? <Link to={to} title={hint} data-stat-card="" className={cn(look, "hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}>{body}</Link>
    : <div title={hint} data-stat-card="" className={look}>{body}</div>;
}

export interface BarRow { key: string; name: string; value: number; note?: string; to: string }

/** Names with their amount and a thin bar, the largest first. A row opens the report of that name. */
export function BarRows({ rows, empty }: { rows: BarRow[]; empty: string }) {
  const most = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="space-y-3.5">
      {rows.map((r) => (
        <li key={r.key}>
          <Link to={r.to} className="block rounded-sm text-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className="flex items-baseline justify-between gap-3"><span className="truncate font-medium" title={r.name}>{r.name}</span><span className="shrink-0 font-semibold tabular-nums">{inr(r.value, 0)}</span></span>
            <span className="mt-1.5 flex items-center gap-3">
              <span className="h-2 flex-1 rounded-full bg-muted" aria-hidden><span className="block h-full rounded-full" style={{ width: `${(Math.max(0, r.value) / most) * 100}%`, background: "var(--viz-1)" }} /></span>
              {r.note && <span className="w-20 shrink-0 text-right text-xs text-muted-foreground">{r.note}</span>}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
