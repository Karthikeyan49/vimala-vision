import type { SortDir } from "@/types/common";

export interface SortableColumn {
  label: string;
  sortKey?: string;
  align?: "left" | "right" | "center";
}

export type SortKind = "date" | "number" | "text";

const DATE_WORDS = /date|created|received|updated|due|eta|expected|needed|required|sent|posted|dispatched|issued|opened|closed|started|finished|last|period|when|time|joined|month|valid|effective|horizon|exported|checked|delivered|added|submitted|approved/i;

/** A right-aligned column is a figure; a left one named like a date is a date; anything else sorts as text. */
export function sortKindOf(col: SortableColumn | undefined, sortKey: string): SortKind {
  if (col?.align === "right") return "number";
  if (DATE_WORDS.test(col?.label ?? "") || DATE_WORDS.test(sortKey)) return "date";
  return "text";
}

export function sortDirLabel(kind: SortKind, dir: SortDir): string {
  if (kind === "date") return dir === "desc" ? "Newest first" : "Oldest first";
  if (kind === "number") return dir === "desc" ? "Highest first" : "Lowest first";
  return dir === "desc" ? "Z → A" : "A → Z";
}
