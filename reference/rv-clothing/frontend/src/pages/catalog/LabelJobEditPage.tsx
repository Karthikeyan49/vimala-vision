import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { NewJobDialog } from "./LabelJobs";

export default function LabelJobEditPage() {
  return <RecordEditPage base="/inventory/labels/jobs" code="IN-05" permission={["labels.print", "purchase.receive", "stock.transfer", "production.manage"]}
    title={(r) => r.job_no} locked={(r) => r.status === "requested" && Number(r.printed) === 0 ? null : "Labels have already been printed. Cancel the job or reprint with a reason."}
    load={async (id) => (await api.get<Record<string, any>>(`/label-jobs/${id}`)).data}>
    {({ form, onClose, onDone }) => <NewJobDialog initial={form} onClose={onClose} onDone={onDone} />}
  </RecordEditPage>;
}
