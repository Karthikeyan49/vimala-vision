import type { ReactNode } from "react";
import { Package, type LucideIcon } from "lucide-react";
import { FieldGroup } from "@/components/forms";
import { FormPageContext } from "@/lib/panelContext";
import { LineEditor } from "./LineEditor";
import { flatNodes, isA } from "./flatNodes";

/** One card of a form: an icon tile, a name, what it is for, then the fields. Fields inside a FieldGroup get it by themselves. */
export function FormSection({ title, hint, icon: Icon, action, children }: { title?: ReactNode; hint?: ReactNode; icon?: LucideIcon; action?: ReactNode; children: ReactNode }) {
  return (
    <section data-form-section="">
      {title && (
        <div data-form-section-heading="">
          {Icon && <span data-form-section-icon="" aria-hidden="true"><Icon className="h-5 w-5" /></span>}
          <div className="min-w-0 flex-1"><h2>{title}</h2>{hint && <p>{hint}</p>}</div>
          {action}
        </div>
      )}
      <FormPageContext.Provider value={false}>{children}</FormPageContext.Provider>
    </section>
  );
}

/**
 * Puts a form's fields in cards without the form having to say so: each FieldGroup is one, a line table is "Items",
 * and the loose fields between them share one. The first is named "Details" when no FieldGroup names it.
 */
export function FormSections({ children, icon }: { children: ReactNode; icon: LucideIcon }) {
  // A card is known by the group before it, so a warning or a field that appears does not draw the others again.
  const cards: { key: string; nodes: ReactNode[]; lines?: boolean; own?: boolean }[] = [];
  let after = "start";
  for (const n of flatNodes(children)) {
    const key = String((n as { key?: unknown }).key ?? cards.length);
    if (isA(n, FieldGroup)) { cards.push({ key, nodes: [n], own: true }); after = key; continue; }
    if (isA(n, LineEditor)) { cards.push({ key, nodes: [n], lines: true }); after = key; continue; }
    const last = cards[cards.length - 1];
    if (last && !last.own) last.nodes.push(n); else cards.push({ key: `after ${after}`, nodes: [n] });
  }
  return (
    <FormPageContext.Provider value>
      {cards.map((c, i) => (c.own
        ? c.nodes
        : <FormSection key={c.key} title={c.lines ? "Items" : i === 0 ? "Details" : undefined} icon={c.lines ? Package : icon}>{c.nodes}</FormSection>))}
    </FormPageContext.Provider>
  );
}

/** What the form comes to, beside it: a few lines of label and value, the last one `strong`, then an optional note. */
export function FormSummary({ title = "Summary", rows, children }: { title?: string; rows?: { label: ReactNode; value: ReactNode; strong?: boolean }[]; children?: ReactNode }) {
  return (
    <section data-form-section="" data-form-summary="">
      <div data-form-section-heading=""><h2>{title}</h2></div>
      {!!rows?.length && (
        <dl className="space-y-2 text-sm">
          {rows.map((r, i) => (
            <div key={i} className={r.strong ? "flex justify-between gap-4 border-t pt-3 text-base font-semibold" : "flex justify-between gap-4"}>
              <dt className={r.strong ? undefined : "text-muted-foreground"}>{r.label}</dt>
              <dd className={r.strong ? "tabular-nums text-primary" : "tabular-nums"}>{r.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {children}
    </section>
  );
}
