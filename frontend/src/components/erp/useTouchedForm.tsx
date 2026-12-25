import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

/** Custom choices call this only when a value is committed, never while searching a picker. */
export const FormTouchContext = createContext<() => void>(() => undefined);
export const useFormTouch = () => useContext(FormTouchContext);

export function useTouchedForm<T extends HTMLElement = HTMLFormElement>(onTouch?: () => void) {
  // Radix mounts a portal after its parent's first effect. A callback ref makes
  // that mount observable, so the popup gets listeners on its very first edit.
  const [root, setRoot] = useState<T | null>(null);
  const rootRef = useCallback((node: T | null) => setRoot(node), []);
  const [touched, setTouched] = useState(false);
  const onTouchRef = useRef(onTouch);
  onTouchRef.current = onTouch;
  const touch = useCallback(() => { setTouched(true); onTouchRef.current?.(); }, []);
  const reset = useCallback(() => setTouched(false), []);
  useEffect(() => {
    if (!root) return;
    const edit = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !root.contains(target) || (root instanceof HTMLFormElement && target.closest("form") !== root)) return;
      if (target.closest('[role="listbox"], [cmdk-input], [data-no-dirty]')) return;
      if (!target.matches("input, textarea, select, [contenteditable=true]")) return;
      // Deliberately conservative: typing then undoing still asks. No snapshot of
      // secrets/files is kept, and fields loaded from the server do not count.
      touch();
    };
    const choice = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !root.contains(target) || (root instanceof HTMLFormElement && target.closest("form") !== root) || target.closest("[data-no-dirty]")) return;
      if (target.closest('[role="switch"], [role="checkbox"], [role="radio"], [data-form-edit]')) touch();
    };
    root.addEventListener("input", edit);
    root.addEventListener("change", edit);
    root.addEventListener("reset", reset);
    root.addEventListener("click", choice);
    return () => {
      root.removeEventListener("input", edit);
      root.removeEventListener("change", edit);
      root.removeEventListener("reset", reset);
      root.removeEventListener("click", choice);
    };
  }, [root, touch, reset]);
  return { rootRef, touched, touch, reset };
}
