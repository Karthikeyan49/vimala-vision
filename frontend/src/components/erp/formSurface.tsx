import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { errorMessage } from "@/lib/api/errors";

/**
 * Where a form opens (docs/UI-COMPONENT-GUIDE.md §7):
 * - a screen's own "New …" / "Edit" form opens on a page of its own (/module/things/new, /module/things/:id/edit);
 * - a related record added from inside a form ("+ New supplier" in a supplier picker) opens in a pop-up with the
 *   same full form the record's own page uses;
 * - a small action on one record (a reason, a status step, one payment) stays a pop-up.
 *
 * A form component is written once with FormDialog. Rendered under <FormRoute>, that FormDialog draws itself as a
 * page (FormPage); anywhere else it is a pop-up. Pop-ups opened from inside the page are pop-ups again.
 */
export interface PageSurface {
  /** Where "← back" and Cancel go. */
  backTo: string;
  backLabel: string;
  /** The screen code chip (SL-01). */
  code?: string;
  /** Something has been typed: warn before the tab is closed or reloaded. */
  dirty?: boolean;
}

export const PageSurfaceContext = createContext<PageSurface | null>(null);

/** True inside any form (pop-up or page): pickers then offer "+ New …" for a missing record. */
export const InFormContext = createContext(false);

export const useInForm = () => useContext(InFormContext);

/** Renders its form (a component built on FormDialog) as a full page. */
export function FormRoute({ children, ...surface }: PageSurface & { children: ReactNode }) {
  return <PageSurfaceContext.Provider value={surface}>{children}</PageSurfaceContext.Provider>;
}

/**
 * Navigation for a form page: `saved(id)` remembers what was saved, `close()` goes back to the list — opening the
 * saved record there (?open=id) — or simply back after Cancel.
 */
export function useFormRouteNav(back: string) {
  const navigate = useNavigate();
  const savedId = useRef<number | string | null>(null);
  return {
    saved: (id: number | string | null | undefined) => { savedId.current = id ?? null; },
    close: () => {
      const id = savedId.current;
      navigate(id !== null ? `${back}${back.includes("?") ? "&" : "?"}open=${id}` : back, { replace: id !== null });
    },
    /** Straight to a record's own page after saving (when the module has one, e.g. /purchase/orders/12). */
    goTo: (path: string) => navigate(path, { replace: true }),
  };
}

/**
 * The form state of a New / Edit page: `/…/new` starts from `blank()`, `/…/:id/edit` from `load(id)`.
 * `dirty` once something differs from where it started.
 */
export function useRouteForm(opts: { blank: () => Record<string, any>; load?: (id: number) => Promise<Record<string, any>> }) {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const [form, setForm] = useState<Record<string, any> | null>(() => (editId ? null : opts.blank()));
  const [error, setError] = useState<string | null>(null);
  const start = useRef<string | null>(form ? JSON.stringify(form) : null);
  useEffect(() => {
    if (!editId || !opts.load) return;
    let live = true;
    opts.load(editId).then((f) => { if (!live) return; start.current = JSON.stringify(f); setForm(f); }).catch((e) => { if (live) setError(errorMessage(e)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId]);
  const dirty = start.current !== null && form !== null && JSON.stringify(form) !== start.current;
  return { editId, form, setForm, error, dirty };
}

/** While an Edit page loads its record (or why it could not). */
export function FormPageLoading({ error, what }: { error: string | null; what: string }) {
  return error
    ? <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</p>
    : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading {what}…</p>;
}
