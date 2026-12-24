import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The phone-shaped primitives the four technician screens are built from.
 *
 * Three rules are enforced here rather than remembered on every page:
 *
 *   - one column, always. Nothing in the portal is a table or a two-up grid,
 *     because a 360 px handset in a stairwell has room for exactly one thing.
 *   - `min-w-0` on every flex child that holds text. Long serials, addresses
 *     and customer names are the whole reason a mobile page starts scrolling
 *     sideways, and a page that scrolls sideways loses its fixed tab bar.
 *   - actions are at least 48 px tall, primary ones 56 px. Below that a gloved
 *     thumb misses, and a mis-tap here is a wrong GPS log.
 *
 * `TechPortalScreen` also flags <html> so index.html's safe-area rules apply
 * only inside the portal — the desktop ERP is never viewed on a notched phone
 * in standalone mode and should not inherit the padding.
 */

/** Ref-counted so a route change (unmount + mount) never clears the flag. */
let mounted = 0;

function claimPortalChrome() {
  mounted += 1;
  document.documentElement.dataset.techPortal = "1";
  return () => {
    mounted -= 1;
    if (mounted <= 0) {
      mounted = 0;
      delete document.documentElement.dataset.techPortal;
    }
  };
}

export function TechPortalScreen({ children, className }: {
  children: React.ReactNode;
  className?: string;
}) {
  useEffect(claimPortalChrome, []);

  return (
    <div className={cn("w-full max-w-full min-w-0 space-y-4", className)}>
      {children}
    </div>
  );
}

/** Page title + one line of context. Nothing else belongs at the top of a phone screen. */
export function TechHeading({ title, subtitle, action }: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="space-y-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold text-foreground break-words">{title}</h1>
        {subtitle && (
          <p className="mt-1 text-sm text-muted-foreground break-words">{subtitle}</p>
        )}
      </div>
      {/* Full width and below the title rather than beside it: the top-right
          corner is the hardest place on a phone for a thumb to reach. */}
      {action}
    </div>
  );
}

export function TechCard({ title, hint, children, className }: {
  title?: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("max-w-full min-w-0 overflow-hidden rounded-xl border bg-card shadow-sm", className)}>
      {title && (
        <div className="border-b p-4">
          <h2 className="text-base font-semibold text-card-foreground break-words">{title}</h2>
          {hint && <p className="mt-0.5 text-xs text-muted-foreground break-words">{hint}</p>}
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * The one thing to do next.
 *
 * `reason` replaces the button with a plain sentence when the step is not yet
 * available. Hiding a disabled action leaves a technician wondering where the
 * button went; saying why keeps the sequence legible.
 */
export function TechPrimaryAction({
  children, onClick, busy, disabled, reason, variant = "default", icon: Icon, type = "button",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  busy?: boolean;
  disabled?: boolean;
  reason?: string;
  variant?: "default" | "outline" | "secondary";
  icon?: React.ComponentType<{ className?: string }>;
  type?: "button" | "submit";
}) {
  return (
    <div className="space-y-1.5">
      <Button
        type={type}
        variant={variant}
        onClick={onClick}
        disabled={busy || disabled}
        className="w-full min-h-14 text-base"
      >
        {busy
          ? <Loader2 className="h-5 w-5 animate-spin" />
          : Icon ? <Icon className="h-5 w-5" /> : null}
        {children}
      </Button>
      {reason && <p className="text-xs text-muted-foreground break-words">{reason}</p>}
    </div>
  );
}
