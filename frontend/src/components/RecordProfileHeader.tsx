import type { ReactNode } from "react";
import { ChevronRight, LayoutGrid, type LucideIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { ProfileWaves } from "@/components/ProfileWaves";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The top of a record page: who this is, and the few facts worth knowing at a
 * glance.
 *
 * ## Why this exists
 *
 * Operators and Customers open with a profile block — breadcrumb, a mark, the
 * code and status, the name, then a strip of the facts you would otherwise
 * hunt for in the cards below. Hubs and Patrol Days opened with a plain title
 * bar instead, so moving between them felt like moving between two products.
 *
 * This is that block, generalised and cut back to what every record actually
 * has. The operator version's flourishes — the wave graphic, the motto panel,
 * the initials avatar — are deliberately not here: they are specific to a page
 * about a person, and a hub is a building.
 *
 * ## The facts strip
 *
 * `facts` is the part that earns the header. A record page's first question is
 * almost never "what is this called" — the user clicked the row, they know —
 * it is one of three or four specifics. Put those here and the cards below
 * become reference rather than the only route to an answer. A fact with no
 * value still renders, saying so, because a gap in a fixed strip reads as a
 * layout bug rather than as missing data.
 */
export interface ProfileFact {
  icon: LucideIcon;
  label: string;
  value: string;
  /** Turns the fact into a link — a tel:, a mailto:, a map. */
  href?: string;
  /** Opens in a new tab, for anything leaving the app. */
  external?: boolean;
}

export interface RecordProfileHeaderProps {
  /** Where the breadcrumb goes back to, e.g. "/areas". */
  backTo: string;
  /** What that place is called, e.g. "Hubs". */
  backLabel: string;
  /** The crumb for this record, e.g. "Hub 12". */
  crumb: string;
  /** The mark in the corner. A hub gets a building, a patrol a calendar. */
  icon: LucideIcon;
  /**
   * Replaces the icon mark entirely — for a record that has a face. A person
   * shows their photograph here, and the caller owns its size.
   */
  mark?: ReactNode;
  /** Small, monospaced, above the title — a code or reference. */
  eyebrow?: string;
  /** Usually a StatusPill or Badge, beside the eyebrow. */
  status?: ReactNode;
  title: string;
  /** One line under the title. Where it is, who leads it. */
  subtitle?: ReactNode;
  facts?: ProfileFact[];
  /**
   * Sits to the right of the identity, on wide screens.
   *
   * For a record whose defining fact is visual — a hub is a place — this is
   * worth more than another row of labelled text. Below `lg` it drops under the
   * identity rather than squeezing both into an unreadable pair of columns.
   */
  aside?: ReactNode;
  /**
   * Runs the aside to the card's own edges instead of insetting it.
   *
   * For an aside that is a picture rather than a panel — a map — the padding
   * around it reads as a mistake: the image gets a frame inside a frame, and
   * the header stops looking like one object. Bleeding it makes the map a face
   * of the card. A panel with its own text still wants the inset, which is why
   * this is a choice and not the behaviour.
   */
  asideBleed?: boolean;
  /** Edit, and anything else. Sits opposite the breadcrumb. */
  actions?: ReactNode;
  className?: string;
}

export function RecordProfileHeader({
  backTo,
  backLabel,
  crumb,
  icon: Icon,
  mark,
  eyebrow,
  status,
  title,
  subtitle,
  facts = [],
  aside,
  asideBleed = false,
  actions,
  className,
}: RecordProfileHeaderProps) {
  const navigate = useNavigate();

  const identity = (
    <div className="flex min-w-0 flex-1 flex-wrap items-start gap-4">
      {mark ?? (
        <span
          data-profile-mark=""
          className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-primary/10 text-primary"
          aria-hidden="true"
        >
          <Icon className="h-7 w-7" />
        </span>
      )}

      <div className="min-w-0 flex-1 space-y-3">
        {(eyebrow || status) && (
          <div className="flex flex-wrap items-center gap-2">
            {eyebrow && <span className="font-mono text-xs text-muted-foreground">{eyebrow}</span>}
            {status}
          </div>
        )}
        <div className="min-w-0">
          <h1 data-profile-title="" className="truncate text-2xl font-bold text-foreground">{title}</h1>
          {subtitle && (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              {subtitle}
            </div>
          )}
        </div>

        {facts.length > 0 && (
          <dl className={cn(
            "grid grid-cols-1 gap-2 sm:grid-cols-2",
            // Four across only when nothing is sharing the row with them.
            aside ? "lg:grid-cols-2" : "lg:grid-cols-4",
          )}>
            {facts.map((fact) => (
              <Fact key={fact.label} {...fact} />
            ))}
          </dl>
        )}
      </div>
    </div>
  );

  return (
    <header data-profile="" className={cn("rounded-xl border bg-card shadow-sm", className)}>
      {/*
        The wash behind the identity.

        Operators and Customers open on a soft field of the brand blue with a
        drawn swell across it, and that — not the type or the spacing — is what
        makes those two feel like the front of a record rather than the top of a
        table. Every other record page opened on flat white.

        Drawn rather than an image: eighteen stroked paths at 5.5% opacity cost
        nothing to ship, take the page's own --primary so they follow the theme,
        and stay crisp at any width. It is decoration with no meaning, so it is
        aria-hidden and sits behind everything on its own z-index.
      */}
      <ProfileWaves />

      <div data-profile-toolbar="" className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 md:px-6">
        <nav data-profile-crumb="" className="flex items-center gap-1.5 text-sm text-muted-foreground" aria-label="Breadcrumb">
          <button
            type="button"
            onClick={() => navigate(backTo)}
            className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors hover:bg-muted/60 hover:text-foreground"
          >
            <LayoutGrid className="h-4 w-4" aria-hidden /> {backLabel}
          </button>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          <span aria-current="page" className="font-medium text-foreground">{crumb}</span>
        </nav>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>

      {aside && asideBleed ? (
        // The aside owns the right-hand face of the card, so it takes the
        // card's bottom-right corner with it and the padding lives on the
        // identity side only.
        <div className="flex flex-col lg:flex-row lg:items-stretch">
          <div data-profile-body="" className="min-w-0 flex-1 p-4 md:p-6">{identity}</div>
          <div data-profile-aside="" className="w-full shrink-0 overflow-hidden rounded-b-xl lg:w-[46%] lg:rounded-b-none lg:rounded-br-xl">
            {aside}
          </div>
        </div>
      ) : (
        <div data-profile-body="" className="flex flex-wrap items-start gap-4 p-4 md:p-6">
          {identity}
          {aside && <div data-profile-aside="" className="w-full min-w-0 lg:w-80 xl:w-96">{aside}</div>}
        </div>
      )}
    </header>
  );
}

function Fact({ icon: Icon, label, value, href, external }: ProfileFact) {
  const body = (
    <>
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <span className="min-w-0">
        <dd className="truncate text-sm font-medium text-card-foreground">{value || "Not recorded"}</dd>
        <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      </span>
    </>
  );

  const shell = "flex items-center gap-2.5 rounded-lg border bg-muted/20 px-3 py-2 min-w-0";

  // Only a fact with somewhere to go becomes a link; the rest stay inert so a
  // hover never promises something a click will not do.
  return href ? (
    <a
      data-profile-fact=""
      className={cn(shell, "transition-colors hover:bg-muted/50")}
      href={href}
      target={external ? "_blank" : undefined}
      rel={external ? "noopener noreferrer" : undefined}
    >
      {body}
    </a>
  ) : (
    <div data-profile-fact="" className={shell}>{body}</div>
  );
}

export default RecordProfileHeader;
