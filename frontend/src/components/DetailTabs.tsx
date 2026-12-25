import type { LucideIcon } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

export interface DetailTab {
  value: string;
  label: string;
  icon?: LucideIcon;
  /** Shown beside the label — how many rows the tab holds. */
  count?: number;
}

/**
 * The tab bar of a record page: a bordered strip of
 * icon + label tabs, the active one underlined in the page's primary. Pages
 * render their own content for `value`, as they did with UnderlineTabs.
 */
export function DetailTabs({
  value,
  onValueChange,
  tabs,
  ariaLabel = "Record details",
}: {
  value: string;
  onValueChange: (value: string) => void;
  tabs: DetailTab[];
  ariaLabel?: string;
}) {
  return (
    <Tabs value={value} onValueChange={onValueChange}>
      <TabsList data-detail-tabs="" aria-label={ariaLabel}
        className="flex h-12 min-h-12 w-full flex-nowrap items-stretch justify-start overflow-x-auto rounded-lg border border-input bg-card p-0 text-foreground">
        {tabs.map(({ value: v, label, icon: Icon, count }) => (
          <TabsTrigger key={v} value={v}
            className="group h-auto shrink-0 cursor-pointer gap-2 whitespace-nowrap rounded-none border-b-2 border-transparent border-r border-r-border/60 last:border-r-0 px-4 text-xs font-medium text-foreground/80 transition-colors hover:border-b-border hover:bg-muted/70 hover:text-foreground data-[state=active]:border-b-primary data-[state=active]:bg-primary/[0.07] data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none">
            {Icon && <Icon className="h-4 w-4 shrink-0" aria-hidden />}
            <span>{label}</span>
            {count !== undefined && <span data-tab-count="" className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[0.68rem] tabular-nums text-muted-foreground group-data-[state=active]:bg-primary/15 group-data-[state=active]:text-primary">{count}</span>}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

export default DetailTabs;
