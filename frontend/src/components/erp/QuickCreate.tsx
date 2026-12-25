import { createContext, lazy, Suspense, useContext } from "react";
import { useAuth } from "@/contexts/AuthContext";
import type { Params } from "@/lib/api/admin";
import { useInForm } from "./formSurface";
import { useFormTouch } from "./useTouchedForm";
import type { LookupOption } from "./Pickers";

/**
 * "New …" inside a dropdown: the record is missing while a form is being filled, so it is added in a popup without
 * leaving the form. The popup has the same fields as the record's own page. It is offered only inside a form, and
 * only to a login that may add that record.
 */
export type QuickKind = "connection" | "customer" | "area" | "plan" | "supplier" | "item";

export const QUICK: Record<QuickKind, { label: string; module: string }> = {
  connection: { label: "New customer", module: "customers" },
  customer: { label: "New customer", module: "customers" },
  area: { label: "New area", module: "hubs" },
  plan: { label: "New plan", module: "plans" },
  supplier: { label: "New supplier", module: "vendors" },
  item: { label: "New item", module: "products" },
};

/** The popups open around this point: a new customer's form must not offer "New customer" again. */
const OpenKinds = createContext<string[]>([]);

export function useQuickCreate(kind: QuickKind | null, off = false): boolean {
  const inForm = useInForm();
  const { canEdit } = useAuth();
  const open = useContext(OpenKinds);
  return !!kind && !off && inForm && canEdit(QUICK[kind].module) && !open.includes(QUICK[kind].module);
}

export interface QuickCreateProps {
  kind: QuickKind;
  /** What was typed in the dropdown: the new record's name. */
  typed: string;
  params?: Params;
  onClose: () => void;
  onCreated: (option: LookupOption) => void;
}

// The forms are in the pages' own files; loading them on demand keeps the pickers free of import cycles.
const Forms = lazy(() => import("./quickCreateForms"));

export function QuickCreateDialog(props: QuickCreateProps) {
  const open = useContext(OpenKinds);
  const touchParent = useFormTouch();
  return (
    <OpenKinds.Provider value={[...open, QUICK[props.kind].module]}>
      <Suspense fallback={null}><Forms {...props} onCreated={(o) => { touchParent(); props.onCreated(o); }} /></Suspense>
    </OpenKinds.Provider>
  );
}
