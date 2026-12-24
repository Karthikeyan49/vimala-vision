import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { AdvanceDialog } from "./Payroll";

export default function SalaryAdvanceEditPage() {
  return <RecordEditPage base="/teams/payroll/advances" code="TM-07" permission="payroll.manage"
    title={(r) => r.adv_no} locked={(r) => r.status === "pending_approval" ? null : "Only a pending salary advance is edited. Use cancellation before recovery or a corrective payroll entry."}
    load={async (id) => (await api.get<Record<string, any>>(`/salary-advances/${id}`)).data}>
    {({ form, onClose, onDone }) => <AdvanceDialog initial={form} onClose={onClose} onDone={onDone} />}
  </RecordEditPage>;
}
