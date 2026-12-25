import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { CalendarDays, HandCoins, UserCog, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { Panel } from "@/components/erp/Panel";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordPicker } from "@/components/erp/Pickers";
import { DateInput, DateRangeInput, FieldGroup, MoneyInput } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason } from "@/lib/confirm";
import { formatDate, inr, todayIso } from "@/lib/format";

interface Row { id: number; handover_no: string; employee_id: number; staff: string; amount: number; handed_on: string; receiver: string | null; account: string | null; status: "posted" | "cancelled"; note: string; bills: number }
interface BillLine { id: number; receipt_no: string; amount: number; collected_on: string; service: string | null; customer_name: string }
interface Detail extends Row { lines: BillLine[] }
interface Holding { employee_id: number; name: string; amount: number; bills: number; since: string }
const fetchHandovers = listFetcher<Row, { holding: Holding[] }>("/admin/cash-handover");
const badge = (s: Row["status"]) => <StatusBadge value={s === "posted" ? "received" : "cancelled"} />;

/** Cash each technician still holds, and the handovers so far. */
export default function Handovers() {
  const { canEdit } = useAuth(); const edit = canEdit("cash_handover");
  const list = useServerList(fetchHandovers, { defaultSort: "number", defaultDir: "desc", filterKeys: ["employee_id", "from", "to"], byService: false });
  const holding = list.summary?.holding ?? []; const total = holding.reduce((n, h) => n + h.amount, 0);
  return (
    <Screen code="RC-03" title="Cash handover" description="Cash a technician collected is in their name until the office counts and receives it."
      actions={<ListExport list={list} spec={{ key: "cash-handover", title: "Cash handover", columns: [["no", "Handover", (h) => h.handover_no], ["date", "Date", (h) => formatDate(h.handed_on)], ["staff", "Staff", (h) => h.staff], ["bills", "Bills", (h) => h.bills], ["amount", "Amount", (h) => h.amount], ["by", "Received by", (h) => h.receiver]] }} />}>
      <div className="space-y-5">
        <Panel title={`Cash with staff${total ? `: ${inr(total)}` : ""}`} icon={Wallet} flush>
          <MiniTable rows={holding.map((h) => ({ ...h, id: h.employee_id }))} empty={list.summary ? "No cash is with staff" : "Loading…"} columns={[{ label: "Staff", render: (h) => <span className="font-medium">{h.name}</span> }, { label: "Bills", align: "right", render: (h) => h.bills }, { label: "Oldest", render: (h) => formatDate(h.since) }, { label: "Cash", align: "right", render: (h) => <span className="font-semibold">{inr(h.amount)}</span> },
            ...(edit ? [{ label: "", align: "right" as const, render: (h: Holding) => <Button size="sm" asChild><Link to={`/cash-handover/new?staff=${h.employee_id}`}>Receive</Link></Button> }] : [])]} />
        </Panel>
        <ListShell list={list} rowHref={(h) => `/cash-handover/${h.id}`} searchPlaceholder="Handover or staff…" itemLabel="handovers" empty="No handovers yet" rowLabel={(h) => h.handover_no}
          mainFilter={<RecordPicker kind="staff" aria-label="Staff" value={list.filters.employee_id} clearLabel="All staff" onChange={(o) => list.setFilter("employee_id", o?.value ?? "")} />}
          moreFilters={<Field label="Dates"><DateRangeInput from={list.filters.from} to={list.filters.to} onChange={(a, b) => { list.setFilter("from", a); list.setFilter("to", b); }} /></Field>}
          columns={[{ key: "no", label: "Handover", sortKey: "number", render: (h) => <span className="whitespace-nowrap"><span className="font-medium text-foreground">{h.handover_no}</span><small className="block text-xs text-muted-foreground">{formatDate(h.handed_on)}</small></span> }, { key: "staff", label: "Staff", sortKey: "staff", render: (h) => h.staff }, { key: "bills", label: "Bills", align: "right", render: (h) => h.bills }, { key: "by", label: "Received by", render: (h) => h.receiver ?? "—" }, { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (h) => inr(h.amount) }, { key: "status", label: "Status", render: (h) => badge(h.status) }]} />
      </div>
    </Screen>
  );
}

/** Tick the bills whose cash is on the table, count it, and receive it. */
export function HandoverForm() {
  const navigate = useNavigate(); const [params] = useSearchParams();
  const [staff, setStaff] = useState<number | null>(Number(params.get("staff")) || null);
  const { data } = useFetch<{ staff: string; bills: BillLine[] }>(staff ? `/admin/cash-handover/waiting/${staff}` : null);
  const [ids, setIds] = useState<number[]>([]); const [form, setForm] = useState({ counted: "", handed_on: todayIso(), note: "" }); const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => setIds(data?.bills.map((b) => b.id) ?? []), [data]);
  const sum = useMemo(() => Math.round((data?.bills.filter((b) => ids.includes(b.id)).reduce((n, b) => n + b.amount, 0) ?? 0) * 100) / 100, [data, ids]);
  const diff = Math.round(((Number(form.counted) || 0) - sum) * 100) / 100; const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormPage title="Receive cash" icon={HandCoins} backTo="/cash-handover" backLabel="Cash handover" submitLabel="Receive cash" disabled={!ids.length || !form.counted || diff !== 0} onCancel={() => navigate("/cash-handover")} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post<Detail>("/admin/cash-handover", { ...form, employee_id: staff, bill_ids: ids }, { idempotencyKey }); setTimeout(() => navigate(`/cash-handover/${r.data.id}`, { replace: true }), 0); return r; }}
      summary={<FormSummary rows={[{ label: "Staff", value: data?.staff ?? "—" }, { label: "Bills", value: ids.length }, { label: "Bills come to", value: inr(sum) }, { label: "Counted", value: inr(form.counted || 0) }, { label: "Difference", value: <span className={form.counted && diff !== 0 ? "text-destructive" : ""}>{form.counted ? inr(diff) : "—"}</span>, strong: true }]} />}>
      <FieldGroup title="Staff"><Field label="Staff" required><RecordPicker kind="staff" value={staff} onChange={(o) => setStaff(o ? Number(o.value) : null)} /></Field><Field label="Date" required error={errors.handed_on}><DateInput value={form.handed_on} max={todayIso()} onChange={(handed_on) => set({ handed_on })} presets={["today", "yesterday"]} /></Field></FieldGroup>
      {data && <FieldGroup title="Bills" cols={1} hint="Take the tick off a bill whose cash is not here">
        {data.bills.length ? <ul className="divide-y rounded-lg border">{data.bills.map((b) => <li key={b.id}><label className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2 text-sm"><Checkbox checked={ids.includes(b.id)} onCheckedChange={(v) => setIds((a) => (v ? [...a, b.id] : a.filter((x) => x !== b.id)))} aria-label={b.receipt_no} /><span className="min-w-0 flex-1"><span className="font-medium">{b.customer_name}</span><span className="block text-xs text-muted-foreground">{b.receipt_no} · {formatDate(b.collected_on)}</span></span><span className="font-medium tabular-nums">{inr(b.amount)}</span></label></li>)}</ul> : <p className="text-sm text-muted-foreground">This person has no cash to hand over.</p>}
      </FieldGroup>}
      <FieldGroup title="Count"><Field label="Cash counted" required error={errors.counted ?? (form.counted && diff !== 0 ? `${inr(Math.abs(diff))} ${diff > 0 ? "more" : "less"} than the bills` : null)}><MoneyInput value={form.counted} onChange={(counted) => set({ counted })} /></Field><Field label="Note"><Input value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field></FieldGroup>
    </FormPage>
  );
}

export function HandoverPage() {
  const id = Number(useParams().id); const navigate = useNavigate(); const { canEdit, modules } = useAuth();
  const { data: h, loading, error, setData } = useRecord<Detail>("/admin/cash-handover", id);
  const cancel = async () => { const reason = await askReason({ title: `Cancel ${h?.handover_no}?`, body: "The cash is in the staff's name again.", submit: "Cancel handover", destructive: true }); if (!reason) return; try { const r = await api.post<Detail>(`/admin/cash-handover/${id}/cancel`, { reason }); setData(r.data); toast.success(r.message); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <RecordRoute backTo="/cash-handover" backLabel="Cash handover">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !h} error={error} icon={HandCoins} title={h?.handover_no ?? "Handover"} badge={h && badge(h.status)} subtitle={h && `From ${h.staff}`}
        facts={h ? [{ icon: UserCog, label: "Staff", value: h.staff }, { icon: CalendarDays, label: "Date", value: formatDate(h.handed_on) }, { icon: UserCog, label: "Received by", value: h.receiver }, { icon: Wallet, label: "Into", value: h.account }] : undefined}
        actions={h && canEdit("cash_handover") && h.status === "posted" && <Button variant="outline" onClick={() => void cancel()}>Cancel handover</Button>}
        figures={h ? [{ label: "Cash", value: inr(h.amount) }, { label: "Bills", value: h.lines.length }, { label: "Oldest bill", value: h.lines.length ? formatDate(h.lines[0].collected_on) : "—" }, { label: "Date", value: formatDate(h.handed_on) }] : undefined}>
        {h && <><DrawerSection title="Bills" aside={false}><MiniTable rows={h.lines} empty="The bills are with the staff again" onRowClick={!modules || modules.includes("collections") ? (b) => navigate(`/collections/${b.id}`) : undefined} columns={[{ label: "Bill", render: (b) => b.receipt_no }, { label: "Customer", render: (b) => b.customer_name }, { label: "Date", render: (b) => formatDate(b.collected_on) }, { label: "Amount", align: "right", render: (b) => inr(b.amount) }]} footer={[{ label: "Total", value: inr(h.amount), strong: true }]} /></DrawerSection><Facts title="Details" cols={2} items={[["Note", h.note]]} /></>}
      </RecordDrawer>
    </RecordRoute>
  );
}
