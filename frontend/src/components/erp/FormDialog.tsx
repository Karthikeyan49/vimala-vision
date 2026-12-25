import { useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage, isApiError } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import { FormPage } from "./FormPage";
import { InFormContext, PageSurfaceContext } from "./formSurface";
import { confirmAction, type ConfirmRequest } from "@/lib/confirm";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { FormTouchContext, useTouchedForm } from "./useTouchedForm";

/** Server answers that ask "are you sure?" rather than refuse (duplicate GSTIN, an early promise date). */
const WARNING_CODES = new Set(["duplicate_warning", "promise_warning", "fabric_mismatch_warning"]);

export interface SubmitContext {
  idempotencyKey: string;
  /** True on the second press after the server warned (duplicate, early date). */
  confirmed: boolean;
}
export type ConfirmSubmit = false | ConfirmRequest | ((ctx: SubmitContext) => ConfirmRequest | null);

/**
 * The "New … — form" / action dialog of every screen.
 *
 * Built on chennis-raymondshop's ActionDialog rules: ONE idempotency key per
 * opening (reused when the user retries after an error), closing is blocked
 * while the request runs, and the server's refusal shows inline. Added: a
 * server confirmation warning (409) shows the message
 * with a "Continue anyway" button that resubmits with `confirmed: true`, and
 * field errors are handed back to the form.
 *
 * Under <FormRoute> (components/erp/formSurface.tsx) the same form draws itself as a page (FormPage) instead:
 * a screen's own New / Edit form opens on a page of its own (docs/UI-COMPONENT-GUIDE.md §7).
 */
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  submitLabel = "Save",
  destructive = false,
  size = "md",
  onSubmit,
  successMessage,
  disabled,
  onFieldErrors,
  children,
  footerNote,
  confirmSubmit,
  summary,
  subtitle,
}: {
  /** What the form comes to (a <FormSummary>): the right column of its page, the last box of its pop-up. */
  summary?: ReactNode;
  /** One short line under the page's title. `description` is behind the "?" there, and under the title of a pop-up. */
  subtitle?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  submitLabel?: string;
  destructive?: boolean;
  /** "2xl": forms with a wide line table (a PO with category, item, qty, rate, discount, GST). */
  size?: "sm" | "md" | "lg" | "xl" | "2xl";
  onSubmit: (ctx: SubmitContext) => Promise<unknown>;
  successMessage?: string | ((result: unknown) => string);
  disabled?: boolean;
  onFieldErrors?: (errors: Record<string, string>) => void;
  children: ReactNode;
  footerNote?: ReactNode;
  confirmSubmit?: ConfirmSubmit;
}) {
  const page = useContext(PageSurfaceContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());
  const id = useId();
  const guardRef = useRef<(() => void) | undefined>(undefined);
  const touched = useTouchedForm(() => { if (open && !page) guardRef.current?.(); });
  const guard = useUnsavedChanges(open && !page && touched.touched, id);
  guardRef.current = guard.markDirty;
  const running = useRef(false);
  const closing = useRef(false);

  const requestClose = async () => {
    if (running.current || closing.current) return;
    closing.current = true;
    try {
      if (touched.touched && !(await confirmAction({ title: "Discard what you entered?", body: "You have changes in this form that are not saved.", cancelLabel: "Keep editing", confirmLabel: "Discard changes", destructive: true, safePrimary: true }))) return;
      guard.markClean();
      touched.reset();
      onOpenChange(false);
    } finally { closing.current = false; }
  };

  useEffect(() => {
    if (open) {
      key.current = newIdempotencyKey();
      setError(null);
      setWarning(null);
      touched.reset();
      onFieldErrors?.({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const run = async (confirmed: boolean) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    let finish: ((saved: boolean) => void) | undefined;
    let saved = false;
    try {
      const ctx = { idempotencyKey: confirmed ? newIdempotencyKey() : key.current, confirmed };
      if (!confirmed && confirmSubmit) {
        const request = typeof confirmSubmit === "function" ? confirmSubmit(ctx) : confirmSubmit;
        if (request && !(await confirmAction(request))) return;
      }
      finish = guard.beginSave();
      const result = await onSubmit(ctx);
      // Checks/previews keep their draft. A completed chooser or inline add can
      // return resetDirty to clear just this form before its own navigation.
      const step = result as { keepOpen?: boolean; resetDirty?: boolean } | null;
      if (step?.keepOpen) {
        key.current = newIdempotencyKey();
        if (step.resetDirty) { saved = true; guard.markClean(); touched.reset(); }
        return;
      }
      const msg = typeof successMessage === "function" ? successMessage(result) : successMessage
        ?? ((result as { message?: string } | null)?.message);
      if (msg) toast.success(msg);
      setWarning(null);
      saved = true;
      guard.markClean();
      touched.reset();
      onOpenChange(false);
    } catch (e) {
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

  if (page) {
    if (!open) return null;
    // FormPage shows errors and warnings; here only the success message and the close are added.
    return (
      <PageSurfaceContext.Provider value={null}>
        <FormPage title={title} code={page.code} description={description} backTo={page.backTo} backLabel={page.backLabel} submitLabel={submitLabel}
          destructive={destructive} disabled={disabled} dirty={page.dirty} footerNote={footerNote} onFieldErrors={onFieldErrors}
          confirmSubmit={confirmSubmit} summary={summary} subtitle={subtitle}
          onCancel={() => onOpenChange(false)}
          onSubmit={async (ctx) => {
            const result = await onSubmit(ctx);
            if ((result as { keepOpen?: boolean } | null)?.keepOpen) return result;
            const msg = typeof successMessage === "function" ? successMessage(result) : successMessage ?? ((result as { message?: string } | null)?.message);
            if (msg) toast.success(msg);
            onOpenChange(false);
            return null;
          }}>
          {children}
        </FormPage>
      </PageSurfaceContext.Provider>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) void requestClose(); }}>
      <DialogContent
        scrollBody
        className={cn(
          "flex flex-col sm:max-h-[90dvh]",
          size === "sm" && "max-w-md",
          size === "md" && "max-w-xl",
          size === "lg" && "max-w-2xl",
          size === "xl" && "max-w-5xl",
          size === "2xl" && "max-w-7xl",
        )}
      >
        <DialogHeader className="shrink-0 pr-6">
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription asChild><div>{description}</div></DialogDescription>}
        </DialogHeader>
        <InFormContext.Provider value>
        <FormTouchContext.Provider value={touched.touch}>
        <form
          data-record-form=""
          ref={touched.rootRef}
          className="-mx-1.5 flex min-h-0 flex-1 flex-col gap-4 overflow-clip"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!busy && !disabled) void run(false);
          }}
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-1.5 py-1.5 [scrollbar-gutter:stable]">
            {children}
            {summary}
          </div>
          {warning && (
            <div className="mx-1.5 shrink-0 flex gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm text-foreground">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-2">
                <p>{warning}</p>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(true)}>Continue anyway</Button>
              </div>
            </div>
          )}
          {error && <p className="mx-1.5 shrink-0 text-sm text-destructive" role="alert">{error}</p>}
          <DialogFooter className="mx-1.5 shrink-0 flex-wrap items-center gap-2 border-t pt-3 sm:justify-between">
            <div className="min-w-0 text-xs text-muted-foreground">{footerNote}</div>
            <div className="flex max-w-full flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => void requestClose()} disabled={busy}>Cancel</Button>
              <Button type="submit" onClick={(e) => { if (e.detail > 1) e.preventDefault(); }} variant={destructive ? "destructive" : "default"} disabled={busy || disabled}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} {submitLabel}
              </Button>
            </div>
          </DialogFooter>
        </form>
        </FormTouchContext.Provider>
        </InFormContext.Provider>
      </DialogContent>
    </Dialog>
  );
}

export default FormDialog;
