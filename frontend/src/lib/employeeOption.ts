import type { ComboOption } from "@/components/RecordCombobox";
import type { Employee } from "@/types/mptv/employees";

/**
 * One employee, as an option for any RecordCombobox.
 *
 * The desk looks a technician up by their staff ID as often as by name — "issue
 * it to 42" — and a plain name-only dropdown cannot answer that. There is no
 * separate staff-code column on the employee record, so the staff ID IS the
 * numeric id; it rides in `hint` (shown beside the name and part of the search
 * text) and the phone, role and hub ride in `meta`, so a search matches any of
 * them.
 *
 * The hub is there because two people with the same name is the normal case on
 * this staff list — there are two Munusamys and two Sivakumars — and for a
 * field technician the hub is what tells them apart at a glance. It is
 * optional: an employee record without one simply shows the rest.
 *
 * Use this anywhere an employee goes into a dropdown, so "search by staff ID"
 * works the same everywhere rather than being re-derived per page.
 */
export function employeeOption(
  e: Pick<Employee, "id" | "name" | "phone" | "designation" | "role_label"> & {
    hub_name?: string | null;
  },
): ComboOption {
  return {
    value: String(e.id),
    label: e.name,
    // Staff / technician ID — beside the name, searchable.
    hint: `#${e.id}`,
    meta: [e.phone, e.designation ?? e.role_label, e.hub_name?.trim()]
      .filter(Boolean).join(" · ") || undefined,
  };
}
