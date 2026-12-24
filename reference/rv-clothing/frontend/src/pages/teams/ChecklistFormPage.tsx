import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { blankTemplate, ChecklistForm, templateToForm, type TemplateDetail, type TemplateForm } from "./Checklists";

const BACK_TO = "/teams/checklists?tab=templates";

function ChecklistFormBody({ initial }: { initial: TemplateForm }) {
  const nav = useFormRouteNav(BACK_TO);
  const [form, setForm] = useState<TemplateForm>(() => initial);
  const start = useRef<string>(JSON.stringify(initial));
  const savedRef = useRef(false);

  return (
    <FormRoute
      backTo={BACK_TO}
      backLabel="Daily Checklists"
      code="TM-01"
      dirty={JSON.stringify(form) !== start.current}
    >
      <ChecklistForm
        form={form}
        setForm={(f) => {
          if (f) { setForm(f); return; }
          // Leave the form after saving too: staying here let a second click save it twice.
          if (savedRef.current) nav.goTo(BACK_TO);
          else nav.close();
        }}
        onSaved={() => { savedRef.current = true; }}
      />
    </FormRoute>
  );
}

/** TM-01 — New daily checklist (/teams/checklists/new) or editing one (/teams/checklists/:id/edit). */
export default function ChecklistFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const { data, loading, error } = useRecord<TemplateDetail>("/checklists/templates", editId);

  useEffect(() => {
    if (data?.name) setTabTitle(location.pathname, `Edit ${data.name}`);
  }, [location.pathname, data?.name]);

  if (editId && !data) {
    if (error) {
      return (
        <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <p>{error}</p>
          <Link to={BACK_TO} className="inline-block underline">Back to Daily Checklists</Link>
        </div>
      );
    }
    if (loading) {
      return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading checklist…</p>;
    }
    return (
      <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
        <p>Checklist #{editId} was not found. Open it again from the list.</p>
        <Link to={BACK_TO} className="inline-block underline">Back to Daily Checklists</Link>
      </div>
    );
  }

  return <ChecklistFormBody key={editId ? data!.id : "new"} initial={editId && data ? templateToForm(data) : blankTemplate()} />;
}
