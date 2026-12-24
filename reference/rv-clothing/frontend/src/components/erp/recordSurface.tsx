/* eslint-disable react-refresh/only-export-components -- a context and its tiny hook live together (same as formSurface.tsx) */
import { createContext, useContext, type ReactNode } from "react";

/**
 * Where a record's details open (docs/UI-COMPONENT-GUIDE.md §3, owner's standard 15 Nov 2026):
 * - by default a record opens on a full page of its own (/module/things/:id): a back link, the title with its
 *   status, the next steps as buttons, then the details — the "detail page";
 * - a right-side drawer is kept only for a small record (a few facts, no tabs, no tables of related records) and
 *   for a quick look at a record from inside another screen.
 *
 * A record's details are written once with RecordDrawer. Rendered under <RecordRoute>, that RecordDrawer draws itself
 * as a page (like FormDialog does under <FormRoute>); anywhere else it is a drawer. A drawer opened from inside the
 * page is a drawer again.
 */
export interface RecordSurface {
  /** Where "← back" goes: the record's list. */
  backTo: string;
  backLabel: string;
  /** The screen code chip (PU-06), shown beside the title. */
  code?: string;
}

export const RecordSurfaceContext = createContext<RecordSurface | null>(null);

export const useRecordSurface = () => useContext(RecordSurfaceContext);

/** Renders its record (a component built on RecordDrawer) as a full page. */
export function RecordRoute({ children, ...surface }: RecordSurface & { children: ReactNode }) {
  return <RecordSurfaceContext.Provider value={surface}>{children}</RecordSurfaceContext.Provider>;
}
