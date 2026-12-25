import type { ReactNode } from "react";
import "@/styles/record-list.css";

/**
 * The register's tab strip (`data-list-tabs` in record-list.css): it sits on
 * the top edge of the list card placed straight after it, and each tab
 * carries its count, since the count is what decides which tab to open.
 * Put the strip and the card in one wrapper so the page's spacing does not
 * push them apart.
 */
export interface ListTab {
  value: string;
  label: string;
  count?: number;
  /** Optional cluster label above contiguous tabs, with a divider between groups. */
  group?: string;
  /** Visual emphasis for the count badge (e.g. red alert count on Needs replenishing). */
  badgeTone?: "default" | "danger";
}

export function ListTabs({
  value,
  onValueChange,
  tabs,
  ariaLabel,
  action,
}: {
  value: string;
  onValueChange: (value: string) => void;
  tabs: ListTab[];
  ariaLabel: string;
  action?: ReactNode;
}) {
  const hasGroups = tabs.some((t) => t.group !== undefined);
  const groups: { key: string; label?: string; items: ListTab[] }[] = [];
  if (hasGroups) {
    for (const t of tabs) {
      const prev = groups[groups.length - 1];
      if (prev && prev.label === t.group) prev.items.push(t);
      else groups.push({ key: `${groups.length}:${t.group ?? ""}`, label: t.group, items: [t] });
    }
  }

  const renderTab = (t: ListTab) => (
    <button key={t.value} type="button" role="tab" aria-selected={t.value === value} onClick={() => onValueChange(t.value)}>
      <span className="min-w-0 break-words">{t.label}</span>
      {t.count !== undefined && <span data-list-tab-count="" data-tone={t.badgeTone ?? "default"}>{t.count}</span>}
    </button>
  );

  return (
    <div data-list-tabs="">
      <div role="tablist" className="flex max-w-full flex-wrap" aria-label={ariaLabel} data-grouped={hasGroups ? "true" : undefined}>
        {hasGroups
          ? groups.map((g, i) => (
              // A second group starts after a gap in the same strip; its name is for screen readers. A caption row of
              // its own over each group made two uneven storeys of tabs.
              <div key={g.key} role="presentation" className={i ? "border-l-4" : undefined} data-list-tab-group={g.label ?? ""} title={g.label}>
                {g.label && <span data-list-tab-group-label="" className="sr-only">{g.label}</span>}
                {g.items.map(renderTab)}
              </div>
            ))
          : tabs.map(renderTab)}
      </div>
      {action}
    </div>
  );
}

export default ListTabs;
