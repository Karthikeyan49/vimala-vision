import { ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface BarKey { key: string; label: string; run: () => void; off?: boolean; title?: string }

const fixed = "sticky -bottom-4 z-20 border-t bg-card px-4 py-2 md:-bottom-6";

/** The function keys along the bottom: each works with a click too, and Pay and save stands apart on the right. */
export function KeyBar({ keys, busy }: { keys: BarKey[]; busy: boolean }) {
  return (
    <div role="toolbar" aria-label="Keys" className={cn(fixed, "flex flex-wrap gap-1.5")}>
      {keys.map((k) => {
        const main = k.key === "F10";
        return (
          <Button key={k.key} type="button" size="sm" variant={main ? "default" : "field"} disabled={k.off || busy} title={k.title} onClick={k.run} className={cn("h-9 shrink-0", main && "ml-auto")}>
            <kbd className={cn("rounded border px-1 font-sans text-[10px] font-medium", main ? "border-primary-foreground/40" : "bg-muted text-muted-foreground")}>{k.key}</kbd> {k.label}
          </Button>
        );
      })}
    </div>
  );
}

/** On a phone: one row of small buttons and the payment with its amount. Everything else is one press away, in More. */
export function PhoneBar({ keys, tools, total, busy }: { keys: BarKey[]; tools: BarKey[]; total: number; busy: boolean }) {
  const near = ["F6", "F8"], pay = keys.find((k) => k.key === "F10")!;
  // The camera has its button beside the search box.
  const more = [...keys.filter((k) => ![...near, "F10", "F3"].includes(k.key)), ...tools];
  const small = "h-10 min-h-10 flex-1 px-2";
  return (
    <div role="toolbar" aria-label="Keys" className={cn(fixed, "space-y-1.5")}>
      <div className="flex gap-1.5">
        {keys.filter((k) => near.includes(k.key)).map((k) => <Button key={k.key} type="button" size="sm" variant="field" className={small} disabled={k.off || busy} onClick={k.run}>{k.label}</Button>)}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button type="button" size="sm" variant="field" className={small} disabled={busy} aria-label="More for this bill">More <ChevronUp /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className="w-56" onCloseAutoFocus={(e) => e.preventDefault()}>
            {/* The menu is gone before a pop-up opens or a box takes the keyboard. */}
            {more.map((k) => <DropdownMenuItem key={k.key} className="min-h-11" disabled={k.off} onSelect={() => { window.setTimeout(k.run, 50); }}>{k.label}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Button type="button" className="h-12 w-full text-base max-sm:min-h-12" disabled={busy} onClick={pay.run}>{pay.label} <span className="tabular-nums">{inr(total)}</span></Button>
    </div>
  );
}
