import { type CSSProperties, type ReactNode } from "react";
import { CheckCircle2, Clock, Percent, Phone } from "lucide-react";
import { DateBox } from "@/components/ui/date-box";
import { Input } from "@/components/ui/input";
import { isValidGstin } from "@/lib/gst";
import { addDaysIso, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";
import { FIELD_WIDTH, IN_CELL } from "./widths";

/*
 * Inputs for the kinds of value a plain text box gets wrong (docs/UI-COMPONENT-GUIDE.md):
 * dates, date ranges, months, times, percentages, phone numbers and official codes. Every one
 * keeps the value as the same string the API takes ("2026-11-13", "2026-11", "09:30", "12.5",
 * "9842012345", "33ABCDE1234F1Z5"), so swapping a page's <Input> for one of these changes
 * nothing that is saved.
 */

type DatePreset = "today" | "tomorrow" | "yesterday" | "+7" | "+15" | "+30" | "+60" | "monthStart" | "monthEnd";

const monthEnd = () => { const d = new Date(); return todayIso().slice(0, 8) + String(new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()).padStart(2, "0"); };
const PRESET: Record<DatePreset, [string, () => string]> = {
  today: ["Today", todayIso],
  tomorrow: ["Tomorrow", () => addDaysIso(todayIso(), 1)!],
  yesterday: ["Yesterday", () => addDaysIso(todayIso(), -1)!],
  "+7": ["+7 days", () => addDaysIso(todayIso(), 7)!],
  "+15": ["+15 days", () => addDaysIso(todayIso(), 15)!],
  "+30": ["+30 days", () => addDaysIso(todayIso(), 30)!],
  "+60": ["+60 days", () => addDaysIso(todayIso(), 60)!],
  monthStart: ["1st of month", () => todayIso().slice(0, 8) + "01"],
  monthEnd: ["Month end", monthEnd],
};

const presetChipClass = (on: boolean, off = false) =>
  cn(
    "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    off ? "cursor-not-allowed opacity-45" : "cursor-pointer",
    on
      ? cn("border-primary bg-primary font-semibold text-primary-foreground shadow-sm", !off && "hover:bg-primary/90")
      : cn("border-input bg-card font-medium text-foreground", !off && "hover:border-primary/60 hover:bg-muted"),
  );

/**
 * One date (YYYY-MM-DD in and out, 24-12-2026 on screen). The dates people pick most ("Today", "+30 days") sit on
 * the calendar that opens with the box, not under every box, so a form stays one clean row per field.
 */
export function DateInput({ value, onChange, min, max, presets, id, disabled, className, autoFocus, "aria-label": ariaLabel }: {
  value: string | null | undefined; onChange: (v: string) => void; min?: string; max?: string; presets?: DatePreset[];
  id?: string; disabled?: boolean; className?: string; autoFocus?: boolean;
  /** For a box with no Field around it (a cell of a table). */
  "aria-label"?: string;
}) {
  return (
    <DateBox id={id} aria-label={ariaLabel} autoFocus={autoFocus} disabled={disabled} min={min} max={max} value={value} onChange={onChange}
      quick={presets?.length ? presets.map((p) => ({ label: PRESET[p][0], value: PRESET[p][1]() })) : undefined} className={cn(FIELD_WIDTH.date, IN_CELL, className)} />
  );
}

type RangePreset = "today" | "yesterday" | "week" | "last7" | "month" | "lastMonth" | "last30" | "quarter" | "fy";

function rangeOf(p: RangePreset): [string, string] {
  const t = todayIso();
  const d = new Date();
  const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  switch (p) {
    case "today": return [t, t];
    case "yesterday": { const y = addDaysIso(t, -1)!; return [y, y]; }
    case "week": { const w = new Date(d); w.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return [iso(w), t]; }
    case "last7": return [addDaysIso(t, -6)!, t];
    case "month": return [t.slice(0, 8) + "01", t];
    case "lastMonth": { const a = new Date(d.getFullYear(), d.getMonth() - 1, 1); const b = new Date(d.getFullYear(), d.getMonth(), 0); return [iso(a), iso(b)]; }
    case "last30": return [addDaysIso(t, -29)!, t];
    case "quarter": { const q = new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1); return [iso(q), t]; }
    case "fy": { const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1; return [`${y}-04-01`, t]; }
  }
}
const RANGE_LABEL: Record<RangePreset, string> = { today: "Today", yesterday: "Yesterday", week: "This week", last7: "Last 7 days", month: "This month", lastMonth: "Last month", last30: "Last 30 days", quarter: "This quarter", fy: "This FY" };
const IN_CALENDAR: RangePreset[] = ["today", "week", "month", "lastMonth", "quarter", "fy"];

/**
 * A From – To pair for reports and list filters. The usual ranges (This week, Last month, This FY) are on the calendar
 * of both boxes; `presets` also puts some beside them, and `presets={[]}` takes the ranges away (a price's valid dates).
 * `onChange` gets both ends at once, so a range is never left half set.
 */
export function DateRangeInput({ from, to, onChange, presets = ["today", "week", "month", "lastMonth", "fy"], className, disabled }: {
  from: string | null | undefined; to: string | null | undefined; onChange: (from: string, to: string) => void; presets?: RangePreset[]; className?: string; disabled?: boolean;
}) {
  const isOn = (p: RangePreset) => { const [a, b] = rangeOf(p); return from === a && to === b; };
  const ranges = presets.length ? IN_CALENDAR.map((p) => ({ label: RANGE_LABEL[p], on: isOn(p), pick: () => onChange(...rangeOf(p)) })) : undefined;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5", className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        <DateBox ranges={ranges} aria-label="From" disabled={disabled} value={from ?? ""} max={to || undefined} onChange={(d) => onChange(d, to ?? "")} className="w-36 max-w-full" />
        <span className="text-xs text-muted-foreground">to</span>
        <DateBox ranges={ranges} aria-label="To" disabled={disabled} value={to ?? ""} min={from || undefined} onChange={(d) => onChange(from ?? "", d)} className="w-36 max-w-full" />
      </div>
      {presets.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {presets.map((p) => {
            const [a, b] = rangeOf(p);
            const on = isOn(p);
            return (
              <button data-form-edit="" key={p} type="button" disabled={disabled} title={disabled ? "Date range cannot be changed" : undefined} onClick={() => onChange(a, b)}
                className={presetChipClass(on, Boolean(disabled))}>
                {RANGE_LABEL[p]}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A month (YYYY-MM): payroll, GST returns, reconciliation. "This month" / "Last month" under it. */
export function MonthInput({ value, onChange, id, disabled, className, max, quick = true, "aria-label": ariaLabel }: {
  value: string | null | undefined; onChange: (v: string) => void; id?: string; disabled?: boolean; className?: string; max?: string; quick?: boolean;
  /** For a box with no Field around it (a cell of a table). */
  "aria-label"?: string;
}) {
  const now = todayIso().slice(0, 7);
  const d = new Date();
  const last = `${new Date(d.getFullYear(), d.getMonth() - 1, 1).getFullYear()}-${String(new Date(d.getFullYear(), d.getMonth() - 1, 1).getMonth() + 1).padStart(2, "0")}`;
  return (
    <div className={cn("space-y-1", className)}>
      <Input id={id} aria-label={ariaLabel} type="month" disabled={disabled} max={max} value={value ?? ""} onChange={(e) => onChange(e.target.value)} className="w-44 tabular-nums" />
      {quick && (
        <div className="flex gap-1">
          {([["This month", now], ["Last month", last]] as const).map(([l, v]) => {
            const off = Boolean(disabled || (max !== undefined && v > max));
            const reason = disabled ? "Month cannot be changed" : max !== undefined && v > max ? `After latest month (${max})` : undefined;
            return (
              <button data-form-edit="" key={l} type="button" disabled={off} title={off ? reason : undefined} onClick={() => onChange(v)}
                className={presetChipClass(value === v, off)}>{l}</button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A date and time together (YYYY-MM-DDTHH:MM): a call-back, a pickup slot. "Now" fills the present minute. */
export function DateTimeInput({ value, onChange, min, max, id, disabled, className, now = true, "aria-label": ariaLabel }: {
  value: string | null | undefined; onChange: (v: string) => void; min?: string; max?: string; id?: string; disabled?: boolean; className?: string; now?: boolean;
  /** For a box with no Field around it (a cell of a table). */
  "aria-label"?: string;
}) {
  const [day, time] = [(value ?? "").slice(0, 10), (value ?? "").slice(11, 16)];
  const present = () => { const d = new Date(); return `${todayIso()}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <DateBox id={id} aria-label={ariaLabel} disabled={disabled} min={min?.slice(0, 10)} max={max?.slice(0, 10)} value={day} onChange={(d) => onChange(d ? `${d}T${time || "09:00"}` : "")} className="w-36" />
      <Input aria-label="Time" type="time" disabled={disabled || !day} value={time} onChange={(e) => onChange(day ? `${day}T${e.target.value || "00:00"}` : "")} className="w-32 tabular-nums" />
      {now && <button data-form-edit="" type="button" disabled={disabled} title={disabled ? "Date and time cannot be changed" : "Fill current date and time"} onClick={() => onChange(present())} className={presetChipClass(false, Boolean(disabled))}>Now</button>}
    </div>
  );
}

/** A time of day (HH:MM): shifts, check-in / check-out, schedules. */
export function TimeInput({ value, onChange, id, disabled, className, step, "aria-label": ariaLabel }: {
  value: string | null | undefined; onChange: (v: string) => void; id?: string; disabled?: boolean; className?: string; step?: number;
  /** For a box with no Field around it (a cell of a table). */
  "aria-label"?: string;
}) {
  return (
    <div className={cn("relative w-36", className)}>
      <Clock className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input id={id} aria-label={ariaLabel} type="time" step={step} disabled={disabled} value={value ?? ""} onChange={(e) => onChange(e.target.value)} className="pl-8 tabular-nums" />
    </div>
  );
}

/**
 * A percentage: % inside the box, 0 – max (100), two decimals at most. GST rate, discount, wastage,
 * commission. `allowNegative` for a change that can go down (growth −10 %, a price cut of −5 %).
 */
export function PercentInput({ value, onChange, max = 100, id, disabled, className, placeholder = "0", allowNegative = false, "aria-label": ariaLabel }: {
  value: string | number | null | undefined; onChange: (v: string) => void; max?: number; id?: string; disabled?: boolean; className?: string; placeholder?: string; allowNegative?: boolean;
  /** For a box with no Field around it (a cell of a table). */
  "aria-label"?: string;
}) {
  return (
    <div data-kind="percent" className={cn("relative w-full", FIELD_WIDTH.percent, IN_CELL, className)}>
      <Input id={id} aria-label={ariaLabel} inputMode="decimal" disabled={disabled} placeholder={placeholder} value={value ?? ""} className="pl-2.5 pr-7 text-right tabular-nums"
        onChange={(e) => {
          const v = e.target.value.replace(allowNegative ? /[^\d.-]/g : /[^\d.]/g, "");
          if ((allowNegative ? /^-?\d*(\.\d{0,2})?$/ : /^\d*(\.\d{0,2})?$/).test(v) && (v === "" || v === "-" || Math.abs(Number(v)) <= max)) onChange(v);
        }} />
      <Percent className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
    </div>
  );
}

/** Digits only; a pasted "+91 …" or "0…" before ten digits is dropped. */
const tenDigits = (raw: string) => {
  let d = raw.replace(/\D/g, "");
  if (d.length > 10 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return d.slice(0, 10);
};

/** An Indian mobile number: +91 shown, digits only, ten at most, a hint until it has ten. */
export function PhoneInput({ value, onChange, id, disabled, className, placeholder = "98420 12345", autoFocus, "aria-label": ariaLabel }: {
  value: string | null | undefined; onChange: (v: string) => void; id?: string; disabled?: boolean; className?: string; placeholder?: string; autoFocus?: boolean;
  /** For a box with no Field around it (a cell of a table). */
  "aria-label"?: string;
}) {
  const v = value ?? "";
  return (
    <div data-kind="phone" className={cn("relative w-full", FIELD_WIDTH.phone, IN_CELL, className)}>
      <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center gap-1 text-sm text-muted-foreground"><Phone className="h-3.5 w-3.5" />+91</span>
      <Input id={id} aria-label={ariaLabel} type="tel" inputMode="tel" autoComplete="tel" autoFocus={autoFocus} disabled={disabled} placeholder={placeholder} value={v} className="pl-14 tabular-nums"
        onChange={(e) => onChange(tenDigits(e.target.value))} />
      {v.length > 0 && v.length < 10 && <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-[11px] text-amber-700">{v.length}/10</span>}
    </div>
  );
}

/**
 * An official code typed in capitals: GSTIN, PAN, IFSC, HSN, vehicle number, Udyam number.
 * Capitals and digits only (plus `extra` characters such as "-"), cut at `length`, in a fixed-width
 * font. `kind="gstin"` also ticks a valid GSTIN.
 */
export function CodeInput({ value, onChange, length, kind, extra = "", digitsOnly = false, id, disabled, className, placeholder, "aria-label": ariaLabel }: {
  /** A number-only code (e-way bill no., IRN acknowledgement no.): digits only, numeric keypad. */
  digitsOnly?: boolean;
  value: string | null | undefined; onChange: (v: string) => void; length?: number; kind?: "gstin"; extra?: string; id?: string; disabled?: boolean; className?: string; placeholder?: string;
  /** For a box with no Field around it (a cell of a table). */
  "aria-label"?: string;
}) {
  const v = (value ?? "").toUpperCase();
  const strip = digitsOnly ? /\D/g : new RegExp(`[^0-9A-Z${extra.replace(/[\]\\^-]/g, "\\$&")}]`, "g");
  const ok = kind === "gstin" && v.length === 15 && isValidGstin(v);
  // A code of known length gets a box that fits it (a 15-letter GSTIN, an 8-digit HSN), not the whole row.
  const fit = length ? ({ "--code-w": `calc(${length * 1.15}ch + ${kind === "gstin" ? 3.5 : 2}rem)` } as CSSProperties) : undefined;
  return (
    <div style={fit} className={cn("relative w-full", length && "max-w-[var(--code-w)]", length && IN_CELL, className)}>
      <Input id={id} aria-label={ariaLabel} disabled={disabled} placeholder={placeholder} value={v} maxLength={length} inputMode={digitsOnly ? "numeric" : undefined} className={cn("font-mono uppercase tracking-wide", kind === "gstin" && "pr-8")}
        onChange={(e) => { const x = e.target.value.toUpperCase().replace(strip, ""); onChange(length ? x.slice(0, length) : x); }} />
      {ok && <CheckCircle2 aria-label="Valid GSTIN" className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-600" />}
    </div>
  );
}

/** Read-only value shown where a field would be (a computed total, a value taken from the record). */
export function ReadonlyValue({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex min-h-10 items-center break-words rounded-md border border-dashed bg-muted/40 px-3 py-1.5 text-sm tabular-nums", className)}>{children}</div>;
}
