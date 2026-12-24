import { createContext, lazy, Suspense, useContext } from "react";
import { useAuth } from "@/contexts/AuthContext";
import type { PermissionRequirement } from "@/lib/permissions";
import type { ItemType, LocationType } from "@/types/common";
import { useInForm } from "./formSurface";
import { useFormTouch } from "./useTouchedForm";

/**
 * "+ New …" inside a picker (docs/UI-COMPONENT-GUIDE.md §7): when the record you need is missing while filling a
 * form, add it in a pop-up without leaving the form. The pop-up is the SAME full form the record's own screen uses
 * (a new supplier asks everything Vendors → Add vendor asks), and the new record is chosen in the picker at once.
 * Pickers offer it automatically inside a form (never in a filter bar) to people allowed to create that record.
 */
export type QuickKind = "supplier" | "job_worker" | "customer" | "institution" | "contact" | "school" | "student" | "item" | "size" | "location" | "staff" | "pattern";

export const QUICK: Record<QuickKind, { label: string; perm: PermissionRequirement }> = {
  supplier: { label: "New supplier", perm: ["contacts.manage", "masters.manage"] },
  job_worker: { label: "New job worker", perm: ["contacts.manage", "masters.manage"] },
  customer: { label: "New customer", perm: ["contacts.manage", "masters.manage"] },
  institution: { label: "New hospital / B2B customer", perm: ["contacts.manage", "masters.manage"] },
  // A picker that takes any contact: the full contact form, the person ticks what the contact is.
  contact: { label: "New contact", perm: ["contacts.manage", "masters.manage"] },
  school: { label: "New school", perm: "masters.manage" },
  student: { label: "New student / customer", perm: "students.manage" },
  item: { label: "New item", perm: "masters.manage" },
  // One more size of the item already chosen.
  size: { label: "New size", perm: "masters.manage" },
  location: { label: "New location", perm: "masters.manage" },
  staff: { label: "New staff member", perm: "staff.manage" },
  pattern: { label: "New pattern", perm: ["production.manage", "cutting.manage"] },
};

/** Contacts of every role are one kind of record: a new supplier's form must not offer "+ New customer" either. */
const FAMILY: Partial<Record<QuickKind, string>> = { supplier: "party", job_worker: "party", customer: "party", institution: "party", contact: "party" };
const familyOf = (k: QuickKind) => FAMILY[k] ?? k;

/**
 * The kinds of record whose "+ New …" pop-ups are open around this point. Inside a new location's pop-up, its
 * "Parent / region" picker must not offer "+ New location" again — that would open a pop-up in a pop-up without end.
 */
const OpenQuickKinds = createContext<string[]>([]);

/** True when a picker should offer "+ New …" for `kind`: inside a form, allowed, not switched off, and not already inside a new record of that kind. */
export function useQuickCreate(kind: QuickKind | null, off = false): boolean {
  const inForm = useInForm();
  const { can } = useAuth();
  const open = useContext(OpenQuickKinds);
  return !!kind && !off && inForm && can(QUICK[kind].perm) && !open.includes(familyOf(kind));
}

/** What the saved record hands back: at least its id (and name). */
export type QuickRecord = { id: number; name?: string } & Record<string, unknown>;

export interface QuickCreateProps {
  kind: QuickKind;
  /** What was typed in the picker: the new record's name. */
  typed: string;
  /** item: the item types the picker allows (the first is preset). */
  itemTypes?: ItemType[];
  /** size: the item it belongs to. */
  item?: { id: number; sku: string; item_type: string; colour?: string | null };
  /** pattern: the garment the form already chose. */
  garmentId?: number | null;
  /** student, pattern: the school the form already chose. */
  schoolId?: number | null;
  /** location: the location types the picker allows (the first is preset). `unit`: a job-work unit. */
  locationTypes?: LocationType[];
  onClose: () => void;
  onCreated: (rec: QuickRecord) => void;
}

// The forms live in the screens' own files; loading them on demand keeps the pickers free of import cycles.
const Forms = lazy(() => import("./quickCreateForms"));

export function QuickCreateDialog(props: QuickCreateProps) {
  const open = useContext(OpenQuickKinds);
  const touchParent = useFormTouch();
  return (
    <OpenQuickKinds.Provider value={[...open, familyOf(props.kind)]}>
      <Suspense fallback={null}><Forms {...props} onCreated={(record) => { touchParent(); props.onCreated(record); }} /></Suspense>
    </OpenQuickKinds.Provider>
  );
}
