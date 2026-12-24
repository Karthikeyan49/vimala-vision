import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { TransferForm } from "./Transfers";

export default function TransferEditPage() {
  return <RecordEditPage base="/inventory/transfers" code="IN-02" permission="stock.transfer"
    title={(r) => r.transfer_no} locked={(r) => ["requested", "approved"].includes(r.status) ? null : "Dispatched transfers cannot be edited. Use receipt and discrepancy correction actions; transport details remain editable."}
    load={async (id) => { const r = (await api.get<Record<string, any>>(`/transfers/${id}`)).data; return { ...r, required_date: r.required_date ?? "", remarks: r.remarks ?? "", lines: r.lines.map((l: Record<string, any>) => ({ ...l, label: `${l.item_name}${l.size ? ` · ${l.size}` : ""}`, requested_qty: String(l.requested_qty), available: l.source_available })) }; }}>
    {({ form, setForm, onDone }) => <TransferForm form={form} setForm={setForm} onDone={onDone} />}
  </RecordEditPage>;
}
