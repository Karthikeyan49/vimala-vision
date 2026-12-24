import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { NewKitDialog } from "./SampleKits";
import type { SampleKitDetail } from "./crmHelpers";

export default function SampleKitEditPage() {
  return <RecordEditPage base="/teams/sample-kits" code="TM-10" permission="samples.manage"
    title={(r) => r.kit_no} locked={(r) => r.status === "ready" && !r.moves.length ? null : "Only a ready kit that has never been issued is edited. Use return or custody correction actions."}
    load={async (id) => (await api.get<SampleKitDetail>(`/sample-kits/${id}`)).data}>
    {({ form, onClose, onDone }) => <NewKitDialog initial={form as SampleKitDetail} onClose={onClose} onCreated={onDone} />}
  </RecordEditPage>;
}
