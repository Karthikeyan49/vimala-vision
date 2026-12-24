import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useFetch } from "@/hooks/useRecord";
import { newRoleForm, RoleForm, type RolesData } from "./Roles";

const BACK_TO = "/settings/roles";

/** ST-05 — New role (/settings/roles/new) on a page of its own. */
export default function RoleFormPage() {
  const [params] = useSearchParams();
  const basedOn = params.get("based_on");
  const nav = useFormRouteNav(BACK_TO);
  const { data } = useFetch<RolesData>("/roles");
  const [form, setForm] = useState<Record<string, any>>(() => newRoleForm(basedOn));
  const start = useRef<string>(JSON.stringify(form));

  useEffect(() => {
    const next = newRoleForm(basedOn);
    if (form.label === "" && form.description === "" && form.based_on !== next.based_on) {
      start.current = JSON.stringify(next);
      setForm(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [basedOn]);

  return (
    <FormRoute
      backTo={BACK_TO}
      backLabel="Roles & Permissions"
      code="ST-05"
      dirty={JSON.stringify(form) !== start.current}
    >
      <RoleForm
        form={form}
        setForm={(f) => (f ? setForm(f) : nav.close())}
        roles={data?.roles ?? []}
        onDone={(roleKey) => nav.saved(roleKey)}
      />
    </FormRoute>
  );
}
