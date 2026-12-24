import { useState } from "react";
import { Cable, Check, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SERVICES, setService, useService } from "@/lib/service";
import { cn } from "@/lib/utils";

/**
 * The header's service button: All, RailWire, BSNL, TIC or TCCL.
 *
 * The choice is remembered, but no list reads it yet: customers have no service saved until the
 * customer step is built. The pop-up says so, so nobody thinks a list is filtered.
 */
export function ServiceSwitcher() {
  const service = useService();
  const [open, setOpen] = useState(false);
  const label = service || "All services";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Service: ${label}`}
          title={`Service: ${label}`}
          className="inline-flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-card-foreground shadow-sm transition-colors hover:bg-muted"
        >
          <Cable aria-hidden className="h-4 w-4 shrink-0 text-primary" />
          <span className="hidden truncate md:inline">{label}</span>
          <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-2">
        <div role="listbox" aria-label="Service" className="space-y-0.5">
          {(["", ...SERVICES] as const).map((s) => (
            <button
              key={s || "all"}
              type="button"
              role="option"
              aria-selected={service === s}
              onClick={() => { setService(s); setOpen(false); }}
              className={cn("flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-muted", service === s && "bg-primary/10")}
            >
              {s || "All services"}
              {service === s && <Check aria-hidden className="h-4 w-4 text-primary" />}
            </button>
          ))}
        </div>
        <p className="mt-2 border-t px-3 pt-2 text-xs text-muted-foreground">Lists are not filtered by service yet.</p>
      </PopoverContent>
    </Popover>
  );
}
