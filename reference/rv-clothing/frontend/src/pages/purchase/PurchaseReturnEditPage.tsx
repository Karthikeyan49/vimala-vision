import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { ReturnForm } from "./PurchaseReturns";

export default function PurchaseReturnEditPage() {
  return <RecordEditPage base="/purchase/returns" code="PU-05" permission={["purchase.receive", "purchase.manage"]}
    title={(r) => r.return_no} locked={(r) => r.status === "draft" ? null : "Only a draft return can be edited. Dispatched returns cannot be edited or cancelled; adjust or reverse settlements on the linked debit note."}
    load={async (id) => { const r = (await api.get<Record<string, any>>(`/purchase-returns/${id}`)).data; return { ...r, mode: r.grn_id ? "grn" : "vendor" }; }}>
    {({ form, onClose, onDone }) => <ReturnForm init={form} onClose={onClose} onDone={onDone} />}
  </RecordEditPage>;
}
