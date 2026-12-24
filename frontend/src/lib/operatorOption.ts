import type { ComboOption } from "@/components/RecordCombobox";
import type { Operator } from "@/types/mptv/operators";

/**
 * One operator, as an option for any RecordCombobox.
 *
 * The desk searches operators two ways — by name, and by the TCCL ID (the
 * client's own operator number, stored as `code` and filled on every sheet
 * row). The old call sites passed a `sublabel`, which ComboOption does not have,
 * so it was dropped: only the name was shown and only the name matched. Here the
 * TCCL ID rides in `hint` (shown beside the name and part of the search text)
 * and the system code plus area ride in `meta`, so all of them match.
 *
 * Use this anywhere an operator goes into a dropdown, so "search by TCCL ID"
 * works the same everywhere rather than being re-derived per page.
 */
export function operatorOption(
  o: Pick<Operator, "id" | "name" | "code" | "operator_code" | "area">,
): ComboOption {
  return {
    value: String(o.id),
    label: o.name,
    // TCCL ID — beside the name, searchable.
    hint: o.code?.trim() || undefined,
    // Area — second line, also searchable. (The internal OPR-xxxx code is not
    // shown; the desk identifies operators by TCCL ID and name only.)
    meta: o.area?.trim() || undefined,
  };
}
