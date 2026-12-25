import { useEffect, useRef } from "react";

/**
 * Page-wide keyboard shortcuts: `useHotkeys({ F9: payCash, "ctrl+enter": complete })`.
 *
 * Function keys and ctrl/alt combinations fire even while a text box has focus (a cashier types
 * in the scan box and presses F9); plain keys ("+", "Delete") fire only outside text boxes unless
 * the binding name starts with "!" ("!Escape"). A handler that returns `false` lets the browser
 * have the key. Disabled while `enabled` is false (a dialog is open).
 */
export type HotkeyMap = Record<string, (e: KeyboardEvent) => void | boolean>;

function keyName(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("ctrl");
  if (e.altKey) parts.push("alt");
  if (e.shiftKey && e.key.length > 1) parts.push("shift");
  parts.push(e.key.length === 1 ? e.key.toLowerCase() : e.key);
  return parts.join("+");
}

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
};

export function useHotkeys(map: HotkeyMap, enabled = true): void {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const name = keyName(e);
      const typing = isTyping(e.target);
      const always = ref.current[`!${name}`];
      const plain = ref.current[name];
      const global = /^F\d+$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey;
      const fn = always ?? (plain && (global || !typing) ? plain : undefined);
      if (!fn) return;
      if (fn(e) === false) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled]);
}
