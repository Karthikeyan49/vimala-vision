import { useContext, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { InPanelContext, InRecordContext } from "@/lib/panelContext";
import { cn } from "@/lib/utils";
import { sectionIcon } from "./sectionIcon";
import "@/styles/record-detail.css";

export interface PanelProps {
  title?: ReactNode;
  /** One short line under the title. */
  subtitle?: ReactNode;
  /** Left out: chosen from the title. `null`: no icon. */
  icon?: LucideIcon | null;
  /** The panel's own button, on the right of its title. */
  action?: ReactNode;
  /** The content brings its own padding (a list of rows). A panel that holds only a MiniTable does this by itself. */
  flush?: boolean;
  className?: string;
  children?: ReactNode;
}

/** The titled white box of every record page and report: a grey heading bar with an icon, then the content. */
export function Panel({ title, subtitle, icon, action, flush = false, className, children }: PanelProps) {
  const nested = useContext(InPanelContext);
  if (nested) return <PlainSection title={title} action={action} className={className}>{children}</PlainSection>;
  const Icon = icon === null ? null : icon ?? (typeof title === "string" ? sectionIcon(title) : null);
  return (
    <section data-panel="" className={cn("min-w-0 rounded-xl border bg-card shadow-sm", className)}>
      {(title || action) && (
        <div data-panel-head="" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b px-4 py-2">
          <div className="flex min-w-0 items-center gap-2.5">
            {Icon && <span data-panel-icon="" aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-muted-foreground"><Icon className="h-4 w-4" /></span>}
            <div className="min-w-0">
              {title && <h2 className="break-words text-base font-semibold text-card-foreground">{title}</h2>}
              {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
            </div>
          </div>
          {action && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{action}</div>}
        </div>
      )}
      <div data-panel-body="" data-panel-flush={flush ? "" : undefined} className={cn("space-y-3", flush ? "" : "p-4")}>
        <InPanelContext.Provider value>{children}</InPanelContext.Provider>
      </div>
    </section>
  );
}

function PlainSection({ title, action, children, className }: Pick<PanelProps, "title" | "action" | "children" | "className">) {
  return (
    <section className={cn("space-y-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * A titled block of a record: a Panel on the record's page and in its drawer, a plain heading inside a pop-up or
 * inside another panel. `aside` puts it in the right column of the page (details, notes, history); `aside={false}`
 * keeps a section with such a name on the left.
 */
export function DrawerSection({ aside: _aside, ...props }: PanelProps & { title: string; aside?: boolean }) {
  const inRecord = useContext(InRecordContext);
  const nested = useContext(InPanelContext);
  return inRecord && !nested ? <Panel {...props} /> : <PlainSection {...props} />;
}

export default Panel;
