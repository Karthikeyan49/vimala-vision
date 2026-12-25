import { useContext, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { inr } from "@/lib/format";
import { ChevronDown, ChevronRight, ChevronUp, type LucideIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { sectionIcon } from "@/components/erp/sectionIcon";
import { useFieldAria } from "@/lib/fieldLabel";
import { FormPageContext } from "@/lib/panelContext";
import { UOM_SHORT } from "@/lib/units";
import { cn } from "@/lib/utils";
import { FIELD_WIDTH, IN_CELL } from "./widths";
import { useTableCards } from "@/hooks/useTableCards";
import "@/styles/card-table.css";
import { useFormTouch } from "@/components/erp/useTouchedForm";

/*
 * Fields that fit the data (docs/IMPLEMENTATION-PLAN.md §2): a choice of two to five is a
 * segmented control, a handful of tags are chips, sizes are a grid of quantity boxes, a count has
 * a stepper with its unit, money has the rupee sign. A plain text box is only for free text.
 * Every control works from the keyboard: arrows move, Enter/Space choose.
 */

export interface Choice<T extends string> { value: T; label: ReactNode; icon?: LucideIcon; hint?: string; disabled?: boolean }

/**
 * A choice of two to five as one row of buttons (work type, payment method, mode). Arrow keys move
 * the choice, as in a radio group. `data-segmented` keeps the enterprise skin from drawing it as tabs.
 */
export function SegmentedControl<const T extends string>({ value, onChange, options, size = "md", className, ariaLabel, fullWidth = false }: {
  value: T | null | undefined; onChange: (v: NoInfer<T>) => void; options: Choice<T>[]; size?: "sm" | "md" | "lg"; className?: string; ariaLabel?: string; fullWidth?: boolean;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const fieldAria = useFieldAria({ "aria-label": ariaLabel });
  const enabled = options.filter((o) => !o.disabled);
  const touch = useFormTouch();
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!dir || !enabled.length) return;
    e.preventDefault();
    const cur = enabled.findIndex((o) => o.value === options[i].value);
    const next = enabled[(cur + dir + enabled.length) % enabled.length];
    touch();
    onChange(next.value);
    refs.current[options.indexOf(next)]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={ariaLabel} {...fieldAria} data-segmented=""
      className={cn("max-w-full flex-wrap items-center gap-1 rounded-lg border border-border/80 bg-muted/35 p-1", fullWidth ? "flex w-full" : "inline-flex", className)}>
      {options.map((o, i) => {
        const on = o.value === value;
        const Icon = o.icon;
        return (
          <button key={o.value} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={on} disabled={o.disabled}
            tabIndex={on || (!value && i === 0) ? 0 : -1} title={o.hint ?? (o.disabled ? "Unavailable" : undefined)} onKeyDown={(e) => onKey(e, i)} onClick={() => onChange(o.value)}
            className={cn(
              "flex max-w-full items-center justify-center gap-1.5 rounded-md border px-3 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
              fullWidth ? "min-w-0 flex-auto whitespace-normal" : "shrink-0 whitespace-normal",
              size === "sm" ? "min-h-7 py-1 text-xs" : size === "lg" ? "min-h-11 py-2 text-base" : "min-h-8 py-1 text-sm",
              "leading-tight",
              o.disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer",
              on
                ? cn("border-primary bg-primary font-semibold text-primary-foreground shadow-sm", !o.disabled && "hover:bg-primary/90")
                : cn("border-input bg-card font-medium text-foreground", !o.disabled && "hover:border-primary/60 hover:bg-muted"),
            )}>
            {Icon && <Icon className={cn("shrink-0", size === "lg" ? "h-5 w-5" : size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4")} />}<span className="min-w-0 break-words">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Tags to pick from (sizes, roles, days). Single choice unless `multiple`. `allowClear`: clicking the
 * chosen chip again clears a single choice back to "" (an optional field such as gender).
 */
export function ChoiceChips<const T extends string>({ value, onChange, options, multiple = false, allowClear = false, className, ariaLabel }: {
  value: T[] | T | null | undefined; onChange: (v: NoInfer<T>[] | NoInfer<T>) => void; options: Choice<T>[]; multiple?: boolean; allowClear?: boolean; className?: string; ariaLabel?: string;
}) {
  const fieldAria = useFieldAria({ "aria-label": ariaLabel });
  const chosen = new Set<T>(Array.isArray(value) ? value : value ? [value] : []);
  const toggle = (v: T) => {
    if (!multiple) return onChange(allowClear && chosen.has(v) ? ("" as T) : v);
    const next = new Set(chosen);
    if (next.has(v)) next.delete(v); else next.add(v);
    onChange(options.map((o) => o.value).filter((x) => next.has(x)));
  };
  return (
    <div className={cn("flex flex-wrap gap-1.5", className)} role={multiple ? "group" : "radiogroup"} aria-label={ariaLabel} {...fieldAria}>
      {options.map((o) => {
        const on = chosen.has(o.value);
        const Icon = o.icon;
        return (
          <button key={o.value} type="button" role={multiple ? "checkbox" : "radio"} aria-checked={on} disabled={o.disabled}
            title={o.hint ?? (o.disabled ? "Unavailable" : undefined)} onClick={() => toggle(o.value)}
            className={cn(
              "inline-flex min-h-8 max-w-full items-center justify-center gap-1.5 rounded-full border px-3 py-1 text-center text-sm leading-tight whitespace-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
              o.disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer",
              on
                ? cn("border-primary bg-primary font-semibold text-primary-foreground shadow-sm", !o.disabled && "hover:bg-primary/90")
                : cn("border-input bg-card font-medium text-foreground", !o.disabled && "hover:border-primary/60 hover:bg-muted"),
            )}>
            {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
            <span className="min-w-0 break-words">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * A count with its unit inside ("12 pcs", "2.5 m") and a small ▲ / ▼ pair at the right edge. ArrowUp /
 * ArrowDown step it, Shift steps by 10. Pieces and sets stay whole; metres, a step below 1 or
 * `allowDecimal` take decimals (half-day leave, 8.5 hours). `allowNegative` (or a `min` below 0) takes
 * a minus sign (a stock adjustment of −5). The figure is right-aligned, like every amount, so a long
 * one stays readable in a narrow table cell.
 */
export function NumberStepper({ value, onChange, uom, step, min, max, className, id, autoFocus, disabled, onEnter, allowDecimal = false, allowNegative = false, placeholder, "aria-label": ariaLabel }: {
  value: string | number; onChange: (v: string) => void; uom?: string | null; step?: number; min?: number; max?: number; className?: string; id?: string; autoFocus?: boolean; disabled?: boolean; onEnter?: () => void;
  allowDecimal?: boolean; allowNegative?: boolean; placeholder?: string;
  /** For a box with no Field around it (a cell of a line table). */
  "aria-label"?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const s = step ?? (uom === "m" ? 0.5 : 1);
  const whole = uom !== "m" && !allowDecimal && Number.isInteger(s);
  const lo = min ?? (allowNegative ? -Infinity : 0);
  const signed = lo < 0;
  const clamp = (n: number) => {
    let x = Math.max(lo, max !== undefined ? Math.min(max, n) : n);
    x = whole ? Math.round(x) : Math.round(x * 1000) / 1000;
    return String(x);
  };
  const cur = Number(value || 0);
  const touch = useFormTouch();
  const bump = (dir: number, big = false) => { touch(); onChange(clamp(cur + dir * s * (big ? 10 : 1))); };
  const unit = uom ? UOM_SHORT[uom] ?? uom : null;
  // The arrows keep the caret in the box (no blur, no lost selection) and do nothing past min / max.
  const arrow = "flex flex-1 cursor-pointer items-center justify-center text-foreground/70 transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-foreground/70";
  return (
    <div data-kind="stepper"
      className={cn("flex h-10 w-full items-stretch overflow-hidden rounded-md border border-input bg-field ring-offset-background focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2",
        FIELD_WIDTH.count, IN_CELL, disabled && "cursor-not-allowed opacity-50", className)}>
      <Input ref={ref} id={id} aria-label={ariaLabel} autoFocus={autoFocus} disabled={disabled} placeholder={placeholder} inputMode={whole && !signed ? "numeric" : "decimal"} value={value} data-own-enter={onEnter ? "" : undefined}
        className={cn("h-auto w-0 min-w-0 flex-1 rounded-none border-0 bg-transparent py-0 pl-2.5 text-right tabular-nums focus-visible:ring-0 focus-visible:ring-offset-0 disabled:opacity-100", unit ? "pr-1" : "pr-2")}
        onChange={(e) => {
          let v = e.target.value.replace(whole ? (signed ? /[^\d-]/g : /[^\d]/g) : (signed ? /[^\d.-]/g : /[^\d.]/g), "");
          if (signed) v = (v.startsWith("-") ? "-" : "") + v.replace(/-/g, "");
          onChange(v);
        }}
        onBlur={() => { if (value !== "" && value !== null && value !== "-") onChange(clamp(Number(value))); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") { e.preventDefault(); bump(1, e.shiftKey); }
          else if (e.key === "ArrowDown") { e.preventDefault(); bump(-1, e.shiftKey); }
          else if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); }
        }} />
      {unit && <span aria-hidden onMouseDown={(e) => { e.preventDefault(); ref.current?.focus(); }} className="flex shrink-0 cursor-text select-none items-center pr-2 text-xs text-muted-foreground">{unit}</span>}
      <div className="flex w-6 shrink-0 flex-col border-l border-input [@media(pointer:coarse)]:w-9">
        <button data-form-edit="" type="button" tabIndex={-1} disabled={disabled || (max !== undefined && cur >= max)} aria-label="More" title="Increase" onMouseDown={(e) => e.preventDefault()} onClick={() => bump(1)} className={arrow}><ChevronUp className="h-3.5 w-3.5" /></button>
        <button data-form-edit="" type="button" tabIndex={-1} disabled={disabled || cur <= lo} aria-label="Less" title="Decrease" onMouseDown={(e) => e.preventDefault()} onClick={() => bump(-1)} className={cn(arrow, "border-t border-input")}><ChevronDown className="h-3.5 w-3.5" /></button>
      </div>
    </div>
  );
}

/**
 * Rupees: ₹ inside the box, right-aligned figures, two decimals at most. `allowNegative` for amounts
 * that can go below zero (an opening balance in overdraft, an adjustment, a difference). `min` / `max`
 * work like a number box's: outside them the box turns red and the form will not submit (the browser
 * says "At least ₹0.01" / "Not more than ₹1,250.00"), as `<input type="number" max>` did.
 */
export function MoneyInput({ value, onChange, className, id, placeholder = "0", autoFocus, disabled, onEnter, allowNegative = false, min, max, "aria-label": ariaLabel }: {
  value: string | number; onChange: (v: string) => void; className?: string; id?: string; placeholder?: string; autoFocus?: boolean; disabled?: boolean; onEnter?: () => void; allowNegative?: boolean;
  min?: number | null; max?: number | null;
  /** For a box with no Field around it (a cell of a line table). */
  "aria-label"?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const n = value === "" || value === null || value === undefined || value === "-" ? null : Number(value);
  const problem = n === null || Number.isNaN(n) ? "" : min !== undefined && min !== null && n < min - 0.0001 ? `At least ${inr(min)}` : max !== undefined && max !== null && n > max + 0.0001 ? `Not more than ${inr(max)}` : "";
  useEffect(() => { ref.current?.setCustomValidity(problem); }, [problem]);
  return (
    <div data-kind="money" className={cn("relative w-full", FIELD_WIDTH.money, IN_CELL, className)}>
      <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-sm text-muted-foreground">₹</span>
      <Input ref={ref} id={id} aria-label={ariaLabel} autoFocus={autoFocus} disabled={disabled} inputMode="decimal" placeholder={placeholder} value={value} data-own-enter={onEnter ? "" : undefined} title={problem || undefined} aria-invalid={problem ? true : undefined}
        className={cn("pl-6 pr-2.5 text-right tabular-nums", problem && "border-destructive focus-visible:ring-destructive")}
        onChange={(e) => {
          const v = e.target.value.replace(allowNegative ? /[^\d.-]/g : /[^\d.]/g, "");
          if ((allowNegative ? /^-?\d*(\.\d{0,2})?$/ : /^\d*(\.\d{0,2})?$/).test(v)) onChange(v);
        }}
        onKeyDown={(e) => { if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); } }} />
    </div>
  );
}

/** A yes/no setting as a row: the label and its meaning on the left, the switch on the right. */
export function SwitchRow({ label, hint, checked, onChange, disabled, title }: { label: ReactNode; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string }) {
  return (
    <label
      title={title ?? (disabled ? "Cannot be changed" : undefined)}
      className={cn(
        "flex items-center justify-between gap-4 rounded-lg border px-3 py-2.5 transition-colors",
        disabled
          ? "cursor-not-allowed border-border bg-muted/40 opacity-55"
          : cn("cursor-pointer", checked ? "border-primary/50 bg-primary/[0.04] hover:border-primary/70" : "border-input bg-card hover:border-primary/50 hover:bg-muted/50"),
      )}
    >
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </label>
  );
}

export interface SizeCell { key: string; label: string; stock?: number | null; disabled?: boolean }

/**
 * Sizes as columns, a quantity under each (the way the school order books are written: 22 24 26 …).
 * ←/→ and Tab move between sizes, ↑/↓ change the quantity, the total is kept beside it. Stock
 * under a size, when given, turns red where the quantity is more than there is.
 */
export function SizeQtyGrid({ sizes, values, onChange, uom = "pc", showStock = false, autoFocus = false, focusKey, className, onEnter }: {
  sizes: SizeCell[]; values: Record<string, string>; onChange: (v: Record<string, string>) => void; uom?: string; showStock?: boolean; autoFocus?: boolean; focusKey?: string; className?: string; onEnter?: () => void;
}) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const { box, cards } = useTableCards(sizes.length);
  const focusIndex = focusKey ? sizes.findIndex((s) => s.key === focusKey) : 0;
  useEffect(() => {
    if (autoFocus && focusIndex >= 0) refs.current[focusIndex]?.focus();
  }, [autoFocus, focusIndex]);
  const whole = uom !== "m";
  const total = sizes.reduce((s, z) => s + (Number(values[z.key]) || 0), 0);
  const touch = useFormTouch();
  const set = (k: string, v: string) => { touch(); onChange({ ...values, [k]: v.replace(whole ? /[^\d]/g : /[^\d.]/g, "") }); };
  const move = (i: number, d: number) => { const n = refs.current[i + d]; if (n) { n.focus(); n.select(); } };
  return (
    <div ref={box} data-card-table="" data-size-grid="" data-cards={cards ? "" : undefined} className={cn("overflow-x-auto rounded-lg border", className)}>
      <table className="w-full border-collapse text-sm">
        <thead className="bg-muted/50">
          <tr>
            {sizes.map((z) => <th key={z.key} className="min-w-[3.75rem] border-r px-1 py-1.5 text-center text-xs font-semibold text-muted-foreground last:border-r-0">{z.label}</th>)}
            <th className="min-w-[4.5rem] bg-muted px-2 py-1.5 text-right text-xs font-semibold">Total</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            {sizes.map((z, i) => {
              const n = Number(values[z.key]) || 0;
              const over = showStock && z.stock !== undefined && z.stock !== null && n > z.stock;
              return (
                <td key={z.key} data-label={z.label} className="border-r p-1 last:border-r-0">
                  <input ref={(el) => { refs.current[i] = el; }} aria-label={`Size ${z.label}`} data-own-enter={onEnter ? "" : undefined} inputMode={whole ? "numeric" : "decimal"} disabled={z.disabled}
                    value={values[z.key] ?? ""} placeholder="0"
                    onChange={(e) => set(z.key, e.target.value)}
                    onFocus={(e) => e.currentTarget.select()}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowRight" && e.currentTarget.selectionStart === e.currentTarget.value.length) { e.preventDefault(); move(i, 1); }
                      else if (e.key === "ArrowLeft" && e.currentTarget.selectionStart === 0) { e.preventDefault(); move(i, -1); }
                      else if (e.key === "ArrowUp") { e.preventDefault(); set(z.key, String(n + 1)); }
                      else if (e.key === "ArrowDown") { e.preventDefault(); set(z.key, String(Math.max(0, n - 1))); }
                      else if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); }
                    }}
                    className={cn("h-9 w-full rounded-md border bg-card text-center tabular-nums outline-none focus:border-primary focus:ring-2 focus:ring-primary/30 disabled:bg-muted disabled:opacity-50",
                      over && "border-red-400 text-red-700")} />
                  {showStock && <p className={cn("mt-0.5 text-center text-[10px] tabular-nums", over ? "font-semibold text-red-600" : "text-muted-foreground")}>{z.stock ?? "—"}</p>}
                </td>
              );
            })}
            <td data-label="Total" className="bg-muted/40 px-2 text-right font-semibold tabular-nums">{whole ? total : Math.round(total * 1000) / 1000}<span className="ml-1 text-xs font-normal text-muted-foreground">{UOM_SHORT[uom] ?? uom}</span></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** A keycap: <Kbd>F9</Kbd>. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cn("inline-flex h-5 min-w-5 items-center justify-center rounded border border-b-2 bg-muted px-1 font-sans text-[10px] font-semibold text-muted-foreground", className)}>{children}</kbd>;
}

/** A row of shortcut hints: [["F9", "Cash"], ["F10", "UPI"]]. */
export function KeyHints({ items, className }: { items: [string, string][]; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground", className)}>
      {items.map(([k, l]) => <span key={k} className="inline-flex items-center gap-1"><Kbd>{k}</Kbd>{l}</span>)}
    </div>
  );
}

/**
 * A titled group of fields inside a form, so a long form reads as a few short ones. On a form's own page it is a
 * section card with an icon; in a pop-up it is a heading over its fields. The fields stand two in a row.
 * `collapsible`: for details most entries skip. It starts closed and opens from its heading. The fields
 * stay mounted while closed, so nothing typed is lost; `summary` says on the closed heading what is set.
 */
export function FieldGroup({ title, hint, icon, action, children, className, cols = 2, collapsible = false, summary, forceOpen = false }: {
  title?: string; hint?: ReactNode; children: ReactNode; className?: string; cols?: 1 | 2 | 3 | 4;
  /** Left out: chosen from the title. Shown on a form's page only. */
  icon?: LucideIcon;
  /** The group's own button, on the right of its title. */
  action?: ReactNode;
  collapsible?: boolean; summary?: ReactNode;
  /** Opens a closed group, e.g. when the server refused one of its fields. */
  forceOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const card = useContext(FormPageContext);
  useEffect(() => { if (forceOpen) setOpen(true); }, [forceOpen]);
  const folds = collapsible && !!title;
  const shown = !folds || open;
  const Icon = icon ?? sectionIcon(title);
  const note = folds && !open && summary ? summary : hint;
  const foldWord = <span className="inline-flex shrink-0 items-center rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-accent-foreground transition-colors group-hover:border-primary/60 group-hover:bg-primary/[0.16]">{open ? "Hide" : "Show"}</span>;
  const body = (
    <div
      id={bodyId}
      hidden={!shown}
      data-field-cols={cols}
      onInvalidCapture={(e) => {
        if (!shown) {
          e.currentTarget.hidden = false;
          e.currentTarget.classList.remove("hidden");
          setOpen(true);
        }
      }}
      className={cn("grid grid-cols-1 gap-3", cols === 2 && "sm:grid-cols-2", cols === 3 && "sm:grid-cols-3", cols === 4 && "sm:grid-cols-2 lg:grid-cols-4", !shown && "hidden")}
    ><FormPageContext.Provider value={false}>{children}</FormPageContext.Provider></div>
  );

  if (card) {
    const heading = (
      <>
        <span data-form-section-icon="" aria-hidden="true"><Icon className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1"><h2 id={`${bodyId}-title`}>{title}</h2>{note && <p>{note}</p>}</div>
      </>
    );
    return (
      <section role="group" aria-labelledby={title ? `${bodyId}-title` : undefined} data-form-section="" className={className}>
        {title && (folds
          ? <button type="button" data-form-section-heading="" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((v) => !v)}
              className="group w-full cursor-pointer rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{heading}{foldWord}</button>
          : <div data-form-section-heading="">{heading}{action}</div>)}
        {body}
      </section>
    );
  }
  return (
    <fieldset className={cn("space-y-3", className)}>
      {title && !folds && (
        <legend className="mb-1 w-full border-b pb-1.5">
          <span className="text-sm font-semibold text-foreground">{title}</span>
          {hint && <span className="ml-2 text-xs text-muted-foreground">{hint}</span>}
        </legend>
      )}
      {folds && (
        <legend className="w-full">
          <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((v) => !v)}
            className="group flex w-full items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span className="text-sm font-medium text-foreground">{title}</span>
              {note && <span className="min-w-0 break-words text-xs text-muted-foreground">{note}</span>}
            </span>
            {foldWord}
          </button>
        </legend>
      )}
      {action && !folds && <div className="flex justify-end">{action}</div>}
      {body}
    </fieldset>
  );
}

export { CodeInput, DateInput, DateRangeInput, DateTimeInput, MonthInput, monthLabel, PercentInput, PhoneInput, ReadonlyValue, TimeInput } from "./inputs";
export { SuggestSelect, type Suggestion } from "./SuggestSelect";
export { LocationInput, mapsLink, type Place } from "./LocationInput";
