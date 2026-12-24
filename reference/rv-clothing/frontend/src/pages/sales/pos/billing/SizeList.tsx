import { useEffect, useRef } from "react";
import { formatQty, inr } from "@/lib/format";
import type { PosItem } from "@/lib/pos/store";
import { cn } from "@/lib/utils";
import { keepFocus, listHead, optionClass, Under } from "./PickList";
import { sizeName } from "./rows";

const cols = "grid grid-cols-[minmax(0,1fr)_4.5rem_4.5rem_5.5rem] items-center gap-2";

/** F4: the sizes this item comes in, with what is here and in the godown. Type a size to jump to it. */
export function SizeList({ anchor, items, current, at, onAt, onPick }: { anchor: HTMLElement; items: PosItem[]; current: number | null; at: number; onAt: (n: number) => void; onPick: (i: PosItem) => void }) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);
  return (
    <Under anchor={anchor} width={400}>
      <div className={cn(listHead, cols)}><span>Size</span><span className="text-right">In shop</span><span className="text-right">Godown</span><span className="text-right">Rate</span></div>
      <ul ref={list} role="listbox" aria-label="Sizes" className="max-h-64 overflow-y-auto p-1">
        {items.map((i, n) => (
          <li key={i.id} role="option" aria-selected={n === at} onMouseDown={(e) => { keepFocus(e); onPick(i); }} onMouseMove={() => { if (n !== at) onAt(n); }} className={cn(cols, "tabular-nums", optionClass(n === at))}>
            <span className={cn("truncate font-medium", i.id === current && "underline")}>{[sizeName(i), i.colour, i.size && i.tier].filter(Boolean).join(" · ") || i.label}</span>
            <span className={cn("text-right font-semibold", n !== at && (i.available > 0 ? "text-success" : "text-destructive"))}>{i.available > 0 ? formatQty(i.available) : "None"}</span>
            <span className="text-right">{formatQty(i.godown_available ?? 0)}</span>
            <span className="text-right">{i.rate > 0 ? inr(i.rate) : "Price missing"}</span>
          </li>
        ))}
        {!items.length && <li className="px-3 py-5 text-center text-sm text-muted-foreground">No such size</li>}
      </ul>
    </Under>
  );
}
