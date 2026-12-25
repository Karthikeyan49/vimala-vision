/**
 * Someone is using the screen: a mouse move, a click or tap, or a key press.
 *
 * Screens re-check the server only when they are being used, never on a timer
 * (the owner, 02.10.2026: an untouched system makes no calls; moving the mouse
 * counts as using it). Every caller keeps its own minimum gap between checks, so
 * a mouse moving all the time still sends only a few calls.
 * Returns the function that stops listening.
 */
export function onUserActivity(callback: () => void): () => void {
  const options: AddEventListenerOptions = { capture: true, passive: true };
  const events = ["mousemove", "pointerdown", "keydown"] as const;
  for (const e of events) window.addEventListener(e, callback, options);
  return () => {
    for (const e of events) window.removeEventListener(e, callback, options);
  };
}
