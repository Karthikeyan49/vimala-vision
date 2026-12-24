import { useState } from "react";
import { Check, ChevronDown, GraduationCap, MapPin } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useScope } from "@/contexts/ScopeContext";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The header's location button: which location, and which school, the lists of Inventory, Manufacturing and Sales
 * show. It writes the working scope (contexts/ScopeContext). Other pages do not read that scope, so there the
 * button stays but says that it does not filter the page.
 */
export function LocationSwitcher() {
  const { user } = useAuth();
  const { locations, schools, label } = useReference();
  const { scope, set, clear, active } = useScope();
  const [open, setOpen] = useState(false);
  const mine = locations.filter((l) => l.is_active && (user?.all_locations || user?.locations.some((own) => own.id === l.id)));
  const locationName = mine.find((l) => String(l.id) === scope.location_id)?.name ?? "All locations";
  const schoolName = schools.find((s) => String(s.id) === scope.school_id)?.name;
  const chosen = !!(scope.location_id || scope.school_id);
  const text = `${locationName} · ${schoolName ?? "All schools"}`;
  const helper = active
    ? "Lists on this page that can be filtered by location or school follow this choice."
    : "This page is not filtered by location or school. The choice is used in Inventory, Manufacturing and Sales.";

  const row = (id: string, name: string, sub: string) => (
    <button key={id || "all"} type="button" role="option" aria-selected={scope.location_id === id}
      onClick={() => { set("location_id", id); setOpen(false); }}
      className={cn("flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", scope.location_id === id && "bg-primary/10")}>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-card-foreground">{name}</span>
        <span className="block truncate text-xs text-muted-foreground">{sub}</span>
      </span>
      {scope.location_id === id && <Check aria-hidden className="h-4 w-4 shrink-0 text-primary" />}
    </button>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`Working in: ${text}`} title={`${text}. ${helper}`}
          className="relative inline-flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-card-foreground shadow-sm transition-colors hover:bg-muted">
          <MapPin aria-hidden className={cn("h-4 w-4 shrink-0", active ? "text-primary" : "text-muted-foreground")} />
          <span className="hidden min-w-0 max-w-44 text-left leading-tight lg:block">
            <span className="block truncate">{locationName}</span>
            {chosen && !active && <span className="block truncate text-[10px] font-normal text-muted-foreground">Not used on this page</span>}
          </span>
          {schoolName && <GraduationCap aria-hidden className={cn("hidden h-4 w-4 shrink-0 lg:block", active ? "text-primary" : "text-muted-foreground")} />}
          <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
          {chosen && <span aria-hidden className={cn("absolute right-1 top-1 h-1.5 w-1.5 rounded-full lg:hidden", active ? "bg-primary" : "bg-muted-foreground")} />}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-1.5rem)] p-2">
        <div role="listbox" aria-label="Location" className="max-h-[min(50vh,20rem)] space-y-0.5 overflow-y-auto">
          {row("", "All locations", "Everything together")}
          {mine.map((l) => row(String(l.id), l.name, label("location_types", l.type)))}
        </div>
        <div className="mt-2 space-y-2 border-t px-3 pb-1 pt-3">
          <Field label="School"><NativeSelect aria-label="Working school" value={scope.school_id} onChange={(v) => set("school_id", v)} placeholder="All schools"
            options={schools.filter((s) => s.is_active).map((s) => ({ value: String(s.id), label: s.name }))} /></Field>
          <p className="text-xs text-muted-foreground">{helper}</p>
          {chosen && <Button type="button" variant="outline" size="sm" onClick={clear}>Show everything</Button>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
