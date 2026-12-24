import { useParams } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { CalculateCostDialog, EditCostSheetDialog, type CostSheetDetail } from "./Costing";

/**
 * PR-07 — Calculate a garment's cost and save it as a draft (/production/costing/new), or change a draft
 * (/production/costing/:id/edit), on a page of its own; back to the list with the sheet open.
 */
export default function CostSheetFormPage() {
  const { id } = useParams();
  const editId = Number(id) > 0 ? Number(id) : null;
  const { can } = useAuth();
  const nav = useFormRouteNav("/production/costing");
  const rec = useRecord<CostSheetDetail>("/cost-sheets", editId);
  if (!editId) {
    return (
      <FormRoute backTo="/production/costing" backLabel="Garment Costing" code="PR-07">
        <CalculateCostDialog canSave={can("costing.manage")} onClose={nav.close} onSaved={(created) => nav.saved(created ?? null)} />
      </FormRoute>
    );
  }
  if (!rec.data) return <FormPageLoading error={rec.error} what="the cost sheet" />;
  return (
    <FormRoute backTo="/production/costing" backLabel="Garment Costing" code="PR-07">
      <EditCostSheetDialog sheet={rec.data} onClose={nav.close} onSaved={() => nav.saved(editId)} />
    </FormRoute>
  );
}
