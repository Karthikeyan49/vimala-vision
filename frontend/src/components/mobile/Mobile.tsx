import type { ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, Loader2, MapPin, Search, X, type LucideIcon } from "lucide-react";
import { isPhoneTab } from "@/lib/phoneApps";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

/*
 * The phone apps' building blocks (from diamond-fencing's branch app), laid out the way everyday
 * apps are: a coloured bar on top with a back arrow, plain full-width lists, filter chips, a round
 * search box, one big "+" button for the main action, and the page's buttons at the end of the screen.
 * Used by every page under /staff-app, /unit-app and /stall-app (lib/phoneApps.ts).
 */

/** The bar on top: back arrow (a path, or -1 for the previous screen), title, and buttons on the right. */
export function TopBar({ title, sub, back, right }: { title: ReactNode; sub?: ReactNode; back?: string | number; right?: ReactNode }) {
  const navigate = useNavigate();
  return (
    <header className="sticky top-0 z-20 -mx-4 mb-3 flex min-h-14 items-center gap-1 bg-primary px-2 pt-[env(safe-area-inset-top)] text-primary-foreground shadow-sm">
      {back !== undefined ? (
        <button type="button" aria-label="Back" title="Back" onClick={() => (typeof back === "number" ? navigate(back) : navigate(back))}
          className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-white/15 active:bg-white/20">
          <ArrowLeft className="h-6 w-6" />
        </button>
      ) : <span className="w-2" />}
      <div className="min-w-0 flex-1 py-2">
        <h1 className="truncate text-lg font-semibold leading-tight">{title}</h1>
        {sub ? <p className="truncate text-xs opacity-85">{sub}</p> : null}
      </div>
      {right ? <div className="flex shrink-0 items-center">{right}</div> : null}
    </header>
  );
}

/** Good morning / afternoon / evening, by the phone's clock. */
export const greeting = (d = new Date()) => (d.getHours() < 12 ? "Good morning" : d.getHours() < 17 ? "Good afternoon" : "Good evening");

/**
 * The big coloured top of a main (tab) screen: a small line, a large title, the place as a chip,
 * a circle on the right, and room underneath for the screen's headline figures.
 */
export function HeroBar({ eyebrow, title, place, right, children, className, back }: { eyebrow?: ReactNode; title: ReactNode; place?: ReactNode; right?: ReactNode; children?: ReactNode; className?: string; back?: string }) {
  return (
    <header className={cn("relative -mx-4 mb-1 overflow-hidden rounded-b-[28px] bg-gradient-to-b from-sky to-sky-dark px-5 pb-6 pt-[calc(env(safe-area-inset-top)+1.25rem)] text-white shadow-[0_8px_24px_-12px_hsl(var(--primary)/0.7)]", className)}>
      <span aria-hidden className="pointer-events-none absolute -right-12 -top-16 h-44 w-44 rounded-full bg-white/10" />
      <span aria-hidden className="pointer-events-none absolute -bottom-20 -left-10 h-40 w-40 rounded-full bg-white/[0.06]" />
      <div className="relative flex items-center gap-3">
        {back ? <Link to={back} aria-label="Back" className="-ml-2 flex h-10 w-10 shrink-0 items-center justify-center self-start rounded-full active:bg-white/20"><ArrowLeft className="h-6 w-6" /></Link> : null}
        <div className="min-w-0 flex-1">
          {eyebrow ? <p className="truncate text-sm text-white/80">{eyebrow}</p> : null}
          <h1 className="line-clamp-2 break-words text-2xl font-bold leading-tight tracking-tight">{title}</h1>
          {place ? <p className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-medium"><MapPin className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{place}</span></p> : null}
        </div>
        {right ? <div className="flex shrink-0 items-center gap-1">{right}</div> : null}
      </div>
      {children ? <div className="relative mt-5">{children}</div> : null}
    </header>
  );
}

/** Headline figures inside a HeroBar: 2–3 white tiles. */
export function HeroStats({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
      {items.map((i) => (
        <div key={i.label} className="min-w-0 rounded-2xl bg-white/15 px-3 py-2.5">
          <p className="break-words text-xl font-bold tabular-nums leading-tight">{i.value}</p>
          <p className="truncate text-[11px] text-white/80">{i.label}</p>
        </div>
      ))}
    </div>
  );
}

/** A person's first letters in a light ring, for the coloured header; a link when given one. */
export function HeroAvatar({ name, to }: { name?: string | null; to?: string }) {
  const letters = (name ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";
  const cls = "flex h-12 w-12 items-center justify-center rounded-full bg-white/20 text-base font-semibold ring-2 ring-white/40";
  return to ? <Link to={to} aria-label="Me" className={cls}>{letters}</Link> : <span className={cls}>{letters}</span>;
}

/** A round icon button for the top bar. */
export function BarButton({ icon: Icon, label, onClick, to }: { icon: LucideIcon; label: string; onClick?: () => void; to?: string }) {
  const cls = "flex h-11 w-11 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-white/15 active:bg-white/20";
  return to
    ? <Link to={to} aria-label={label} title={label} className={cls}><Icon className="h-5 w-5" /></Link>
    : <button type="button" aria-label={label} title={label} onClick={onClick} className={cls}><Icon className="h-5 w-5" /></button>;
}

const TONE = {
  primary: "bg-primary/10 text-primary",
  success: "bg-success/10 text-success",
  warning: "bg-warning/15 text-warning",
  danger: "bg-destructive/10 text-destructive",
  muted: "bg-muted text-muted-foreground",
  violet: "bg-violet-500/10 text-violet-600 dark:text-violet-300",
  sky: "bg-secondary text-secondary-foreground",
} as const;
export type Tone = keyof typeof TONE;
const PEOPLE: Tone[] = ["primary", "success", "violet", "sky", "warning"];

/** The circle at the start of a row: an icon, or a person's first letters in a colour of their own. */
export function Avatar({ name, icon: Icon, tone, size = "md" }: { name?: string | null; icon?: LucideIcon; tone?: Tone; size?: "md" | "lg" }) {
  const letters = (name ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";
  const t = tone ?? PEOPLE[[...(name ?? "")].reduce((s, c) => s + c.charCodeAt(0), 0) % PEOPLE.length];
  return (
    <span className={cn("flex shrink-0 items-center justify-center rounded-full font-semibold", TONE[t], size === "lg" ? "h-16 w-16 text-xl" : "h-11 w-11 text-sm")}>
      {Icon ? <Icon className={size === "lg" ? "h-7 w-7" : "h-5 w-5"} /> : letters}
    </span>
  );
}

/** A full-width list, like a chat list. */
export function List({ title, children }: { title?: ReactNode; children: ReactNode }) {
  return (
    <section>
      {title ? <h2 className="px-1 pb-1.5 pt-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h2> : null}
      <div className="-mx-4 divide-y border-y bg-card">{children}</div>
    </section>
  );
}

/**
 * One row: the circle, the title with a small right-hand note (a date, an amount), and a second
 * line with a status at its end — the shape of a chat in WhatsApp.
 */
export function Row({ to, onClick, avatar, title, meta, sub, end }: {
  to?: string; onClick?: () => void; avatar?: ReactNode; title: ReactNode; meta?: ReactNode; sub?: ReactNode; end?: ReactNode;
}) {
  const body = (
    <>
      {avatar}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <p className="min-w-0 flex-1 truncate font-medium text-foreground">{title}</p>
          {meta ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{meta}</span> : null}
        </div>
        {sub || end ? (
          <div className="mt-0.5 flex items-center gap-2">
            <div className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{sub}</div>
            {end ? <div className="shrink-0">{end}</div> : null}
          </div>
        ) : null}
      </div>
    </>
  );
  const cls = cn(
    "flex min-h-[4.5rem] w-full items-center gap-3 px-4 py-3 text-left transition-colors",
    (to || onClick) && "cursor-pointer hover:bg-muted/40 active:bg-muted/70",
  );
  if (to) return <Link to={to} className={cls}>{body}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cls}>{body}</button>;
  return <div className={cls}>{body}</div>;
}

/** A small coloured status label. */
export function Pill({ tone = "muted", icon: Icon, children }: { tone?: Tone; icon?: LucideIcon; children: ReactNode }) {
  return <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium", TONE[tone])}>{Icon ? <Icon className="h-3 w-3" /> : null}{children}</span>;
}

/** A count in a circle (unread-style). */
export function Count({ n }: { n: number }) {
  if (!n) return null;
  return <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-bold text-primary-foreground">{n}</span>;
}

/** Filter chips under the top bar (All / Waiting / Done …). */
export function Chips<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; count?: number }[] }) {
  return (
    <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-3 [scrollbar-width:none]" role="tablist">
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button key={o.value} type="button" role="tab" aria-selected={on} onClick={() => onChange(o.value)}
            className={cn("flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-4 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              on ? "border-primary bg-primary font-semibold text-primary-foreground shadow-sm" : "border-input bg-card font-medium text-foreground hover:border-primary/60 hover:bg-muted")}>
            {o.label}{o.count !== undefined ? <span className={cn("shrink-0 rounded-full px-1.5 py-0.5 text-xs tabular-nums", on ? "bg-primary-foreground/20 text-primary-foreground" : "bg-muted text-muted-foreground")}>{o.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** The round search box. */
export function SearchBox({ value, onChange, placeholder = "Search", autoFocus, onHero }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; onHero?: boolean }) {
  return (
    <div className={cn("relative", onHero ? "" : "mb-3")}>
      <Search className={cn("pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2", onHero ? "text-primary" : "text-muted-foreground")} />
      <input type="search" autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
        className={cn("h-12 w-full rounded-full border-0 pl-12 pr-11 text-base outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none", onHero ? "paper bg-white text-foreground shadow-sm focus:ring-2 focus:ring-white/60" : "bg-muted focus:ring-2 focus:ring-primary/40")} />
      {value ? (
        <button type="button" aria-label="Clear search" onClick={() => onChange("")} className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground active:bg-background">
          <X className="h-5 w-5" />
        </button>
      ) : null}
    </div>
  );
}

/** The one big button for the screen's main job, bottom right (above the tabs). */
export function Fab({ to, onClick, icon: Icon, label }: { to?: string; onClick?: () => void; icon: LucideIcon; label: string }) {
  const tab = isPhoneTab(useLocation().pathname);
  const cls = cn("fixed right-[max(1rem,calc((100vw-42rem)/2_+_1rem))] z-30 flex h-14 items-center gap-2 rounded-2xl bg-primary px-5 text-base font-semibold text-primary-foreground shadow-lg active:brightness-95",
    tab ? "bottom-[calc(5rem+env(safe-area-inset-bottom))]" : "bottom-[calc(1.25rem+env(safe-area-inset-bottom))]");
  return (
    <>
      {/* Room under the list so the button never covers the last row. */}
      <div className="h-20" aria-hidden />
      {to ? <Link to={to} className={cls}><Icon className="h-6 w-6" /> {label}</Link>
        : <button type="button" onClick={onClick} className={cls}><Icon className="h-6 w-6" /> {label}</button>}
    </>
  );
}

/** The screen's buttons, at the end of the screen after its content (not floating — owner, 15 Nov 2026). */
export function ActionBar({ children }: { children: ReactNode }) {
  return (
    <div className="border-t bg-card pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3">
      <div className="mx-auto max-w-2xl px-4">{children}</div>
    </div>
  );
}

/** A white card block with an optional heading — for detail screens. */
export function Block({ title, icon: Icon, right, children, className }: { title?: ReactNode; icon?: LucideIcon; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("overflow-hidden rounded-2xl border bg-card", className)}>
      {title ? (
        <div className="flex items-center gap-2 px-4 pb-1 pt-3">
          {Icon ? <Icon className="h-4 w-4 text-muted-foreground" /> : null}
          <h2 className="flex-1 text-sm font-semibold text-muted-foreground">{title}</h2>
          {right}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Label / value lines inside a Block. */
export function BlockFacts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="divide-y">
      {items.map(([k, v]) => (
        <div key={k} className="flex items-baseline justify-between gap-3 px-4 py-2.5">
          <dt className="text-sm text-muted-foreground">{k}</dt>
          <dd className="text-right text-sm font-medium">{v === null || v === undefined || v === "" ? "—" : v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A big, thumb-sized primary button for phone forms. */
export function BigButton({ children, onClick, disabled, busy, variant = "primary", type = "button", title }: { children: ReactNode; onClick?: () => void; disabled?: boolean; busy?: boolean; variant?: "primary" | "outline" | "danger"; type?: "button" | "submit"; title?: string }) {
  const off = Boolean(disabled || busy);
  return (
    <button type={type} onClick={onClick} disabled={off} title={title ?? (disabled && !busy ? "Unavailable" : undefined)}
      className={cn("flex min-h-14 w-full items-center justify-center gap-2 whitespace-normal rounded-2xl px-4 py-2 text-center text-base font-semibold leading-tight transition-colors",
        off ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        variant === "primary" && cn("bg-primary text-primary-foreground", !off && "hover:bg-primary/90 active:brightness-95"),
        variant === "outline" && cn("border-2 border-primary/35 bg-primary/10 text-accent-foreground dark:border-primary/45 dark:bg-primary/15", !off && "hover:border-primary/60 hover:bg-primary/[0.16] dark:hover:border-primary/70 dark:hover:bg-primary/25 active:bg-primary/20"),
        variant === "danger" && cn("bg-destructive text-destructive-foreground", !off && "hover:bg-destructive/90 active:brightness-95"))}>
      {busy && <Loader2 className="h-5 w-5 animate-spin" />}{children}
    </button>
  );
}

export function Loading() {
  return <div className="flex justify-center py-16"><Loader2 className="h-7 w-7 animate-spin text-primary" /></div>;
}

/** Nothing to show: a big icon, one line, and maybe a button. */
export function Empty({ icon: Icon, text, action }: { icon: LucideIcon; text: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
      <span className="flex h-20 w-20 items-center justify-center rounded-full bg-muted"><Icon className="h-10 w-10 text-muted-foreground" /></span>
      <p className="text-base text-muted-foreground">{text}</p>
      {action}
    </div>
  );
}

/** The date (12-10-2026), "Yesterday", or the time for today — as chat lists show it. */
export function shortDate(v: string | null | undefined): string {
  if (!v) return "";
  const d = new Date(v.length === 10 ? `${v}T00:00:00` : v.replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  if (v.length > 10 && d.toDateString() === now.toDateString()) return d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return formatDate(d);
}
