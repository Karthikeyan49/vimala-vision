import { useCallback, useLayoutEffect, useRef, useState } from "react";

const NARROW = 620;

/**
 * A table that overflows a phone or a narrow panel becomes cards. Set data-card-table and
 * data-cards on the wrapper and data-label on each cell. Pass always for editable lines
 * that must fit even on a wide screen.
 */
export function useTableCards(deps: unknown, always = false) {
  const box = useRef<HTMLDivElement>(null);
  const [cards, setCards] = useState(false);
  const failedWidth = useRef(0);

  const measure = useCallback(() => {
    const el = box.current;
    if (!el || !el.clientWidth) return;
    // A stack of cards fits by design. Measure the table again only after it gets more room.
    if (failedWidth.current) {
      if (el.clientWidth > failedWidth.current) {
        failedWidth.current = 0;
        setCards(false);
      }
      return;
    }
    if ((always || el.clientWidth < NARROW) && el.scrollWidth > el.clientWidth + 2) {
      failedWidth.current = el.clientWidth;
      setCards(true);
    }
  }, [always]);

  useLayoutEffect(() => {
    failedWidth.current = 0;
    setCards(false);
  }, [deps]);

  // Content can change width as values are entered, even when the wrapper stays the same size.
  useLayoutEffect(() => { if (!cards) measure(); });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);
  return { box, cards };
}
