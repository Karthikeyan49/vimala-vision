import { AlertTriangle, Edit3, Eye, EyeOff, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { AccessLevel, AccessModule } from "@/types/mptv/accessControl";

/**
 * What a person may do with each module, as badges you click.
 *
 * The wide role/module grid this replaces was correct and unreadable: twenty-two
 * columns meant a horizontal scroll on every screen in the office, and the
 * question being asked — "what may THIS person open" — reads down a column you
 * cannot see all of. Here the modules sit in their sidebar sections, one badge
 * each, and a badge says its own answer: Edit, View or Hidden, in the colour and
 * the wording used everywhere else in the app.
 *
 * Clicking cycles Edit → View → Hidden, descending. That direction is the one
 * that matters: the form opens on what the person already has, and the common
 * edit is taking something away. Ascending would mean the first click on a
 * Hidden module handed over write access.
 */

const LEVELS: Array<{
  key: AccessLevel;
  label: string;
  icon: typeof Eye;
  className: string;
  hint: string;
}> = [
  {
    key: "edit",
    label: "Edit",
    icon: Edit3,
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
    hint: "Opens the page, and may create, change and delete inside it",
  },
  {
    key: "view",
    label: "View",
    icon: Eye,
    className: "bg-blue-50 text-blue-600 border-blue-200",
    hint: "Opens the page and reads it. Every save and delete is refused",
  },
  {
    key: "hidden",
    label: "Hidden",
    icon: EyeOff,
    className: "bg-gray-100 text-gray-500 border-gray-200",
    hint: "Not in their menu, and the API refuses its data even by typing the address",
  },
];

const meta = (level: AccessLevel) => LEVELS.find((l) => l.key === level) ?? LEVELS[2];

/** Hidden < View < Edit — the same order StaffAccess::LEVEL_RANK uses. */
const RANK: Record<AccessLevel, number> = { hidden: 0, view: 1, edit: 2 };

const nextLevel = (current: AccessLevel): AccessLevel =>
  LEVELS[(LEVELS.findIndex((l) => l.key === current) + 1) % LEVELS.length].key;

export interface ModulePermissionPickerProps {
  modules: AccessModule[];
  /** module_key => level. A key that is missing reads as Hidden. */
  value: Record<string, AccessLevel>;
  onChange: (next: Record<string, AccessLevel>) => void;
  /** Shows the badges but refuses every click — used while a save is in flight. */
  disabled?: boolean;
}

export function ModulePermissionPicker({ modules, value, onChange, disabled }: ModulePermissionPickerProps) {
  // Grouped in the catalogue's own order, which is sidebar order, so the list
  // reads the way the menu does rather than alphabetically.
  const sections: Array<{ label: string; items: AccessModule[] }> = [];
  for (const module of modules) {
    const section = sections.find((s) => s.label === module.section);
    if (section) section.items.push(module);
    else sections.push({ label: module.section, items: [module] });
  }

  const stored = (key: string): AccessLevel => value[key] ?? "hidden";

  /**
   * What this module actually resolves to — the server's answer, not the row.
   *
   * A page that draws another module's records is capped at that module
   * (StaffAccess::PAGE_OF): the Work Board cannot be more open than Tickets,
   * because it is the ticket queue. Showing the stored row instead would put
   * "Work Board: Edit" on screen next to a hidden Tickets and mean nothing.
   */
  const levelOf = (key: string): AccessLevel => {
    const own = stored(key);
    const parent = modules.find((m) => m.key === key)?.needs;
    if (!parent) return own;
    const ceiling = stored(parent);
    return RANK[own] > RANK[ceiling] ? ceiling : own;
  };

  const setOne = (key: string, level: AccessLevel) => onChange({ ...value, [key]: level });

  const setSection = (items: AccessModule[], level: AccessLevel) => {
    const next = { ...value };
    for (const item of items) next[item.key] = level;
    onChange(next);
  };

  const granted = modules.filter((m) => levelOf(m.key) !== "hidden").length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-card-foreground">Module Permissions</p>
        <p className="text-xs text-muted-foreground">Click a badge to cycle: Edit → View → Hidden</p>
      </div>

      <p className="text-xs text-muted-foreground">
        {granted} of {modules.length} modules open.{" "}
        <span className="text-card-foreground">View</span> lets them read the page but every
        save and delete inside it is refused — by the server, not just the menu.
      </p>

      <div className="space-y-3">
        {sections.map((section) => (
          <div key={section.label} className="rounded-lg border p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {section.label}
              </p>
              <div className="flex gap-1">
                {LEVELS.map((level) => (
                  <Button
                    key={level.key}
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={disabled}
                    className="h-6 px-1.5 text-xs text-muted-foreground"
                    onClick={() => setSection(section.items, level.key)}
                  >
                    All {level.label}
                  </Button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {section.items.map((module) => {
                const level = levelOf(module.key);
                const info = meta(level);
                const Icon = info.icon;
                // Held down by the module it reads — worth saying, because the
                // click did land and the badge simply cannot go any higher.
                const capped =
                  module.needs !== null && RANK[stored(module.key)] > RANK[level];
                const badge = (
                  <button
                    key={module.key}
                    type="button"
                    disabled={disabled}
                    onClick={() => setOne(module.key, nextLevel(level))}
                    className={cn(
                      "flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                      info.className,
                      disabled ? "cursor-not-allowed opacity-60" : "hover:brightness-95",
                    )}
                    title={
                      capped
                        ? `${module.label}: ${info.label} — this page reads ${module.needs_label}, `
                          + `so it can never be more open than ${module.needs_label} is. `
                          + `Raise ${module.needs_label} first.`
                        : `${module.label}: ${info.label} — ${info.hint}. Click to change.`
                    }
                    aria-label={
                      capped
                        ? `${module.label}: ${info.label}, limited by ${module.needs_label}.`
                        : `${module.label}: ${info.label}. ${info.hint}`
                    }
                  >
                    <Icon className="h-3 w-3 shrink-0" />
                    {module.label}
                    {/* The warning rides on the badge rather than a legend
                        underneath, so the caution is where the click is. */}
                    {module.warning && level !== "hidden" && (
                      <AlertTriangle className="h-3 w-3 shrink-0 text-amber-600" />
                    )}
                    {capped && <Lock className="h-3 w-3 shrink-0 text-muted-foreground" />}
                  </button>
                );

                const note = capped
                  ? `${module.label} reads ${module.needs_label}, so it stops where `
                    + `${module.needs_label} does. Raise ${module.needs_label} to raise this.`
                  : module.warning;
                if (!note) return badge;
                return (
                  <Tooltip key={module.key}>
                    <TooltipTrigger asChild>{badge}</TooltipTrigger>
                    <TooltipContent className="max-w-64">{note}</TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
