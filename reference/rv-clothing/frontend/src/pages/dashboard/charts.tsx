import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * The dashboard's charts, drawn as plain HTML. Thin bars with a rounded end, the numbers printed beside or on pointing
 * (so colour is never the only cue), colours from the --viz tokens, which have their own dark steps.
 */

/** Round steps for an axis: 0, 5,000, 10,000. */
function ticks(max: number, min: number): number[] {
  const raw = (max - min) / 4 || 1, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v < max + step * 0.999; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

export interface DayDatum { key: string; label: string; sub: string; value: number; /** Inside the chosen dates; the others are drawn faint. */ on: boolean; lines: { label: string; value: string }[] }

/** Money per day against an axis. Point at a day (or move to it with Tab) to read it; press it to open that day. */
export function DayChart({ data, name, format, height = 220, onPick }: { data: DayDatum[]; name: string; format: (n: number) => string; height?: number; onPick?: (key: string) => void }) {
  const [at, setAt] = useState<number | null>(null);
  const marks = ticks(Math.max(1, ...data.map((d) => d.value)), Math.min(0, ...data.map((d) => d.value)));
  const low = marks[0], span = marks[marks.length - 1] - low, y = (v: number) => ((v - low) / span) * 100;
  // Every day gets a column; only some get their name when there are many.
  const every = Math.ceil(data.length / 14);
  const shown = at === null ? null : data[at];
  return (
    <div className="flex gap-2">
      <div className="relative w-11 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground" style={{ height }} aria-hidden>
        {marks.map((m) => <span key={m} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${y(m)}%` }}>{format(m)}</span>)}
      </div>
      <div className="relative min-w-0 flex-1">
        <div className="relative" style={{ height }} onPointerLeave={() => setAt(null)}>
          {marks.map((m) => <span key={m} aria-hidden className={cn("absolute inset-x-0 border-t", m === 0 && "border-foreground/25")} style={{ bottom: `${y(m)}%` }} />)}
          <div className="absolute inset-0 flex">
            {data.map((d, i) => (
              <button key={d.key} type="button" aria-label={`${d.label} ${d.sub}: ${d.lines.map((l) => `${l.label} ${l.value}`).join(", ")}`}
                onPointerEnter={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(null)} onClick={() => onPick?.(d.key)}
                className="group relative min-w-0 flex-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className={cn("absolute inset-x-[14%] mx-auto max-w-6 transition-opacity", d.value < 0 ? "rounded-b-[4px]" : "rounded-t-[4px]", at === i ? "opacity-80" : d.on ? "opacity-100" : "opacity-35")}
                  style={{ bottom: `${y(Math.min(0, d.value))}%`, height: `${(Math.abs(d.value) / span) * 100}%`, minHeight: d.value ? 2 : 0, background: "var(--viz-1)" }} />
              </button>
            ))}
          </div>
          {shown && at !== null && (
            <div role="status" className="pointer-events-none absolute top-0 z-10 min-w-36 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
              style={at < data.length / 2 ? { left: `calc(${((at + 1) / data.length) * 100}% + 4px)` } : { right: `calc(${((data.length - at) / data.length) * 100}% + 4px)` }}>
              <p className="mb-1 text-muted-foreground">{shown.label}, {shown.sub}</p>
              {shown.lines.map((l) => <p key={l.label} className="flex items-baseline justify-between gap-4"><span className="text-muted-foreground">{l.label}</span><span className="font-semibold tabular-nums">{l.value}</span></p>)}
            </div>
          )}
        </div>
        <div className="mt-2 flex text-center text-[11px] leading-tight text-muted-foreground" aria-hidden>
          {data.map((d, i) => <span key={d.key} className={cn("min-w-0 flex-1 whitespace-nowrap", d.on && "font-medium text-foreground")}>{(data.length - 1 - i) % every === 0 && <><span className="hidden sm:block">{d.label}</span><span className="block">{d.sub.slice(0, 2)}</span></>}</span>)}
        </div>
        <div className="sr-only"><table><caption>{name} by day</caption><tbody>{data.map((d) => <tr key={d.key}><th scope="row">{d.label} {d.sub}</th>{d.lines.map((l) => <td key={l.label}>{l.label} {l.value}</td>)}</tr>)}</tbody></table></div>
      </div>
    </div>
  );
}

export interface PartDatum { key: string; label: string; value: number; color: string }

/** One total split into its parts: a bar, then each part with its share and amount. */
export function PartsBar({ data, format, empty }: { data: PartDatum[]; format: (n: number) => string; empty: string }) {
  const whole = data.reduce((s, d) => s + Math.max(0, d.value), 0);
  if (!data.length) return <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>;
  const share = (v: number) => (whole > 0 && v > 0 ? `${Math.round((v / whole) * 100)}%` : "");
  return (
    <div>
      <div className="flex h-3 gap-[2px] overflow-hidden rounded-full" aria-hidden>
        {data.filter((d) => d.value > 0).map((d) => <span key={d.key} title={`${d.label}: ${format(d.value)}, ${share(d.value)}`} className="h-full" style={{ width: `${(d.value / whole) * 100}%`, minWidth: 3, background: d.color }} />)}
      </div>
      <ul className="mt-3 divide-y">
        {data.map((d) => (
          <li key={d.key} className="flex items-center gap-2.5 py-2 text-sm">
            <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: d.color }} aria-hidden />
            <span className="flex-1">{d.label}</span>
            <span className="text-xs tabular-nums text-muted-foreground">{share(d.value)}</span>
            <span className="min-w-20 text-right font-medium tabular-nums">{format(d.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
