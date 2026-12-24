import type { KeyboardEvent } from "react";

/**
 * Which way a left or right arrow should leave a box: -1, 1, or 0 to stay. Inside typed text the arrow
 * still moves the cursor; it leaves only from the end it points at, or when the whole text is selected.
 */
export function arrowOut(e: KeyboardEvent, el: HTMLInputElement): -1 | 0 | 1 {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return 0;
  const way = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
  if (!way || el.readOnly || !el.value) return way;
  const { selectionStart: a, selectionEnd: b } = el, end = el.value.length;
  if (a === 0 && b === end) return way;
  return a === b && a === (way === 1 ? end : 0) ? way : 0;
}

/** The arrows between the boxes of the lower panel: left and right in the order they are laid out, up and down to the box above or below. */
export function arrowBetween(e: KeyboardEvent<HTMLElement>) {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLInputElement>("input:not([type=checkbox]):not(:disabled)")];
  const way = arrowOut(e, el), up = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
  let to: HTMLInputElement | undefined;
  if (way) to = all[all.indexOf(el) + way];
  else if (up) {
    const from = el.getBoundingClientRect();
    const near = all.map((box) => ({ box, r: box.getBoundingClientRect() })).filter(({ box, r }) => box !== el && (up > 0 ? r.top >= from.bottom - 2 : r.bottom <= from.top + 2));
    near.sort((a, b) => Math.abs(a.r.top - from.top) - Math.abs(b.r.top - from.top) || Math.abs(a.r.left - from.left) - Math.abs(b.r.left - from.left));
    to = near.find(({ r }) => r.left < from.right && r.right > from.left)?.box ?? near[0]?.box;
  }
  if (to) { e.preventDefault(); to.focus(); to.select(); }
}
