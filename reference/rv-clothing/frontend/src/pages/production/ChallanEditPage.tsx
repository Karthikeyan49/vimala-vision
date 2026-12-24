import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { EditTransportDialog, type ChallanDetail } from "./Challans";

export default function ChallanEditPage() {
  return <RecordEditPage base="/production/challans" code="PR-06" permission={["production.issue", "production.manage"]}
    title={(r) => r.challan_no} locked={(r) => r.status === "cancelled" ? "This challan is void." : null} load={async (id) => (await api.get<ChallanDetail>(`/challans/${id}`)).data}>
    {({ form, onClose, onDone }) => <EditTransportDialog page challan={form as ChallanDetail} onClose={onClose} onSaved={onDone} />}
  </RecordEditPage>;
}
