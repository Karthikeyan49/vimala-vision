import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { NewPlanForm, type ProductionPlanFormState } from "./ProductionPlans";
import type { PlanDetail } from "./planTypes";

export default function ProductionPlanEditPage() {
  return <RecordEditPage base="/production/plans" code="PR-09" permission="production.plan"
    title={(r) => r.plan_no} locked={(r) => r.status === "draft" ? null : "Only a draft plan is edited. Use Revise on an approved plan, then send it for approval again."}
    load={async (id) => { const r = (await api.get<PlanDetail>(`/production-plans/${id}`)).data; return { ...r, school: r.school_id, agreement_id: r.agreement_id ? String(r.agreement_id) : "", formula: String(r.formula_id), buffer: String(r.buffer_pct), growth: String(r.growth_pct), extra: String(r.extra_qty), extraStudents: String(r.extra_students ?? 0), neededBy: r.needed_by ?? "", title: r.title ?? "", locs: r.stock_location_ids.map(String) }; }}>
    {({ form, setForm, onClose, onDone }) => <NewPlanForm form={form as ProductionPlanFormState} setForm={(f) => f ? setForm(f) : onClose()} onDone={onDone} />}
  </RecordEditPage>;
}
