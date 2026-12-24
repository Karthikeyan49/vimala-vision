import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { FormulaForm, formulaToForm, newFormula, type Formula, type Variable } from "./PlanningFormulas";

const BACK_TO = "/settings/planning-formulas";

function PlanningFormulaFormBody({ initial, variables }: { initial: Record<string, any>; variables: Variable[] }) {
  const nav = useFormRouteNav(BACK_TO);
  const [form, setForm] = useState<Record<string, any>>(() => initial);
  const start = useRef<string>(JSON.stringify(initial));

  return (
    <FormRoute
      backTo={BACK_TO}
      backLabel="Planning Formulas"
      code="ST-09"
      dirty={JSON.stringify(form) !== start.current}
    >
      <FormulaForm
        form={form}
        setForm={(f) => (f ? setForm(f) : nav.close())}
        variables={variables}
        onDone={(id) => nav.saved(id)}
      />
    </FormRoute>
  );
}

/** ST-09 — New planning formula (/settings/planning-formulas/new) and editing one (/settings/planning-formulas/:id/edit). */
export default function PlanningFormulaFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const { data: target, loading, error } = useRecord<Formula>("/planning-formulas", editId);
  const varsRes = useFetch<{ variables: Variable[] }>("/planning-formulas");

  useEffect(() => {
    if (target?.name) setTabTitle(location.pathname, `Edit ${target.name}`);
  }, [location.pathname, target?.name]);

  if (editId && !target) {
    if (error) {
      return (
        <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <p>{error}</p>
          <Link to={BACK_TO} className="inline-block underline">Back to Planning Formulas</Link>
        </div>
      );
    }
    if (loading) {
      return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading planning formula…</p>;
    }
    return (
      <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
        <p>Planning formula #{editId} was not found. Open it again from the list.</p>
        <Link to={BACK_TO} className="inline-block underline">Back to Planning Formulas</Link>
      </div>
    );
  }

  return (
    <PlanningFormulaFormBody
      key={editId ? target!.id : "new"}
      initial={editId && target ? formulaToForm(target) : newFormula()}
      variables={varsRes.data?.variables ?? []}
    />
  );
}
