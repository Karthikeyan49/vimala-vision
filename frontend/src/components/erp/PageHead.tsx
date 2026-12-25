import type { ElementType, ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ChevronRight, CircleHelp, LayoutGrid, type LucideIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { ActionBar } from "./ActionBar";
import { pageIcon } from "./sectionIcon";
import "@/styles/record-detail.css";

/** One of the three or four facts people open a record for, under its name. */
export interface HeadFact {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  /** An in-app path, or tel: / mailto:. */
  href?: string;
}

export interface PageHeadProps {
  title: ReactNode;
  /** The blueprint code (PU-01): the title's tooltip. Support can ask for it, nobody has to read it. */
  code?: string;
  /** What the page is for, behind the "?": useful on the first day, in the way on every other. */
  help?: ReactNode;
  /** One short line under the title. */
  subtitle?: ReactNode;
  badge?: ReactNode;
  backTo?: string;
  backLabel?: string;
  actions?: ReactNode;
  /** list: a title and its buttons. record: the wave header of one document. form: back link, icon tile, title. */
  kind?: "list" | "record" | "form";
  /** Left out: the page's own icon from the menu. */
  icon?: LucideIcon;
  /** record: the small line over the title ("Made by Karthi"). */
  eyebrow?: ReactNode;
  /** record: up to four facts under the name. */
  facts?: HeadFact[];
  /** record in a drawer: the dialog's own title element. */
  titleAs?: ElementType;
}

/** The top of every page and of every record, whether it opens as a page or as a quick look. */
export function PageHead({ kind = "list", titleAs: Title = "h1", ...p }: PageHeadProps) {
  const tip = p.code ? `Screen ${p.code}` : undefined;
  if (kind === "record") return <RecordHead {...p} title={<Title data-profile-title="" title={tip} className="min-w-0 break-words text-2xl font-bold text-foreground">{p.title}</Title>} crumb={p.title} />;
  const Icon = p.icon ?? pageIcon(p.backTo);
  return (
    <div data-page-head="" className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="flex min-w-0 items-end gap-3">
        {kind === "form" && <span data-form-page-icon="" aria-hidden="true" className="max-sm:!hidden"><Icon className="h-6 w-6" /></span>}
        <div className="min-w-0">
          {p.backTo && <Link to={p.backTo} data-page-back="" className="mb-1 inline-flex items-center gap-2 text-sm font-medium text-foreground hover:text-primary"><ArrowLeft className="h-4 w-4" /> {p.backLabel}</Link>}
          <div className="flex flex-wrap items-center gap-2">
            <Title title={tip} className="min-w-0 break-words text-2xl font-bold text-foreground">{p.title}</Title>
            {p.badge}
            {p.help && <Help>{p.help}</Help>}
          </div>
          {p.subtitle && <div className="mt-0.5 text-sm text-muted-foreground">{p.subtitle}</div>}
        </div>
      </div>
      {p.actions && <div data-page-actions="" className="min-w-0 max-w-full"><ActionBar>{p.actions}</ActionBar></div>}
    </div>
  );
}

function Help({ children }: { children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label="What is this page for?" title="What is this page for?" className="grid h-6 w-6 cursor-pointer place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><CircleHelp className="h-4 w-4" /></button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] p-3 text-sm">{children}</PopoverContent>
    </Popover>
  );
}

function RecordHead({ title, crumb, subtitle, badge, backTo, backLabel, actions, icon, eyebrow, facts = [], help }: Omit<PageHeadProps, "kind" | "titleAs"> & { crumb: ReactNode }) {
  const Icon = icon ?? pageIcon(backTo);
  return (
    <header data-profile="" data-page-head="">
      <ProfileWaves />
      {(backTo || actions) && (
        <div data-profile-toolbar="" className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          {backTo && (
            <nav data-profile-crumb="" aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
              <Link to={backTo} className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-1 hover:text-primary"><LayoutGrid className="h-4 w-4" aria-hidden /> {backLabel}</Link>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
              <span aria-hidden className="truncate font-medium text-foreground">{crumb}</span>
            </nav>
          )}
          {actions && <div data-profile-actions="" data-page-actions="" className="min-w-0 max-w-full"><ActionBar mainLast>{actions}</ActionBar></div>}
        </div>
      )}
      <div data-profile-body="" className="flex items-start gap-4 sm:gap-5">
        <span data-profile-mark="" aria-hidden className="grid shrink-0 place-items-center"><Icon className="h-7 w-7" /></span>
        <div className="min-w-0 flex-1 space-y-1 pt-1">
          {(eyebrow || badge) && <div data-profile-state="" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">{eyebrow && <span>{eyebrow}</span>}{badge}</div>}
          <div className="flex flex-wrap items-center gap-2">{title}{help && <Help>{help}</Help>}</div>
          {subtitle && <div data-profile-subtitle="" className="text-sm text-muted-foreground">{subtitle}</div>}
          {facts.length > 0 && (
            <dl data-profile-facts="" className={cn("grid grid-cols-1 gap-3 sm:grid-cols-2", facts.length > 2 && "lg:grid-cols-4")}>
              {facts.map((f) => <Fact key={f.label} {...f} />)}
            </dl>
          )}
        </div>
      </div>
    </header>
  );
}

function Fact({ icon: Icon, label, value, href }: HeadFact) {
  const empty = value === null || value === undefined || value === "" || value === "—";
  const text = empty ? "Not recorded" : value;
  return (
    <div data-profile-fact="" className="flex min-w-0 items-center gap-2.5">
      <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-lg"><Icon className="h-4 w-4" /></span>
      <div className="flex min-w-0 flex-col-reverse">
        <dt className="truncate text-xs text-muted-foreground">{label}</dt>
        <dd className="break-words text-sm font-medium text-card-foreground">
          {!href || empty ? text : href.startsWith("/") ? <Link to={href} className="hover:text-primary hover:underline">{text}</Link> : <a href={href} className="hover:text-primary hover:underline">{text}</a>}
        </dd>
      </div>
    </div>
  );
}

/** The swell behind a record's name: decoration in the page's own navy, placed by record-detail.css. */
function ProfileWaves() {
  return (
    <svg data-profile-waves="" viewBox="0 0 600 190" preserveAspectRatio="none" fill="none" aria-hidden="true">
      {Array.from({ length: 18 }, (_, i) => (
        <path key={i} vectorEffect="non-scaling-stroke" d={`M0 ${105 + i * 3} C100 ${-25 + i * 4}, 155 ${195 - i}, 280 ${95 + i * 2} S430 ${-35 + i * 4}, 600 ${30 + i * 4}`} />
      ))}
    </svg>
  );
}

export default PageHead;
