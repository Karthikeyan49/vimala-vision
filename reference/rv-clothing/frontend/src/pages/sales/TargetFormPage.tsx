import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { DIMS, TargetForm, targetToForm, thisMonth, type Dimension, type TargetData } from "./Targets";

/** SL-06 — Set a target (/sales/targets/new) or change one (/sales/targets/:id/edit) on a page; back to the same month and tab. */
export default function TargetFormPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const period = /^\d{4}-\d{2}$/.test(params.get("period") ?? "") ? params.get("period")! : thisMonth();
  const dim: Dimension = DIMS.some((d) => d.value === params.get("dim")) ? (params.get("dim") as Dimension) : "salesperson";
  const back = `/sales/targets?period=${period}&dim=${dim}`;
  const nav = useFormRouteNav(back);
  const editId = Number(id) > 0 ? Number(id) : null;
  const [form, setForm] = useState<Record<string, any> | null>(editId ? null : { dimension: dim, ref: "", target_amount: "", target_qty: "", notes: "" });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!editId) return;
    // Targets have no single-record endpoint: the month's list for that tab holds it.
    api.get<TargetData>("/targets", { period, dimension: dim })
      .then((r) => { const t = r.data.rows.find((x) => x.id === editId); if (t) setForm(targetToForm(t)); else setError("This target is not in that month any more. Open it again from the list."); })
      .catch((e) => setError(errorMessage(e)));
  }, [editId, period, dim]);
  if (!form) return <FormPageLoading error={error} what="the target" />;
  return (
    <FormRoute backTo={back} backLabel="Sales Targets" code="SL-06">
      <TargetForm period={period} form={form} onClose={nav.close} onDone={() => nav.saved(null)} />
    </FormRoute>
  );
}
