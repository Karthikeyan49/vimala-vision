import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/SearchSelect";

/**
 * One filter on a list page: an icon, the current choice, and a chevron.
 *
 * The icon is what makes a row of these readable. Five dropdowns that all say
 * "All …" are five identical grey pills until each one carries the mark of what
 * it filters — a hub pin, a map, a set-top box — and then the row can be
 * scanned rather than read.
 *
 * `all` is the value meaning "no filter". It is a real option rather than an
 * empty string because the trigger has to be able to say "All hubs" when
 * nothing is chosen, and because clearing a filter should be one click in the
 * same list rather than a separate × somewhere else.
 */
export interface FilterSelectOption {
  value: string;
  label: string;
}

export function FilterSelect({
  icon: Icon,
  value,
  onChange,
  allLabel,
  options,
  className,
  ariaLabel,
}: {
  icon: LucideIcon;
  value: string | undefined;
  onChange: (value: string) => void;
  /** What the "no filter" choice reads as — "All hubs", "All statuses". */
  allLabel: string;
  options: FilterSelectOption[];
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <Select value={value || "all"} onValueChange={onChange}>
      <SelectTrigger
        aria-label={ariaLabel ?? allLabel}
        className={cn(
          "min-h-10 h-auto w-auto max-w-full min-w-[9.5rem] cursor-pointer gap-2 rounded-lg border-input bg-card px-3 text-sm font-normal leading-tight transition-colors hover:border-primary/60",
          className,
        )}
      >
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <SelectValue placeholder={allLabel} />
      </SelectTrigger>
      <SelectContent className="max-h-72" searchPlaceholder={`Search ${allLabel.replace(/^All /, "")}…`}>
        <SelectItem value="all">{allLabel}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export default FilterSelect;
