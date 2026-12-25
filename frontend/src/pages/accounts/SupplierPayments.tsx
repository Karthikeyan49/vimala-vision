import { useState } from "react";
import { toast } from "sonner";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { RecordPicker } from "@/components/erp/Pickers";
import { DateRangeInput } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason } from "@/lib/confirm";
import { formatDate, inr } from "@/lib/format";
import { PaySupplierDialog, type PayableSupplier } from "@/pages/store/Suppliers";

interface Owed { id: number; name: string; vendor_code: string; phone: string; balance: number; last_paid: string | null }
interface Paid { id: number; vendor_id: number; name: string; entry_date: string; amount: number; payment_method: string; reference: string; notes: string | null; order_no: string | null; account: string | null; by_name: string | null; cancelled: boolean }
const fetchRows = listFetcher<Owed | Paid, { owe: number; suppliers: number; paid_month: number }>("/admin/supplier-payments");

/** Whom we owe, and what was paid. */
export default function SupplierPayments() {
  const { canEdit, modules } = useAuth(); const edit = canEdit("supplier_payments"); const seesSuppliers = !modules || modules.includes("vendors");
  const list = useServerList(fetchRows, { defaultSort: "", filterKeys: ["tab", "vendor_id", "from", "to"], tabKeys: ["tab"], defaultFilters: { tab: "to_pay" }, byService: false }); const owed = list.filters.tab === "to_pay"; const s = list.summary; const [pay, setPay] = useState<number | null>(null);
  const cancel = async (p: Paid) => { const reason = await askReason({ title: "Cancel this payment?", body: `${inr(p.amount)} to ${p.name}. We owe it again, and it goes back in the cash and bank book.`, submit: "Cancel payment", destructive: true }); if (!reason) return; try { const r = await api.post(`/admin/supplier-payments/${p.id}/cancel`, { reason }); toast.success(r.message); list.reload(); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <Screen code="AC-05" title="Supplier payments" description="What we owe each supplier for items bought, and what was paid."
      actions={<ListExport list={list} spec={{ key: "supplier-payments", title: "Supplier payments", columns: owed ? [["name", "Supplier", (x) => x.name], ["phone", "Mobile", (x) => (x as Owed).phone], ["owe", "We owe", (x) => (x as Owed).balance], ["last", "Last paid", (x) => formatDate((x as Owed).last_paid)]] : [["date", "Date", (x) => formatDate((x as Paid).entry_date)], ["name", "Supplier", (x) => x.name], ["order", "Order", (x) => (x as Paid).order_no], ["ref", "Reference", (x) => (x as Paid).reference], ["account", "Paid from", (x) => (x as Paid).account], ["amount", "Amount", (x) => ((x as Paid).cancelled ? 0 : (x as Paid).amount)], ["state", "Status", (x) => ((x as Paid).cancelled ? "Cancelled" : "")]] }} />}>
      <TabbedList>
        <ListTabs ariaLabel="Supplier payments" value={list.filters.tab} onValueChange={(v) => list.setFilter("tab", v)} tabs={[{ value: "to_pay", label: "To pay", count: s?.suppliers }, { value: "payments", label: "Payments" }]} />
        <ListShell list={list} searchPlaceholder={owed ? "Supplier or mobile…" : "Supplier, order or reference…"} itemLabel={owed ? "suppliers" : "payments"} empty={owed ? "We owe no supplier anything" : "No payments yet"} rowLabel={(x) => x.name} rowHref={(x) => (seesSuppliers ? `/vendors/${owed ? x.id : (x as Paid).vendor_id}` : null)}
          mainFilter={owed ? undefined : <RecordPicker kind="supplier" create={false} aria-label="Supplier" value={list.filters.vendor_id} clearLabel="All suppliers" onChange={(o) => list.setFilter("vendor_id", String(o?.value ?? ""))} />}
          moreFilters={owed ? undefined : <Field label="Dates"><DateRangeInput from={list.filters.from} to={list.filters.to} onChange={(a, b) => { list.setFilter("from", a); list.setFilter("to", b); }} /></Field>}
          columns={owed ? [
            { key: "name", label: "Supplier", sortKey: "name", render: (x) => <><span className="font-medium text-foreground">{x.name}</span><small className="block text-xs text-muted-foreground">{(x as Owed).vendor_code}</small></> }, { key: "phone", label: "Mobile", render: (x) => (x as Owed).phone || "—" }, { key: "last", label: "Last paid", sortKey: "last", render: (x) => ((x as Owed).last_paid ? formatDate((x as Owed).last_paid) : "Not yet") }, { key: "owe", label: "We owe", sortKey: "balance", align: "right", render: (x) => <span className="font-semibold">{inr((x as Owed).balance)}</span> },
            ...(edit ? [{ key: "do", label: "Next step", render: (x: Owed | Paid) => <Button size="sm" onClick={(e) => { e.stopPropagation(); setPay(x.id); }}>Pay</Button> }] : []),
          ] : [
            { key: "date", label: "Date", sortKey: "date", render: (x) => formatDate((x as Paid).entry_date) }, { key: "name", label: "Supplier", sortKey: "name", render: (x) => { const p = x as Paid; return <><span className="font-medium text-foreground">{p.name}</span><small className="block text-xs text-muted-foreground">{[p.order_no, p.reference, p.notes].filter((v, i, a) => v && !a.slice(0, i).some((b) => b && String(v).includes(b))).join(" · ")}</small></>; } }, { key: "account", label: "Paid from", render: (x) => (x as Paid).account ?? (x as Paid).payment_method }, { key: "by", label: "By", minor: true, render: (x) => (x as Paid).by_name ?? "—" }, { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (x) => inr((x as Paid).amount) },
            { key: "state", label: "", render: (x) => ((x as Paid).cancelled ? <StatusBadge value="cancelled" /> : edit ? <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); void cancel(x as Paid); }}>Cancel</Button> : null) },
          ]} />
      </TabbedList>
      {s && <p className="mt-3 text-right text-sm text-muted-foreground">We owe <span className="font-semibold text-foreground">{inr(s.owe)}</span> in all. Paid this month: <span className="font-semibold text-foreground">{inr(s.paid_month)}</span></p>}
      {pay && <PayFrom id={pay} onClose={() => setPay(null)} onSaved={() => { setPay(null); list.reload(); }} />}
    </Screen>
  );
}

function PayFrom({ id, onClose, onSaved }: { id: number; onClose: () => void; onSaved: () => void }) {
  const { data } = useFetch<PayableSupplier>(`/admin/supplier-payments/${id}`);
  return data ? <PaySupplierDialog supplier={data} onClose={onClose} onSaved={onSaved} /> : null;
}
