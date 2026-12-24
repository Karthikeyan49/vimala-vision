import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { MeasureDialog, type Rec } from "./Measurements";

export default function MeasurementEditPage() {
  return <RecordEditPage base="/sales/measurements" code="SL-09" permission="measurements.manage"
    title={(r) => r.record_no} locked={(r) => r.status === "draft" ? null : "Only a draft measurement is edited. Use Measure again to correct an approved measurement and keep its history."}
    load={async (id) => (await api.get<Rec>(`/measurements/${id}`)).data}>
    {({ form, onClose, onDone }) => <MeasureDialog customerId={form.customer_id} initial={form as Rec} onClose={onClose} onDone={onDone} />}
  </RecordEditPage>;
}
