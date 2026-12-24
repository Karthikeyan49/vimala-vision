import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatQty, inr } from "@/lib/format";
import type { Hit } from "@/lib/pos/find";
import { cn } from "@/lib/utils";
import { plainName, sizeName } from "./rows";

/** Holds a small list under the box being typed in, or over it near the bottom of the screen. */
export function Under({ anchor, width, children }: { anchor: HTMLElement; width: number; children: ReactNode }) {
  const [at, setAt] = useState({ left: 0, top: 0, up: false });
  useEffect(() => {
    const place = () => {
      const r = anchor.getBoundingClientRect(), up = r.bottom + 300 > window.innerHeight && r.top > 300;
      setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)), top: up ? r.top - 4 : r.bottom + 4, up });
    };
    place();
    window.addEventListener("resize", place); document.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); document.removeEventListener("scroll", place, true); };
  }, [anchor, width]);
  return createPortal(
    <div data-pick-list="" className="fixed z-40 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-xl"
      style={{ left: at.left, top: at.top, width: `min(${width}px, calc(100vw - 16px))`, transform: at.up ? "translateY(-100%)" : undefined }}>{children}</div>, document.body);
}
/* eslint-disable react-refresh/only-export-components -- small helpers of every list */
/** A click on the list must not take the keyboard out of the box. */
export const keepFocus = (e: MouseEvent) => e.preventDefault();
export const optionClass = (on: boolean) => cn("cursor-pointer rounded-md px-2 py-1.5 text-sm", on && "bg-primary text-primary-foreground");
export const listHead = "border-b bg-muted/60 px-3 py-1.5 text-[11px] font-medium text-muted-foreground";

/* eslint-enable react-refresh/only-export-components */
const cols = "grid grid-cols-[minmax(0,1fr)_3rem_4.25rem_5rem] items-center gap-2 sm:grid-cols-[9rem_minmax(0,1fr)_4.5rem_4.5rem_5.5rem]";

/** What matches the letters typed: each size a row, with what is in the shop now. */
export function PickList({ anchor, hits, at, onAt, onPick, typed }: { anchor: HTMLElement; hits: Hit[]; at: number; onAt: (n: number) => void; onPick: (h: Hit) => void; typed: string }) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);
  return (
    <Under anchor={anchor} width={720}>
      <div className={cn(listHead, cols)}><span className="max-sm:hidden">SKU</span><span>Item</span><span>Size</span><span className="text-right">In shop</span><span className="text-right">Rate</span></div>
      <ul ref={list} role="listbox" aria-label="Matching items" className="max-h-64 overflow-y-auto p-1">
        {hits.map((h, n) => {
          const on = n === at, item = h.kind === "item" ? h.item : null, set = h.kind === "set" ? h.bundle : null;
          const here = item ? item.available : set!.available, godown = item?.godown_available ?? 0, rate = item ? item.rate : set!.price;
          return (
            <li key={item ? `i${item.id}` : `s${set!.id}`} role="option" aria-selected={on} onMouseDown={(e) => { keepFocus(e); onPick(h); }} onMouseMove={() => { if (!on) onAt(n); }} className={cn(cols, optionClass(on))}>
              <span className={cn("truncate text-xs tabular-nums max-sm:hidden", !on && "text-muted-foreground")}>{item?.variant_sku ?? set!.code}</span>
              <span className="truncate font-medium" title={item?.label ?? set!.name}>{item ? [plainName(item), item.colour].filter(Boolean).join(" · ") : set!.name}{set && <span className="ml-1.5 text-xs font-normal opacity-75">{set.kind === "set" ? "Set" : "Package"}</span>}</span>
              <span className="truncate tabular-nums">{item ? sizeName(item) : set!.size}</span>
              <span className={cn("text-right font-semibold tabular-nums", !on && (here > 0 ? "text-success" : "text-destructive"))}>{here > 0 ? formatQty(here) : godown > 0 ? <span title={`${formatQty(godown)} in the godown`}>0 (+{formatQty(godown)})</span> : "None"}</span>
              <span className="text-right tabular-nums">{rate > 0 ? inr(rate) : "Price missing"}</span>
            </li>
          );
        })}
        {!hits.length && <li className="px-3 py-5 text-center text-sm text-muted-foreground">Nothing matches “{typed}”</li>}
      </ul>
    </Under>
  );
}
