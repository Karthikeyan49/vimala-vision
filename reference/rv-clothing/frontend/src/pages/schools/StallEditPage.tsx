import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { NewStallForm, type StallFormState } from "./Stalls";

export default function StallEditPage() {
  return <RecordEditPage base="/schools/stalls" code="SC-03" permission="stalls.manage"
    title={(r) => r.event_no} locked={(r) => r.status === "planned" ? null : "Only a planned stall is edited. Correct live stock and cash using their original documents."}
    load={async (id) => { const r = (await api.get<{ event: Record<string, any> }>(`/stalls/${id}`)).data.event; return { ...r, mode: r.location_created ? "new" : "existing", stall_name: r.location_name, address: r.location_address ?? "", close_date: r.close_date ?? "", notes: r.notes ?? "" }; }}>
    {({ form, setForm, onDone }) => <NewStallForm form={form as StallFormState} setForm={(f) => setForm(f)} onDone={onDone} />}
  </RecordEditPage>;
}
