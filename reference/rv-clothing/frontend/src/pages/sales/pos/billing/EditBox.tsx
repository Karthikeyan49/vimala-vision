import { useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from "react";

/** A scanner types into whichever box has the keyboard. Letters or a long number are a code, never a quantity or a discount. */
// eslint-disable-next-line react-refresh/only-export-components
export const isCode = (text: string): boolean => /[a-z]/i.test(text) || !text.includes(".") && text.replace(/\D/g, "").length >= 7;

/**
 * A small box over a figure of the bill. What is typed belongs to the box until Enter, an arrow or a click elsewhere hands it
 * over (`onCommit`; false puts the old figure back). A scanned code is taken out again and handed to `onCode`.
 */
export function EditBox({ value, onCommit, onCode, onKey, onFocus, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  value: string; onCommit: (text: string) => boolean; onCode?: (code: string) => void; onKey?: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const typed = useRef<string | null>(null);   // two keys can come before React draws again
  const put = (v: string | null) => { typed.current = v; setText(v); };
  const commit = (): boolean => {
    const v = typed.current?.trim();
    if (v === undefined) return true;
    put(null);
    return v === value.trim() || onCommit(v);
  };
  return (
    <input autoComplete="off" {...rest} value={text ?? value} onChange={(e) => put(e.target.value)} onFocus={(e) => { e.currentTarget.select(); onFocus?.(e); }} onBlur={() => { commit(); }}
      onKeyDown={(e) => {
        const box = e.currentTarget, v = typed.current;
        if (e.key === "Escape" && v !== null) { e.preventDefault(); e.stopPropagation(); put(null); return; }
        if (e.key === "Enter" && v && onCode && isCode(v)) { e.preventDefault(); put(null); onCode(v.trim()); return; }
        if (e.key === "Delete" && e.ctrlKey) put(null);   // the row goes, and what was typed over it
        else if (e.key === "Enter" && !commit()) { e.preventDefault(); window.setTimeout(() => { if (document.activeElement === box) box.select(); }, 0); return; }
        onKey?.(e);
      }} />
  );
}
