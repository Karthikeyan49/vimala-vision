import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { NewCountForm, type StockCountFormState } from "./StockCounts";

export default function StockCountEditPage() {
  return <RecordEditPage base="/inventory/counts" code="IN-06" permission="stock.adjust"
    title={(r) => r.count_no} locked={(r) => r.status === "draft" ? null : "Only draft count setup is edited. During counting, void an entry or recount; posted counts require a new corrective count."}
    load={async (id) => { const r = (await api.get<Record<string, any>>(`/stock/counts/${id}`)).data; return { ...r, locationId: r.location_id, category: r.category ?? "garment", pickedVariants: [], flagMinQty: String(r.flag_min_qty), flagPct: String(r.flag_pct), startNow: false, notes: r.notes ?? "" }; }}>
    {({ form, setForm, onDone }) => <NewCountForm form={form as StockCountFormState} setForm={(f) => setForm(f)} onDone={onDone} />}
  </RecordEditPage>;
}
