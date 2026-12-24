import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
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
}

/**
 * Register a form's dirty state.
 *
 * Deregisters on unmount, so a form left by any route — guarded or not — never
 * leaves a stale flag behind that would block the next navigation.
 */
export function useUnsavedChanges(isDirty: boolean, id: string): void {
  useEffect(() => {
    if (isDirty) dirtyForms.add(id);
    else dirtyForms.delete(id);
  }, [isDirty, id]);

  useEffect(() => () => { dirtyForms.delete(id); }, [id]);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // preventDefault is the modern signal; returnValue is what older
      // WebKit still reads. Both are needed for the prompt to appear
      // everywhere, and neither lets us choose the wording.
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);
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
    if (!hasUnsavedChanges() || !listener) {
      proceed();
      return;
    }
    listener(proceed);
  };
}

/** The dialog host. Mount once, above the routes. */
export function UnsavedChangesGuard() {
  const [open, setOpen] = useState(false);
  // Held in a ref, not state: this is the continuation to run on confirm, and
  // re-rendering when it is set would reopen the dialog on its own state change.
  const pending = useRef<(() => void) | null>(null);

  /*
   * Every in-app navigation, not just the ones a form remembered to wire up.
   *
   * This is what makes the guard cover clicking the sidebar, a tab, a table
   * row, a breadcrumb — anything that moves the router — rather than only a
   * form's own Back and Cancel. It needs the data router created in App.tsx;
   * under <BrowserRouter> useBlocker throws.
   *
   * Same-page navigations are let through: a filter that rewrites the query
   * string, or a redirect back to the page you are already on, is not leaving.
   */
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    hasUnsavedChanges() && currentLocation.pathname !== nextLocation.pathname);

  useEffect(() => {
    if (blocker.state === "blocked") setOpen(true);
  }, [blocker.state]);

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
    dirtyForms.clear();
    // A blocked navigation is resumed through the blocker; an explicitly
    // guarded exit (a Cancel button that does not navigate) runs its own
    // continuation. Never both — `go` is only set by useDiscardConfirm.
    if (blocker.state === "blocked") blocker.proceed();
    else go?.();
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(v) => { if (!v) keepEditing(); else setOpen(true); }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
          <AlertDialogDescription>
            This form has changes that have not been saved. Leaving now discards them.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {/* "Keep editing" rather than "Cancel": next to "Discard changes",
              a bare Cancel is ambiguous about which action it cancels. */}
          <AlertDialogCancel onClick={keepEditing}>Keep editing</AlertDialogCancel>
          <AlertDialogAction
            onClick={discard}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            Discard changes
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default UnsavedChangesGuard;
