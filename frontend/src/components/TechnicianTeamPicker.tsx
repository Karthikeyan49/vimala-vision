import { X } from "lucide-react";
import { SearchableSelect, type SearchableSelectOption } from "@/components/ui/searchable-select";
import { cn } from "@/lib/utils";

/**
 * The technicians on a job — one or several (migration 207).
 *
 * The FIRST is the lead: the one whose acceptance the clock waits for and who
 * escalates if it does not come. Everybody listed sees the job in their portal,
 * gets the push, and can accept, record material and finish it. "Make lead"
 * moves somebody to the front rather than asking the desk to remove and re-add.
 *
 * Shared by Raise a Ticket and the ticket's own Team dialog, so the two cannot
 * drift into explaining the lead differently.
 */
export function TechnicianTeamPicker({ value, onChange, options, names, id, disabled, className }: {
  /** The team as employee ids, lead first. */
  value: string[];
  onChange: (next: string[]) => void;
  /** Everybody who could be added, in the order to offer them (same hub first). */
  options: SearchableSelectOption[];
  /** Display name for an id — the chips show names, the value holds ids. */
  names: Record<string, string>;
  id?: string;
  disabled?: boolean;
  className?: string;
}) {
  const remaining = options.filter((o) => !value.includes(o.value));
  const nameOf = (v: string) => names[v] ?? `Technician #${v}`;

  return (
    <div className={cn("space-y-2", className)}>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Technicians on this job">
          {value.map((v, i) => (
            <li
              key={v}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1 text-sm",
                i === 0 ? "border-primary/30 bg-primary/5" : "bg-muted/40",
              )}
            >
              <span className="text-card-foreground">{nameOf(v)}</span>
              {i === 0 ? (
                <span className="rounded-full bg-primary/10 px-1.5 text-[10px] font-medium uppercase tracking-wide text-primary">
                  Lead
                </span>
              ) : (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange([v, ...value.filter((x) => x !== v)])}
                  className="rounded px-1 text-[11px] text-muted-foreground hover:text-primary disabled:opacity-50"
                >
                  Make lead
                </button>
              )}
              <button
                type="button"
                disabled={disabled}
                aria-label={`Take ${nameOf(v)} off this job`}
                onClick={() => onChange(value.filter((x) => x !== v))}
                className="rounded-full p-0.5 text-muted-foreground hover:text-destructive disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Picking adds; the box clears itself for the next one. */}
      <SearchableSelect
        id={id}
        value=""
        onValueChange={(v) => { if (v && !value.includes(v)) onChange([...value, v]); }}
        options={remaining}
        placeholder={value.length === 0 ? "Leave unassigned, or choose a technician" : "Add another technician"}
        searchPlaceholder="Technician name or area…"
        emptyText={remaining.length === 0 ? "Every technician is already on this job" : "No technician matches that"}
        disabled={disabled}
      />

      {value.length > 1 && (
        <p className="text-xs text-muted-foreground">
          The lead accepts the job and is the one it escalates against. Everyone listed sees it in their
          portal and can work on it.
        </p>
      )}
    </div>
  );
}
