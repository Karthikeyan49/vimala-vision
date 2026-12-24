import { useEffect, useRef, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav, useRouteForm } from "@/components/erp/formSurface";
import { useAuth } from "@/contexts/AuthContext";
import { setTabTitle } from "@/lib/workspaceTabs";
import type { PermissionRequirement } from "@/lib/permissions";

/** Shared route shell only. Each record keeps its existing create/edit form and validation. */
export default function RecordEditPage({ base, code, permission, load, title, locked, children }: {
  base: string; code: string; permission: PermissionRequirement;
  load: (id: number) => Promise<Record<string, any>>;
  title: (form: Record<string, any>) => string;
  locked: (form: Record<string, any>) => string | null;
  children: (props: { form: Record<string, any>; setForm: (form: Record<string, any> | null) => void; onClose: () => void; onDone: () => void }) => ReactNode;
}) {
  const { can } = useAuth();
  const location = useLocation();
  const { editId, form, setForm, error, dirty } = useRouteForm({ blank: () => ({}), load });
  const back = editId ? `${base}/${editId}` : base;
  const nav = useFormRouteNav(back);
  const saved = useRef(false);
  useEffect(() => { if (form && editId) setTabTitle(location.pathname, `Edit ${title(form)}`); }, [form, editId, location.pathname, title]);
  const reason = !can(permission) ? "You do not have permission to edit this record." : !editId ? "Choose a valid record to edit." : form ? locked(form) : null;
  if (reason) return <div className="space-y-4"><Link className="text-sm text-primary underline" to={back}>← Back to record</Link><p role="status" className="rounded-lg border bg-muted/30 p-4 text-sm">{reason}</p></div>;
  if (error) return <div className="space-y-4"><Link className="text-sm text-primary underline" to={back}>← Back to record</Link><FormPageLoading error={error} what="the record" /></div>;
  if (!form || (form.id && Number(form.id) !== editId)) return <FormPageLoading error={null} what="the record" />;
  const close = () => nav.goTo(back);
  return <FormRoute backTo={back} backLabel={title(form)} code={code} dirty={dirty && !saved.current}>
    {children({ form, setForm: (next) => next ? setForm(next) : close(), onClose: close, onDone: () => { saved.current = true; } })}
  </FormRoute>;
}
