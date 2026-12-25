import { useId, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Loader2, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage, isApiError, isRefusal } from "@/lib/api/errors";
import type { SubmitContext } from "./FormDialog";
import { InFormContext } from "./formSurface";
import { FormSections } from "./FormSections";
import { PageHead } from "./PageHead";
import { useDiscardConfirm, useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { confirmAction } from "@/lib/confirm";
import type { ConfirmSubmit } from "./FormDialog";
import { pageIcon } from "./sectionIcon";
import { FormTouchContext, useTouchedForm } from "./useTouchedForm";
import "@/styles/record-form.css";

const WARNING_CODES = new Set(["please_confirm"]);

/**
 * A "New …" form on its own page instead of a dialog (a PO with many lines needs the room). Same rules as
 * FormDialog: one idempotency key per page (reused on a retry after an error), a server warning shows with
 * "Continue anyway", field errors go back to the form, and the buttons wait while the request runs. While
 * something has been typed, leaving the page by reloading or closing the tab asks first.
 *
 * The fields stand in section cards (FormSections). `summary` is the card on the right with what the form comes to;
 * without one the sections use the whole width. Cancel and Save are one bar at the bottom edge, always in reach,
 * with the server's answer beside them; the page keeps room under the last field, so the bar covers nothing.
 */
export function FormPage({
  title, code, description, backTo, backLabel, submitLabel = "Save", onSubmit, onCancel, onFieldErrors, footerNote, dirty, secondary, children,
  disabled = false, destructive = false, confirmSubmit, summary, subtitle, icon,
}: {
  /** The right column: usually a <FormSummary>. */
  summary?: ReactNode;
  /** One short line under the title. A longer explanation goes in `description`, behind the "?". */
  subtitle?: ReactNode;
  /** Left out: the icon the page has in the menu. */
  icon?: LucideIcon;
  title: string;
  code?: string;
  description?: ReactNode;
  backTo: string;
  backLabel: string;
  submitLabel?: string;
  onSubmit: (ctx: SubmitContext) => Promise<unknown>;
  onCancel: () => void;
  onFieldErrors?: (errors: Record<string, string>) => void;
  footerNote?: ReactNode;
  /** Something has been typed: warn before the tab is closed or reloaded. */
  dirty?: boolean;
  /** A second way to save, e.g. "Save draft" beside "Place order" (its own idempotency key; same errors and warnings). */
  secondary?: { label: string; onSubmit: (ctx: SubmitContext) => Promise<unknown> };
  children: ReactNode;
  /** The main button waits (the form is not complete yet). */
  disabled?: boolean;
  destructive?: boolean;
  confirmSubmit?: ConfirmSubmit;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  // One key per way of saving, so "Save draft" after a failed "Place order" is not taken for a retry of it.
  const keys = useRef({ primary: newIdempotencyKey(), secondary: newIdempotencyKey() });
  const last = useRef<"primary" | "secondary">("primary");
  const id = useId();
  const guardRef = useRef<(() => void) | undefined>(undefined);
  const touched = useTouchedForm(() => { if (dirty !== false) guardRef.current?.(); });
  const guard = useUnsavedChanges(dirty ?? touched.touched, id);
  guardRef.current = guard.markDirty;
  const confirmDiscard = useDiscardConfirm();
  const running = useRef(false);

  const run = async (confirmed: boolean, which: "primary" | "secondary" = last.current) => {
    if (running.current) return;
    running.current = true;
    last.current = which;
    setBusy(true);
    setError(null);
    setWarning(null);
    let finish: ((saved: boolean) => void) | undefined;
    let saved = false;
    try {
      const ctx = { idempotencyKey: confirmed ? newIdempotencyKey() : keys.current[which], confirmed };
      if (!confirmed && which === "primary" && confirmSubmit) {
        const request = typeof confirmSubmit === "function" ? confirmSubmit(ctx) : confirmSubmit;
        if (request && !(await confirmAction(request))) return;
      }
      finish = guard.beginSave();
      const submit = which === "secondary" && secondary ? secondary.onSubmit : onSubmit;
      const result = await submit(ctx);
      const step = result as { keepOpen?: boolean; resetDirty?: boolean } | null;
      if (step?.keepOpen && !step.resetDirty) return;
      saved = true;
      guard.markClean();
      touched.reset();
      if (step?.keepOpen) return;
      const msg = (result as { message?: string } | null)?.message;
      if (msg) toast.success(msg);
      setWarning(null);
    } catch (e) {
      if (isRefusal(e)) keys.current[which] = newIdempotencyKey();
      if (isApiError(e) && WARNING_CODES.has(e.code)) {
        setWarning(e.message);
      } else {
        setError(errorMessage(e));
        if (isApiError(e) && e.errors && Object.keys(e.errors).length) onFieldErrors?.(e.errors as Record<string, string>);
      }
    } finally {
      finish?.(saved);
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <InFormContext.Provider value>
    <FormTouchContext.Provider value={touched.touch}>
    <form
      data-record-form=""
      ref={touched.rootRef}
      className="record-form"
      onSubmit={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!busy && !disabled) void run(false, "primary");
      }}
    >
      <PageHead kind="form" title={title} code={code} help={description} subtitle={subtitle} icon={icon} backTo={backTo} backLabel={backLabel} />
      <div data-form-layout="" data-has-side={summary ? "" : undefined}>
        <div data-form-main=""><FormSections icon={icon ?? pageIcon(backTo)}>{children}</FormSections></div>
        {summary && <div data-form-side="">{summary}</div>}
      </div>
      <div data-form-bar="">
        {warning && (
          <div className="flex w-full gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm text-foreground">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-2">
              <p>{warning}</p>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(true)}>Continue anyway</Button>
            </div>
          </div>
        )}
        <div data-form-actions="">
          <Button type="button" variant="outline" onClick={() => confirmDiscard(onCancel)} disabled={busy}>Cancel</Button>
          {secondary && <Button type="button" variant="outline" disabled={busy} onClick={(e) => { if (e.detail <= 1) void run(false, "secondary"); }}>{secondary.label}</Button>}
          <Button type="submit" onClick={(e) => { if (e.detail > 1) e.preventDefault(); }} variant={destructive ? "destructive" : "default"} disabled={busy || disabled}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} {submitLabel}</Button>
        </div>
        <div className="min-w-0 flex-1 basis-56 text-xs text-muted-foreground empty:hidden">
          {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : footerNote}
        </div>
      </div>
    </form>
    </FormTouchContext.Provider>
    </InFormContext.Provider>
  );
}
