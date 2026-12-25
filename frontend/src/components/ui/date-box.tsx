import * as React from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useFormTouch } from "@/components/erp/useTouchedForm";
import { completeDate, isoToText, looseDate, monthWeeks, shiftMonth } from "@/lib/dateText";
import { useFieldAria } from "@/lib/fieldLabel";
import { todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export interface DateQuickPick { label: string; value: string }
/** "This week", "Last month": fills both boxes of a From and To pair. */
export interface DateRangePick { label: string; on: boolean; pick: () => void }

type NativeProps = Omit<React.ComponentProps<"input">, "value" | "onChange" | "type" | "min" | "max">;

/**
 * The one date box of the system. It reads 24-12-2026 on every computer, whatever its language. Type the date
 * (24-12-2026, 24/12, 2412) or click and pick the day; `quick` puts near dates ("Today", "+30 days") on the calendar.
 * The value in and out stays the API's "2026-12-24". <Input type="date"> draws this too, so there is no second kind.
 */
export const DateBox = React.forwardRef<HTMLInputElement, NativeProps & {
  value: string | null | undefined; onChange: (iso: string) => void; min?: string; max?: string; quick?: DateQuickPick[]; ranges?: DateRangePick[];
}>(({ value, onChange, min, max, quick, ranges, className, disabled, readOnly, onClick, onBlur, onKeyDown, placeholder = "dd-mm-yyyy", ...rest }, ref) => {
  const iso = value ?? "";
  const [draft, setDraft] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);
  const [month, setMonth] = React.useState((iso || todayIso()).slice(0, 7));
  const inner = React.useRef<HTMLInputElement>(null);
  React.useImperativeHandle(ref, () => inner.current as HTMLInputElement);
  const aria = useFieldAria(rest);
  const touch = useFormTouch();

  const outside = (d: string) => Boolean((min && d < min) || (max && d > max));
  const problem = draft !== null && draft !== "" && !looseDate(draft) ? "Type the date as 24-12-2026"
    : iso && min && iso < min ? `Not before ${isoToText(min)}`
    : iso && max && iso > max ? `Not after ${isoToText(max)}` : "";
  React.useEffect(() => { inner.current?.setCustomValidity(problem); }, [problem]);

  const show = () => {
    if (disabled || readOnly) return;
    setMonth((iso || todayIso()).slice(0, 7));
    setOpen(true);
  };
  const pick = (d: string) => { touch(); setDraft(null); setOpen(false); if (d !== iso) onChange(d); inner.current?.focus(); };
  const settle = () => {
    if (draft === null) return;
    const d = draft.trim() === "" ? "" : looseDate(draft);
    // A half-typed date goes back to the last good one, so a wrong date is never kept by accident.
    setDraft(null);
    if (d !== null && d !== iso) onChange(d);
  };
  const [y, m] = month.split("-").map(Number);
  const arrow = "grid h-8 w-8 cursor-pointer place-items-center rounded-md border border-input hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Anchor asChild>
        <div data-kind="date" className={cn("relative w-full", className)}>
          <input ref={inner} type="text" inputMode="numeric" autoComplete="off" {...aria} {...rest} disabled={disabled} readOnly={readOnly}
            placeholder={placeholder} title={problem || rest.title} aria-invalid={problem ? true : rest["aria-invalid"]}
            value={draft ?? isoToText(iso)}
            className={cn("flex h-10 w-full rounded-md border border-input bg-field py-2 pl-3 pr-9 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
              problem && draft === null && "border-destructive")}
            onClick={(e) => { onClick?.(e); if (!e.defaultPrevented) show(); }}
            onChange={(e) => {
              const t = e.target.value.replace(/[^\d./\-\s]/g, "").slice(0, 10);
              const d = completeDate(t);
              if (d) { setDraft(null); setMonth(d.slice(0, 7)); if (d !== iso) onChange(d); }
              else if (t === "") { setDraft(null); if (iso) onChange(""); }
              else setDraft(t);
            }}
            onKeyDown={(e) => {
              onKeyDown?.(e);
              if (e.key === "ArrowDown" && !open) { e.preventDefault(); show(); }
              else if (e.key === "Enter") { settle(); setOpen(false); }
              else if (e.key === "Tab") setOpen(false);
            }}
            onBlur={(e) => { settle(); onBlur?.(e); }} />
          <button type="button" tabIndex={-1} disabled={disabled || readOnly} aria-label="Open calendar" title="Open calendar" onMouseDown={(e) => e.preventDefault()} onClick={() => (open ? setOpen(false) : show())}
            className="absolute inset-y-0 right-0 grid w-9 cursor-pointer place-items-center text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50">
            <CalendarDays className="h-4 w-4" />
          </button>
        </div>
      </PopoverPrimitive.Anchor>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content align="start" sideOffset={4} aria-label="Calendar"
          // The caret stays in the box: the date can still be typed while the calendar shows.
          onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => { if (inner.current?.parentElement?.contains(e.target as Node)) e.preventDefault(); }}
          className="pointer-events-auto z-50 w-[17.5rem] rounded-md border bg-popover p-3 text-popover-foreground shadow-md outline-none">
          <div className="mb-2 flex items-center justify-between">
            <button type="button" aria-label="Month before" className={arrow} onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft className="h-4 w-4" /></button>
            <span className="text-sm font-semibold" aria-live="polite">{MONTHS[m - 1]} {y}</span>
            <button type="button" aria-label="Month after" className={arrow} onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight className="h-4 w-4" /></button>
          </div>
          <table className="w-full table-fixed border-collapse text-center text-sm">
            <thead><tr>{["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <th key={d} className="pb-1 text-[11px] font-medium text-muted-foreground">{d}</th>)}</tr></thead>
            <tbody>{monthWeeks(month).map((week) => (
              <tr key={week[0]}>{week.map((d) => (
                <td key={d} className="p-0.5">
                  <button type="button" disabled={outside(d)} aria-label={isoToText(d)} aria-pressed={d === iso} onClick={() => pick(d)}
                    className={cn("h-8 w-full rounded-md tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-30",
                      d === iso ? "bg-primary font-semibold text-primary-foreground" : cn("cursor-pointer hover:bg-muted", d === todayIso() && "font-semibold text-primary ring-1 ring-inset ring-primary/50", !d.startsWith(month) && "text-muted-foreground/60"))}>
                    {Number(d.slice(8))}
                  </button>
                </td>
              ))}</tr>
            ))}</tbody>
          </table>
          <div className="mt-2 flex flex-wrap gap-1.5 border-t pt-2">
            {ranges?.map((r) => (
              <button key={r.label} type="button" aria-pressed={r.on} onClick={() => { touch(); setDraft(null); setOpen(false); r.pick(); inner.current?.focus(); }}
                className={cn("cursor-pointer rounded-md border px-2 py-1 text-xs font-medium", r.on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card hover:border-primary/60 hover:bg-muted")}>{r.label}</button>
            ))}
            {(quick ?? (ranges?.length ? [] : [{ label: "Today", value: todayIso() }])).map((q) => (
              <button key={q.label} type="button" disabled={outside(q.value)} onClick={() => pick(q.value)}
                className={cn("rounded-md border px-2 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40", q.value === iso ? "border-primary bg-primary text-primary-foreground" : "cursor-pointer border-input bg-card hover:border-primary/60 hover:bg-muted")}>{q.label}</button>
            ))}
            {iso && <button type="button" onClick={() => pick("")} className="ml-auto cursor-pointer rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground">Clear</button>}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
});
DateBox.displayName = "DateBox";
