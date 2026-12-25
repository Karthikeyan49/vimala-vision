import { Fragment, cloneElement, useContext, useEffect, type ReactElement, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { Loader2, type LucideIcon } from "lucide-react";
import { DetailTabs } from "@/components/DetailTabs";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { setTabTitle } from "@/lib/workspaceTabs";
import { cn } from "@/lib/utils";
import { FigureRow, type Figure } from "./FigureRow";
import { MiniTable } from "./MiniTable";
import { NextStepBanner } from "./NextStepBanner";
import { PageHead, type HeadFact } from "./PageHead";
import { InPanelContext, InRecordContext } from "@/lib/panelContext";
import { DrawerSection, Panel } from "./Panel";
import { Pipeline } from "./Pipeline";
import { flatNodes, isA, isTag } from "./flatNodes";
import { RecordSurfaceContext, useRecordSurface } from "./recordSurface";
import "@/styles/record-detail.css";

export { DrawerSection } from "./Panel";
export { MiniTable } from "./MiniTable";

export interface RecordDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  subtitle?: ReactNode;
  badge?: ReactNode;
  /** Every button of the record. The bar shows about three and folds the rest under "More". */
  actions?: ReactNode;
  /** What this record waits for now: a <NextStepBanner>, drawn as the last line of the progress box. */
  next?: ReactNode;
  /** Left out: the icon its list has in the menu. */
  icon?: LucideIcon;
  /** The small line over the title ("Made by Karthi"). */
  eyebrow?: ReactNode;
  /** Up to four facts under the name (deliver to, expected, mobile). */
  facts?: HeadFact[];
  /** The number cards; four fit best. Or write a <FigureRow> among the children. */
  figures?: Figure[];
  /** The right column. Or let the children go there by themselves: see arrange(). */
  side?: ReactNode;
  loading?: boolean;
  error?: string | null;
  wide?: boolean;
  children?: ReactNode;
}

/**
 * A record's details, written once. Under <RecordRoute> (components/erp/recordSurface.tsx) it draws itself as a
 * full page — the default for a record opened from a list; anywhere else it is the right-side drawer, kept for
 * small records and quick looks (docs/UI-COMPONENT-GUIDE.md §3). Both have the same parts in the same order: header,
 * number cards, progress with the next step, then the items on the left and details, notes and history on the right.
 * Its actions open their own dialogs on top.
 */
export function RecordDrawer({ open, onOpenChange, title, subtitle, badge, actions, next, icon, eyebrow, facts, figures, side, loading, error, wide = false, children }: RecordDrawerProps) {
  const page = useRecordSurface();
  const { pathname } = useLocation();
  const tabTitle = typeof title === "string" ? title : null;
  useEffect(() => { if (page && tabTitle) setTabTitle(pathname, tabTitle); }, [page, tabTitle, pathname]);

  const head = { title, badge, subtitle, actions, icon, eyebrow, facts: loading || error ? undefined : facts };
  const body = loading ? (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
  ) : error ? (
    <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
  ) : <RecordBody next={next} figures={figures} side={side}>{children}</RecordBody>;

  if (page) {
    if (!open) return null;
    return (
      <RecordSurfaceContext.Provider value={null}>
        <div className="record-detail space-y-5">
          <PageHead kind="record" {...head} code={page.code} backTo={page.backTo} backLabel={page.backLabel} />
          {body}
        </div>
      </RecordSurfaceContext.Provider>
    );
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" {...(subtitle ? {} : { "aria-describedby": undefined })} className={cn("w-full overflow-y-auto overflow-x-hidden p-0", wide ? "sm:max-w-4xl" : "sm:max-w-2xl")}>
        <div data-in-drawer="" className="record-detail space-y-5 px-4 pb-6 pt-5 sm:px-6">
          <PageHead kind="record" {...head} titleAs={SheetTitle} subtitle={subtitle && <SheetDescription asChild><div>{subtitle}</div></SheetDescription>} />
          {body}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Sections that belong beside the items, not among them. `aside` on the section overrules its name. */
const ASIDE_TITLES = /^(notes?|history|version history|print log|timeline|chronological timeline|attachments?|files?|details|approval status|revision history)\b/i;

/**
 * Puts what a page wrote, in whatever order, into the order every record has:
 *   warnings · number cards · progress and next step · items and related records | details, notes, history
 * A record with tabs keeps one column under them. A small record of facts alone fills the page with them.
 */
function arrange(children: ReactNode, given: { next?: ReactNode; figures?: Figure[]; side?: ReactNode }) {
  const nodes = flatNodes(children);
  const tabbed = nodes.some((n) => isA(n, DetailTabs));
  const out = { notes: [] as ReactNode[], figures: given.figures?.length ? <FigureRow items={given.figures} /> : null as ReactNode, steps: null as ReactNode, next: given.next as ReactNode, main: [] as ReactNode[], side: [] as ReactNode[] };
  let started = false;
  let content = false;
  for (const n of nodes) {
    if (isA(n, FigureRow) && !out.figures && !started) { out.figures = n; continue; }
    if (isA(n, Pipeline) && !out.steps) { out.steps = n; continue; }
    if (isA(n, NextStepBanner) && !out.next) { out.next = n; continue; }
    if (isA<{ title: ReactNode; aside?: boolean }>(n, DrawerSection, Panel)) {
      started = true;
      const aside = n.props.aside ?? (typeof n.props.title === "string" && ASIDE_TITLES.test(n.props.title));
      if (aside && !tabbed) { out.side.push(n); continue; }
      content = true;
    } else if (isA(n, Facts, Checks) && !tabbed) {
      // Two lists of facts written one after the other are one "Details" box.
      const at = isA(n, Facts) ? out.side.findIndex((x) => isA<{ title?: string }>(x, Facts) && !x.props.title) : -1;
      if (at >= 0 && !(n.props as { title?: string }).title) {
        const first = out.side[at] as ReactElement<{ items: [string, ReactNode][] }>;
        out.side[at] = cloneElement(first, { items: [...first.props.items, ...(n.props as { items: [string, ReactNode][] }).items] });
      } else out.side.push(n);
      continue;
    } else if (isA(n, DetailTabs, MiniTable, Facts)) { started = true; content = true; }
    if (started) { out.main.push(n); if (isTag(n)) content = true; } else out.notes.push(n);
  }
  // Nothing to stand beside: the facts take the page's width instead of a narrow column next to a gap.
  if (!content && !given.side) { out.main = [...out.side, ...out.main]; out.side = []; }
  if (given.side) out.side = [<Fragment key="side">{given.side}</Fragment>, ...out.side];
  if (out.steps && out.next) { out.steps = cloneElement(out.steps as ReactElement<{ next?: ReactNode }>, { next: out.next }); out.next = null; }
  return out;
}

function RecordBody({ children, ...given }: { children: ReactNode; next?: ReactNode; figures?: Figure[]; side?: ReactNode }) {
  const at = arrange(children, given);
  return (
    <InRecordContext.Provider value>
      <InPanelContext.Provider value={false}>
        <div data-record-body="" className="space-y-5">
          {at.notes.length > 0 && <div data-record-notes="" className="space-y-3 empty:hidden">{at.notes}</div>}
          {at.figures}
          {at.steps}
          {at.next}
          <div data-detail-workspace="" data-has-side={at.side.length ? "" : undefined}>
            <div data-detail-main="" className="min-w-0 space-y-5">{at.main}</div>
            {at.side.length > 0 && <aside className="min-w-0 space-y-5">{at.side}</aside>}
          </div>
        </div>
      </InPanelContext.Provider>
    </InRecordContext.Provider>
  );
}

const isBlank = (v: ReactNode) => v === null || v === undefined || v === "" || v === "—" || v === "-";

/** Label and value pairs. In a long list the empty ones are left out: a page of "—" hides the facts that are there. */
export function Facts({ items, cols = 3, title = "Details" }: { items: [string, ReactNode][]; cols?: 2 | 3 | 4; /** The panel's name when they stand on a record by themselves. */ title?: string }) {
  const inRecord = useContext(InRecordContext);
  const nested = useContext(InPanelContext);
  const shown = items.length > 6 ? items.filter(([, v]) => !isBlank(v)) : items;
  const grid = (
    <dl data-field-grid="" className={cn("grid grid-cols-2 gap-x-4 gap-y-3", cols === 3 && "sm:grid-cols-3", cols === 4 && "sm:grid-cols-4")}>
      {shown.map(([label, value]) => (
        <div key={label} data-field="" className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="mt-0.5 break-words text-sm text-card-foreground">{isBlank(value) ? "—" : value}</dd>
        </div>
      ))}
    </dl>
  );
  const body = shown.length ? grid : <p className="text-sm text-muted-foreground">Nothing saved yet</p>;
  return inRecord && !nested ? <Panel title={title}>{body}</Panel> : body;
}

/** The rules behind a screen, folded into one quiet line: read once, then out of the way. */
export function Checks({ items }: { items: string[] }) {
  return (
    <details className="group rounded-lg border bg-card text-xs text-muted-foreground">
      <summary className="cursor-pointer select-none px-3 py-2 font-medium hover:text-foreground">Good to know</summary>
      <ul className="list-disc space-y-1 px-4 pb-3 pl-7">
        {items.map((t) => <li key={t}>{t}</li>)}
      </ul>
    </details>
  );
}
