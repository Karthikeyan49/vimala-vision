import { useCallback, useEffect, useRef, useState } from "react";
import { useBlocker, useLocation } from "react-router-dom";
import { AUTH_EXPIRED_EVENT } from "@/lib/api/session";
import { settleDialog } from "@/lib/confirm";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/**
 * Stops a half-filled form being thrown away by accident.
 *
 * ## What this catches, and what it cannot
 *
 * Two exits have to be covered and they need different mechanisms:
 *
 * 1. **Closing or reloading the tab** — `beforeunload`. The browser shows its
 *    own wording; that string is not ours to choose and passing one is ignored
 *    by every current browser.
 * 2. **Navigating inside the app** — `useDiscardConfirm()`, called at the exits
 *    a form actually has (its Back control, Cancel, a tab close).
 *
 * The second is now AUTOMATIC. App.tsx mounts a data router, so this component
 * can call `useBlocker` and stop any navigation the router performs — the
 * sidebar, a workspace tab, a table row, a breadcrumb, the browser's own Back
 * button. Nothing has to remember to wire itself up.
 *
 * That was not always true. Under `<BrowserRouter>` `useBlocker` throws, so the
 * guard could only cover exits a form had explicitly routed through
 * `useDiscardConfirm()` — its own Back and Cancel. Clicking anything else while
 * a form was half filled threw the work away with no warning at all, which is
 * the reason the root was converted; see the note on `router` in App.tsx.
 *
 * `useDiscardConfirm()` is still worth calling, and is still used: it covers
 * exits that are NOT navigations — closing an edit dialog, for instance — which
 * a router-level blocker never sees.
 *
 * ## Usage
 *
 * ```tsx
 * const dirty = !loading && JSON.stringify(form) !== JSON.stringify(saved);
 * useUnsavedChanges(dirty, "invoice-form");
 *
 * const confirmDiscard = useDiscardConfirm();
 * <FormPage onBack={() => confirmDiscard(() => navigate("/invoices"))} …>
 * ```
 *
 * Mount `<UnsavedChangesGuard />` once, in `DashboardLayout`.
 */

/**
 * Ids of every form currently holding unsaved edits.
 *
 * A Set keyed by id rather than a boolean, because two forms can be mounted at
 * once — a record page with an inline-create dialog over it — and the one that
 * unmounts must not clear the other's flag.
 */
const dirtyForms = new Set<string>();

/** What a form forgets when the user picks "Discard changes" (e.g. its saved draft). */
const discardHandlers = new Map<string, () => void>();
export interface UnsavedMessage { title: string; body: string }
const messages = new Map<string, UnsavedMessage>();
const queryPersistentForms = new Set<string>();
const savingForms = new Set<string>();
const updates = new Set<() => void>();
const changed = () => updates.forEach((update) => update());

type Listener = (proceed: () => void) => void;
let listener: Listener | null = null;

/** True while any mounted form has edits that have not been saved. */
export function hasUnsavedChanges(): boolean {
  return dirtyForms.size > 0;
}

/**
 * Clear one form's flag NOW, without waiting for a render.
 *
 * `useUnsavedChanges` writes this Set from an effect, so a form that does
 * `setDirty(false); navigate(…)` has not actually cleared anything by the time
 * the router asks: React has not re-rendered yet, the effect has not run, the
 * id is still in the Set, and the blocker stops the navigation the save itself
 * caused — "Leave without saving?" on top of a save that worked.
 *
 * Call this immediately before navigating away from a successful save. The
 * `setDirty(false)` that follows is still worth doing for the render that
 * follows; this is what makes the clear true at the instant it has to be.
 */
export function markFormSaved(id: string): void {
  dirtyForms.delete(id);
  changed();
}

/**
 * Register a form's dirty state.
 *
 * Deregisters on unmount, so a form left by any route — guarded or not — never
 * leaves a stale flag behind that would block the next navigation.
 */
export function useUnsavedChanges(isDirty: boolean, id: string, onDiscard?: () => void, message?: UnsavedMessage, options?: { allowSearchChanges?: boolean }) {
  const onDiscardRef = useRef(onDiscard);
  onDiscardRef.current = onDiscard;
  const messageRef = useRef(message);
  messageRef.current = message;
  useEffect(() => {
    discardHandlers.set(id, () => onDiscardRef.current?.());
    return () => { discardHandlers.delete(id); };
  }, [id]);

  useEffect(() => {
    if (isDirty) dirtyForms.add(id);
    else dirtyForms.delete(id);
    if (messageRef.current) messages.set(id, messageRef.current);
    else messages.delete(id);
    if (options?.allowSearchChanges) queryPersistentForms.add(id);
    else queryPersistentForms.delete(id);
    changed();
  }, [isDirty, id, options?.allowSearchChanges]);

  useEffect(() => () => { dirtyForms.delete(id); messages.delete(id); queryPersistentForms.delete(id); changed(); }, [id]);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // preventDefault is the modern signal; returnValue is what older
      // WebKit still reads. Both are needed for the prompt to appear
      // everywhere, and neither lets us choose the wording.
      if (dirtyForms.has(id)) { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty, id]);
  const markClean = useCallback(() => markFormSaved(id), [id]);
  const markDirty = useCallback(() => { dirtyForms.add(id); changed(); }, [id]);
  const beginSave = useCallback(() => {
    savingForms.add(id);
    changed();
    // Call after the promise settles. A save's own navigate() can happen inside
    // the callback, before it returns: hold that navigation until its outcome is
    // known, then clear synchronously on success. Failures keep the draft dirty.
    return (saved: boolean) => {
      if (saved) dirtyForms.delete(id);
      savingForms.delete(id);
      changed();
    };
  }, [id]);
  return { markClean, markDirty, beginSave };
}

/**
 * Returns a function that runs `proceed` — after asking, if anything is dirty.
 *
 * When nothing is dirty it calls straight through, so wiring this into a Back
 * button costs nothing on a form the user has not touched. That matters: a
 * guard that asks every time is one people learn to click through.
 */
export function useDiscardConfirm(): (proceed: () => void) => void {
  return (proceed: () => void) => {
    if (savingForms.size) return;
    if (!hasUnsavedChanges() || !listener) {
      proceed();
      return;
    }
    listener(proceed);
  };
}

/** The dialog host. Mount once, above the routes. */
export function UnsavedChangesGuard() {
  const location = useLocation();
  const previous = useRef(location.pathname + location.search);
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  // Held in a ref, not state: this is the continuation to run on confirm, and
  // re-rendering when it is set would reopen the dialog on its own state change.
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => {
    const next = location.pathname + location.search;
    // A confirmation belongs to the screen that opened it. Browser Back must
    // not leave an orphaned commit popup able to submit an unmounted form.
    if (previous.current !== next) settleDialog(null);
    previous.current = next;
  }, [location.pathname, location.search]);
  useEffect(() => () => settleDialog(null), []);

  /*
   * Every in-app navigation, not just the ones a form remembered to wire up.
   *
   * This is what makes the guard cover clicking the sidebar, a tab, a table
   * row, a breadcrumb — anything that moves the router — rather than only a
   * form's own Back and Cancel. It needs the data router created in App.tsx;
   * under <BrowserRouter> useBlocker throws.
   *
   * Query changes may replace a form too (POS tabs, a different receipt PO or
   * ?open= record). Identical destinations and header scope changes pass through.
   */
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    nextLocation.pathname !== "/login" && hasUnsavedChanges() &&
    (currentLocation.pathname !== nextLocation.pathname || (currentLocation.search !== nextLocation.search && [...dirtyForms].some((id) => !queryPersistentForms.has(id)))));

  useEffect(() => {
    if (blocker.state !== "blocked" || savingForms.size) return;
    if (!hasUnsavedChanges()) { setOpen(false); blocker.proceed(); }
    else setOpen(true);
  }, [blocker, revision]);

  useEffect(() => {
    const update = () => setRevision((n) => n + 1);
    updates.add(update);
    return () => { updates.delete(update); };
  }, []);

  useEffect(() => {
    const forcedLogout = () => {
      dirtyForms.clear();
      savingForms.clear();
      settleDialog(null);
      pending.current = null;
      setOpen(false);
      if (blocker.state === "blocked") blocker.proceed();
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, forcedLogout);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, forcedLogout);
  }, [blocker]);

  useEffect(() => {
    listener = (proceed) => {
      pending.current = proceed;
      setOpen(true);
    };
    return () => { listener = null; };
  }, []);

  /** Closing the dialog any other way means "stay" — release the blocked nav. */
  const keepEditing = () => {
    pending.current = null;
    setOpen(false);
    if (blocker.state === "blocked") blocker.reset();
  };

  const discard = () => {
    const go = pending.current;
    pending.current = null;
    setOpen(false);
    // Clear the flags before leaving: the form is unmounting anyway, and a
    // second guarded navigation firing off a stale flag would ask twice.
    // "Discard" means discard: a form's saved draft must not come back next time.
    for (const formId of dirtyForms) discardHandlers.get(formId)?.();
    dirtyForms.clear();
    // A blocked navigation is resumed through the blocker; an explicitly
    // guarded exit (a Cancel button that does not navigate) runs its own
    // continuation. Never both — `go` is only set by useDiscardConfirm.
    if (blocker.state === "blocked") blocker.proceed();
    else go?.();
  };

  const message = [...dirtyForms].map((id) => messages.get(id)).find(Boolean);

  return (
    <AlertDialog
      open={open}
      onOpenChange={(v) => { if (!v) keepEditing(); else setOpen(true); }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{message?.title ?? "Discard what you entered?"}</AlertDialogTitle>
          <AlertDialogDescription>
            {message?.body ?? "You have changes in this form that are not saved."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {/* "Keep editing" rather than "Cancel": next to "Discard changes",
              a bare Cancel is ambiguous about which action it cancels. */}
          <AlertDialogCancel className="border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground" onClick={keepEditing}>Keep editing</AlertDialogCancel>
          <AlertDialogAction
            onClick={discard}
            className="border border-destructive bg-background text-destructive hover:bg-destructive/10"
          >
            Discard changes
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default UnsavedChangesGuard;
