import { useContext, type ReactNode } from "react";
import { CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { InPanelContext } from "@/lib/panelContext";

/** What a record waits for now. `done`: nothing is left to do. */
export interface NextStep { title: string; detail: string; action: string | null; done?: boolean }

/**
 * "What do I do now?" in plain words, with the one button that does it. It is the last line of the progress box
 * (Pipeline); a record without steps shows it as a box of its own. The step after that is on the next document, so
 * work passes on without going back to the menu.
 */
export function NextStepBanner({ step, action }: { step: NextStep; action?: ReactNode }) {
  const inBox = useContext(InPanelContext);
  return (
    <section aria-label="Next step" data-next-step="" className={cn("flex flex-wrap items-center gap-x-4 gap-y-2.5", !inBox && "rounded-xl border bg-card px-4 py-3 shadow-sm")}>
      {step.done
        ? <CheckCircle2 aria-hidden className="h-5 w-5 shrink-0 text-success" />
        : <span aria-hidden className="text-sm font-medium text-muted-foreground">Next step</span>}
      {action && <div className="flex flex-wrap items-center gap-2 empty:hidden">{action}</div>}
      <div className="min-w-0 flex-1 basis-64">
        <h2 className="text-sm font-semibold">{step.title}</h2>
        <p className="text-xs text-muted-foreground">{step.detail}</p>
      </div>
    </section>
  );
}
