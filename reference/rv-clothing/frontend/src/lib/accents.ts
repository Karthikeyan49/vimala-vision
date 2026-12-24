/**
 * The one place a decorative colour is chosen.
 *
 * Everything decorative — a module tile, a stat card's icon chip — resolves
 * through here, so a subject keeps the same colour on every screen. Semantic
 * colour (a status, an overdue balance, a destructive action) is deliberately
 * NOT here: it lives on the semantic tokens and in StatusBadge.
 */

export type Accent = "violet" | "amber" | "emerald" | "rose" | "teal" | "indigo" | "slate" | "orange" | "brand";

export interface AccentClasses {
  /** Tinted surface, for an icon chip or a tile background. */
  tile: string;
  /** Icon / text on that tint. */
  icon: string;
  /** Border to pair with `tile`. */
  border: string;
}

export const ACCENTS: Record<Accent, AccentClasses> = {
  /** The logo's navy: the same colour as the main buttons and the selected sidebar item. */
  brand: { tile: "bg-primary/10", icon: "text-primary", border: "border-primary/25" },
  violet: {
    tile: "bg-violet-50 dark:bg-violet-500/10",
    icon: "text-violet-600 dark:text-violet-400",
    border: "border-violet-200 dark:border-violet-500/20",
  },
  amber: {
    tile: "bg-amber-50 dark:bg-amber-500/10",
    icon: "text-amber-600 dark:text-amber-400",
    border: "border-amber-200 dark:border-amber-500/20",
  },
  emerald: {
    tile: "bg-emerald-50 dark:bg-emerald-500/10",
    icon: "text-emerald-600 dark:text-emerald-400",
    border: "border-emerald-200 dark:border-emerald-500/20",
  },
  rose: {
    tile: "bg-rose-50 dark:bg-rose-500/10",
    icon: "text-rose-600 dark:text-rose-400",
    border: "border-rose-200 dark:border-rose-500/20",
  },
  orange: {
    tile: "bg-orange-50 dark:bg-orange-500/10",
    icon: "text-orange-600 dark:text-orange-400",
    border: "border-orange-200 dark:border-orange-500/20",
  },
  teal: {
    tile: "bg-teal-50 dark:bg-teal-500/10",
    icon: "text-teal-600 dark:text-teal-400",
    border: "border-teal-200 dark:border-teal-500/20",
  },
  indigo: {
    tile: "bg-indigo-50 dark:bg-indigo-500/10",
    icon: "text-indigo-600 dark:text-indigo-400",
    border: "border-indigo-200 dark:border-indigo-500/20",
  },
  slate: {
    tile: "bg-slate-100 dark:bg-slate-500/10",
    icon: "text-slate-600 dark:text-slate-400",
    border: "border-slate-200 dark:border-slate-500/20",
  },
};
