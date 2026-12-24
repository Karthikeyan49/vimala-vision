/**
 * The app's own "are you sure?" and "why?" pop-ups, called like the browser's confirm() / prompt()
 * but drawn as the app's dialog (components/erp/DialogHost.tsx, mounted once in App.tsx):
 *
 *   if (!(await confirmAction({ title: "Delete the role Cutter?", confirmLabel: "Delete", destructive: true }))) return;
 *   const reason = await askReason({ title: "Cancel this cheque", submit: "Cancel cheque" });
 *   if (reason === null) return;   // closed without an answer
 *
 * Never use window.confirm / window.prompt / window.alert (docs/UI-COMPONENT-GUIDE.md).
 */
export interface ConfirmRequest {
  title: string;
  /** What will happen, in a sentence or two. */
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red button: deletes, removes, cancels, posts something that cannot be undone. */
  destructive?: boolean;
  /** Discard prompts make the safe, initially focused action the primary button. */
  safePrimary?: boolean;
}
export interface ReasonRequest {
  title: string;
  body?: string;
  /** The button, e.g. "Reject expense". */
  submit?: string;
  label?: string;
  /** Allow an empty answer. */
  optional?: boolean;
  destructive?: boolean;
  initial?: string;
}
export type DialogRequest =
  | ({ kind: "confirm"; resolve: (ok: boolean) => void } & ConfirmRequest)
  | ({ kind: "reason"; resolve: (reason: string | null) => void } & ReasonRequest);

let current: DialogRequest | null = null;
const listeners = new Set<(r: DialogRequest | null) => void>();
const emit = () => listeners.forEach((l) => l(current));

export function subscribeDialogs(l: (r: DialogRequest | null) => void): () => void {
  listeners.add(l);
  l(current);
  return () => { listeners.delete(l); };
}

/** Settle the open request and close it (the host calls this). */
export function settleDialog(value: boolean | string | null): void {
  const r = current;
  current = null;
  emit();
  if (!r) return;
  if (r.kind === "confirm") r.resolve(value === true);
  else r.resolve(typeof value === "string" ? value : null);
}

function open(r: DialogRequest) {
  if (current) settleDialog(null);   // a second request replaces the first, which counts as cancelled
  current = r;
  emit();
}

/** Ask "are you sure?"; true when confirmed. */
export function confirmAction(req: ConfirmRequest): Promise<boolean> {
  return new Promise((resolve) => open({ kind: "confirm", resolve, ...req }));
}

/** Ask for a reason; the text, or null when closed. */
export function askReason(req: ReasonRequest): Promise<string | null> {
  return new Promise((resolve) => open({ kind: "reason", resolve, ...req }));
}
