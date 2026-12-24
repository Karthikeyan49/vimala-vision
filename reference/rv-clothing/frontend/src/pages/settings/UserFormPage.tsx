import { useEffect, useRef, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { blankUserForm, UserForm, userToForm, type UserRow } from "./UsersAccess";

const BACK_TO = "/settings/users";

function UserFormBody({ initial }: { initial: Record<string, any> }) {
  const nav = useFormRouteNav(BACK_TO);
  const [form, setForm] = useState<Record<string, any>>(() => initial);
  const start = useRef<string>(JSON.stringify(initial));

  return (
    <FormRoute
      backTo={BACK_TO}
      backLabel="Users & Access"
      code="ST-01"
      dirty={JSON.stringify(form) !== start.current}
    >
      <UserForm
        form={form}
        setForm={(f) => (f ? setForm(f) : nav.close())}
        onDone={() => nav.saved(null)}
      />
    </FormRoute>
  );
}

/** ST-01 — Invite user (/settings/users/new) and edit user permissions (/settings/users/:id/edit) on a page of their own. */
export default function UserFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const stateUser = (location.state as { user?: UserRow } | null)?.user ?? null;
  const preloaded = stateUser && stateUser.user_id === editId ? stateUser : null;
  // The record itself (GET /users/{id}), unless the list handed it over already.
  const listRes = useRecord<UserRow>("/users", editId && !preloaded ? editId : null);
  const targetUser = preloaded ?? (editId ? listRes.data : null);

  useEffect(() => {
    if (targetUser?.name) setTabTitle(location.pathname, `Edit ${targetUser.name}`);
  }, [location.pathname, targetUser?.name]);

  if (editId && !targetUser) {
    if (listRes.error) {
      return <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{listRes.error}</p>;
    }
    if (listRes.loading || !listRes.error) {
      return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading user…</p>;
    }
    return <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">User #{editId} was not found.</p>;
  }

  return (
    <UserFormBody
      key={editId ?? "new"}
      initial={editId ? userToForm(targetUser!) : blankUserForm()}
    />
  );
}
