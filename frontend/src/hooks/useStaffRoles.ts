import { useEffect, useState } from "react";
import { staffRoleApi, type StaffRoleOption } from "@/lib/api/staffRoles";
import { STAFF_ROLE_LABELS } from "@/lib/mptv";

/**
 * The role list, fetched once per mount.
 *
 * Exported because the picker is not the only thing that needs it: every filter
 * that offers a role has to offer the custom ones too, or a role somebody can
 * be given is a role nobody can search for. The built-in six are seeded from
 * `STAFF_ROLE_LABELS` so a filter is never empty on first paint, and the
 * server's answer replaces them.
 */
export function useStaffRoles(): {
  roles: StaffRoleOption[];
  setRoles: (roles: StaffRoleOption[]) => void;
  loading: boolean;
} {
  const [roles, setRoles] = useState<StaffRoleOption[]>(() =>
    Object.entries(STAFF_ROLE_LABELS).map(([value, label]) => ({
      value, label, custom: false, in_use: 0, configurable: false, modules: null,
    })),
  );
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    staffRoleApi.list()
      .then((r) => { if (alive && r.length) setRoles(r); })
      // Silent: the six built-ins are already on screen, so the dropdown still
      // works. Only the custom ones are missing, and a toast on every page load
      // would be noise about a list most tenants never add to.
      .catch(() => undefined)
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  return { roles, setRoles, loading };
}
