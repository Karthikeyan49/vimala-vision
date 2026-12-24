import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import { keepFocus, optionClass, Under } from "./PickList";

/** The look of every box in the lower panel. */
export const panelBox = "h-8 w-full min-w-0 rounded-md border border-input bg-muted px-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring read-only:cursor-default disabled:opacity-60 max-sm:h-10";

/** A box to choose one of a list by typing: letters narrow it, ↑ ↓ and Enter take one. The first line, or an emptied box, takes the choice away. */
export function ChoiceBox({ id, label, value, options, none, disabled, onPick, onKey }: {
  id: string; label: string; value: number | null; options: { id: number; name: string; hint?: string }[]; none: string; disabled?: boolean; onPick: (id: number | null) => void; onKey: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
  /** null = closed; else what is typed. */
  const [text, setText] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const box = useRef<HTMLInputElement>(null), list = useRef<HTMLUListElement>(null);
  const name = options.find((o) => o.id === value)?.name ?? "";
  const typed = (text ?? "").trim().toLowerCase();
  const rows: { id: number | null; name: string; hint?: string }[] = text === null ? [] : typed ? options.filter((o) => o.name.toLowerCase().includes(typed) || o.hint?.toLowerCase() === typed) : [{ id: null, name: none }, ...options];
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);
  const take = (o: { id: number | null } | undefined) => { setText(null); if (o && o.id !== value) onPick(o.id); };
  return (
    <>
      <input ref={box} id={id} data-next="" autoComplete="off" role="combobox" aria-expanded={text !== null} aria-label={label} disabled={disabled} className={panelBox} placeholder={name || none} value={text ?? name}
        onChange={(e) => { setText(e.target.value); setAt(0); }} onFocus={(e) => e.currentTarget.select()} onBlur={() => setText(null)}
        onClick={() => { if (text === null) { setText(""); setAt(options.findIndex((o) => o.id === value) + 1); } }}
        onKeyDown={(e) => {
          if (text !== null) {
            if (rows.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); setAt((n) => (n + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length); return; }
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setText(null); return; }
            if (e.key === "Enter") take(rows[at]);
          }
          onKey(e);
        }} />
      {text !== null && box.current && (
        <Under anchor={box.current} width={Math.max(260, box.current.offsetWidth)}>
          <ul ref={list} role="listbox" aria-label={label} className="max-h-64 overflow-y-auto p-1">
            {rows.map((o, n) => (
              <li key={o.id ?? "none"} role="option" aria-selected={n === at} onMouseDown={(e) => { keepFocus(e); take(o); }} onMouseMove={() => { if (n !== at) setAt(n); }} className={cn("flex justify-between gap-3", optionClass(n === at), o.id === value && "font-medium")}>
                <span className="truncate">{o.name}</span>{o.hint && <span className="text-xs opacity-75">{o.hint}</span>}
              </li>
            ))}
            {!rows.length && <li className="px-3 py-4 text-center text-sm text-muted-foreground">Nothing matches</li>}
          </ul>
        </Under>
      )}
    </>
  );
}
