import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { DateRangeInput } from "@/components/forms";
import { Field } from "@/components/raymond/Field";
import { MiniTable } from "@/components/erp/RecordDrawer";
import { Panel } from "@/components/erp/Panel";
import { FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { StatusBadge } from "@/components/StatusBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { filesApi } from "@/lib/api/files";
import { formatDate, inr, todayIso } from "@/lib/format";
import { qty } from "@/lib/units";
import { openPrintPreview } from "@/lib/printPreview";
import type { FileRow } from "@/types/common";
import { vendorToForm, type Party } from "../Vendors";
import { Pager } from "../shared";
import type { VendorDocument } from "./dashboard";
import { useVendorList } from "./useVendorList";

function Failure({ error }: { error: string | null }) { return error ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">{error}</p> : null; }

interface Payment extends VendorDocument { method: string; reference: string | null; tds_amount: number; bills: { id: number; bill_no: string; amount: number }[] }
export function PaymentsTab({ id, fyStart }: { id: number; fyStart: string }) {
  const [range, setRange] = useState({ from: fyStart, to: todayIso() });
  const t = useVendorList<Payment, { total_paid: number }>(`/vendors/${id}/payments`, range);
  return <div className="space-y-4">
    <DateRangeInput {...range} onChange={(from, to) => setRange({ from, to })} />
    <Failure error={t.error} /><FigureRow items={[{ label: "Total paid in period", value: inr(t.summary?.total_paid ?? 0) }]} />
    <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No payments in this period"} columns={[
      { label: "Date", render: (r) => formatDate(r.doc_date) }, { label: "Voucher", render: (r) => <Link className="text-primary hover:underline" to={r.link}>{r.ref_no}</Link> },
      { label: "Mode", render: (r) => r.method }, { label: "Amount", align: "right", render: (r) => inr(r.value) }, { label: "TDS", align: "right", render: (r) => inr(r.tds_amount) },
      { label: "Bills settled", render: (r) => r.bills.length ? <div className="space-y-1">{r.bills.map((b) => <Link key={b.id} className="block text-primary hover:underline" to={`/accounts/invoices?tab=bills&open=${b.id}`}>{b.bill_no} · {inr(b.amount)}</Link>)}</div> : "On account" },
      { label: "Reference", render: (r) => r.reference ?? "—" },
    ]} /><Pager {...t} onPage={t.setPage} />
  </div>;
}

export function ReturnsTab({ id }: { id: number }) {
  const t = useVendorList<VendorDocument, { returned: number; debit_notes: number }>(`/vendors/${id}/returns`);
  return <div className="space-y-4"><Failure error={t.error} />
    <FigureRow items={[{ label: "Returned", value: inr(t.summary?.returned ?? 0) }, { label: "Debit notes", value: inr(t.summary?.debit_notes ?? 0) }]} />
    <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No returns or debit notes yet"} columns={[
      { label: "Date", render: (r) => formatDate(r.doc_date) }, { label: "Document", render: (r) => <Link className="text-primary hover:underline" to={r.link}>{r.ref_no}</Link> },
      { label: "Type", render: (r) => r.kind === "return" ? "Purchase return" : "Debit note" }, { label: "Reason", render: (r) => r.reason.replace(/_/g, " ") },
      { label: "Value", align: "right", render: (r) => inr(r.value) }, { label: "Status", render: (r) => <StatusBadge value={r.status} /> },
    ]} /><Pager {...t} onPage={t.setPage} /><p className="text-xs text-muted-foreground">Return and debit-note totals are shown separately: a return may also have its own debit note.</p>
  </div>;
}

interface Rfq extends VendorDocument { quote_status: string; valid_until: string | null; lead_days: number | null; payment_terms: string | null; freight: number; quotes: { id: number; item_name: string; size: string | null; qty: number; uom: string; rate: number; net_rate: number; tax_rate: number; awarded: boolean }[] }
export function RfqsTab({ id }: { id: number }) {
  const t = useVendorList<Rfq>(`/vendors/${id}/rfqs`);
  return <div className="space-y-4"><Failure error={t.error} /><MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No RFQ invitations yet"} columns={[
    { label: "RFQ", render: (r) => <Link className="text-primary hover:underline" to={r.link}>{r.ref_no}<span className="block text-xs text-muted-foreground">{r.reason}</span></Link> },
    { label: "Date", render: (r) => formatDate(r.doc_date) }, { label: "Status", render: (r) => <><StatusBadge value={r.status} /><span className="mt-1 block text-xs">{r.quote_status}</span></> },
    { label: "Quote", render: (r) => <div className="space-y-2">{r.quotes.length ? r.quotes.map((q) => <p key={q.id}>{q.item_name}{q.size ? ` · ${q.size}` : ""}<span className="block text-xs text-muted-foreground">{qty(q.qty, q.uom)} @ {inr(q.rate)} · net {inr(q.net_rate)} + {q.tax_rate}% GST{q.awarded ? " · Awarded" : " · Not awarded"}</span></p>) : "Awaiting quote"}</div> },
    { label: "Valid until", render: (r) => formatDate(r.valid_until) }, { label: "Terms", render: (r) => <>{r.payment_terms ?? "—"}<span className="block text-xs text-muted-foreground">{r.lead_days === null ? "" : `${r.lead_days} days lead · `}Freight {inr(r.freight)}</span></> },
    { label: "Quoted value", align: "right", render: (r) => inr(r.value) },
  ]} /><Pager {...t} onPage={t.setPage} /></div>;
}

interface JobCard { id: number; wo_no: string; start_date: string; garment: string; issued: number; received: number; rejected: number; pending: number; days_out: number; status: string }
export function JobWorkTab({ id }: { id: number }) {
  const t = useVendorList<JobCard>(`/vendors/${id}/job-work`);
  const extra = t.result as (typeof t.result & { bills?: VendorDocument[]; bills_pagination?: { total: number; total_pages: number } });
  return <div className="space-y-4"><Failure error={t.error} />
    <FigureRow items={["issued", "received", "rejected", "pending"].map((k) => ({ label: k.charAt(0).toUpperCase() + k.slice(1), value: qty(t.summary?.[k] ?? 0, "pc") }))} />
    <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No work cards issued to this supplier"} columns={[
      { label: "Work card", render: (r) => <Link className="text-primary hover:underline" to={`/production/work-orders/${r.id}`}>{r.wo_no}</Link> }, { label: "Date", render: (r) => formatDate(r.start_date) }, { label: "Garment", render: (r) => r.garment },
      { label: "Issued", align: "right", render: (r) => qty(r.issued, "pc") }, { label: "Received", align: "right", render: (r) => qty(r.received, "pc") }, { label: "Rejected", align: "right", render: (r) => qty(r.rejected, "pc") }, { label: "Pending", align: "right", render: (r) => qty(r.pending, "pc") },
      { label: "Status", render: (r) => <StatusBadge value={r.status} /> }, { label: "Days out", align: "right", render: (r) => r.days_out },
    ]} /><Pager {...t} onPage={t.setPage} />
    <h3 className="text-sm font-semibold">Job-work bills</h3><MiniTable rows={extra?.bills ?? []} empty={t.loading ? "Loading…" : "No job-work bills on this page"} columns={[
      { label: "Bill", render: (r) => <Link className="text-primary hover:underline" to={r.link}>{r.ref_no}</Link> }, { label: "Date", render: (r) => formatDate(r.doc_date) }, { label: "Total", align: "right", render: (r) => inr(r.value) }, { label: "Balance", align: "right", render: (r) => inr(r.balance) }, { label: "Status", render: (r) => <StatusBadge value={r.status} /> },
    ]} />{(extra?.bills_pagination?.total_pages ?? 1) > 1 && <Pager page={t.page} pages={extra?.bills_pagination?.total_pages ?? 1} total={extra?.bills_pagination?.total ?? 0} onPage={t.setPage} />}
  </div>;
}

interface LedgerRow { date: string; kind: string; doc_type: string; doc_id: number; doc_no: string; narration: string; debit: number; credit: number; balance: number; link: string }
interface Ledger { opening: number; closing: number; total_debit: number; total_credit: number; rows: LedgerRow[]; location_scoped: boolean }
export function StatementTab({ id, fyStart }: { id: number; fyStart: string }) {
  const { can } = useAuth();
  const [range, setRange] = useState({ from: fyStart, to: todayIso() });
  const s = useFetch<Ledger>(`/vendors/${id}/ledger`, range);
  const download = () => {
    if (!s.data) return;
    const cell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const rows = [["Date", "Document", "Kind", "Narration", "Debit", "Credit", "Balance"], ["", "Opening", "", "", "", "", s.data.opening], ...s.data.rows.map((r) => [r.date, r.doc_no, r.kind, r.narration, r.debit, r.credit, r.balance]), ["", "Closing", "", "", "", "", s.data.closing]];
    saveBlob(new Blob(["\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }), `supplier-${id}-statement-${range.from}-${range.to}.csv`);
  };
  return <div className="space-y-4"><div className="flex flex-wrap items-center justify-between gap-3"><DateRangeInput {...range} onChange={(from, to) => setRange({ from, to })} /><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={download} disabled={!s.data}>Export CSV</Button>{can("accounts.view") && s.data && !s.data.location_scoped && <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/statements/${id}?from=${range.from}&to=${range.to}`, "Supplier statement")}>Print statement</Button>}{can("accounts.view") && s.data && !s.data.location_scoped && <Button size="sm" variant="outline" asChild><Link to={`/accounts/statements?party_id=${id}&from=${range.from}&to=${range.to}`}>Statements</Link></Button>}</div></div>
    <Failure error={s.error} /><p className="text-xs text-muted-foreground">Negative balance: we owe the supplier. Positive balance: they owe us.{s.data?.location_scoped ? " This statement includes your locations; the party-wide opening balance is excluded." : ""}</p>
    <FigureRow items={[{ label: "Opening balance", value: inr(s.data?.opening ?? 0) }, { label: "Debits", value: inr(s.data?.total_debit ?? 0) }, { label: "Credits", value: inr(s.data?.total_credit ?? 0) }, { label: "Closing balance", value: inr(s.data?.closing ?? 0) }]} />
    <MiniTable rows={s.data?.rows ?? []} empty={s.loading ? "Loading…" : "No entries in this period"} columns={[
      { label: "Date", render: (r) => formatDate(r.date) }, { label: "Document", render: (r) => <Link className="text-primary hover:underline" to={r.link}>{r.doc_no}</Link> }, { label: "Type", render: (r) => r.kind }, { label: "Narration", render: (r) => r.narration || "—" },
      { label: "Debit", align: "right", render: (r) => inr(r.debit) }, { label: "Credit", align: "right", render: (r) => inr(r.credit) }, { label: "Running balance", align: "right", render: (r) => inr(r.balance) },
    ]} />
  </div>;
}

export function PurchasesPayments({ id }: { id: number }) {
  const p = useFetch<{ months: { month: string; purchase_value: number; payment_value: number }[] }>(`/vendors/${id}/performance`);
  return <><Failure error={p.error} /><MiniTable rows={p.data?.months ?? []} empty={p.loading ? "Loading…" : "No performance data"} columns={[
    { label: "Month", render: (r) => formatDate(`${r.month}-01`) }, { label: "Purchases", align: "right", render: (r) => inr(r.purchase_value, 0) }, { label: "Payments", align: "right", render: (r) => inr(r.payment_value, 0) },
  ]} /></>;
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function NotesFilesTab({ party, manage, onChanged }: { party: Party; manage: boolean; onChanged: () => void }) {
  const { can } = useAuth();
  const [edit, setEdit] = useState(false), [notes, setNotes] = useState(party.notes ?? "");
  const [files, setFiles] = useState<FileRow[]>([]), [fileError, setFileError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const activity = useVendorList<{ id: number; action: string; entity: string; created_at: string; user_name: string | null }>(`/vendors/${party.id}/activity`);
  const load = () => filesApi.list("party", party.id).then(setFiles).catch((e) => setFileError(errorMessage(e)));
  useEffect(() => { let live = true; filesApi.list("party", party.id).then((r) => { if (live) setFiles(r); }).catch((e) => { if (live) setFileError(errorMessage(e)); }); return () => { live = false; }; }, [party.id]);
  const upload = async (file: File) => { setBusy(true); setFileError(null); try { await filesApi.upload({ entityType: "party", entityId: party.id, kind: "document", file }); await load(); toast.success("Attached"); } catch (e) { setFileError(errorMessage(e)); } finally { setBusy(false); } };
  return <div className="space-y-6"><Panel title="Notes" action={manage && <Button size="sm" variant="outline" onClick={() => { setNotes(party.notes ?? ""); setEdit(true); }}>Edit notes</Button>}><p className="whitespace-pre-wrap break-words text-sm">{party.notes || "No notes yet"}</p></Panel>
    <Panel title="Files" action={can("files.upload") && <label className={`${buttonVariants({ variant: "outline", size: "sm" })} cursor-pointer`}>{busy ? "Uploading…" : "Upload document"}<input aria-label="Upload supplier document" type="file" className="hidden" accept=".pdf,image/*,.doc,.docx" disabled={busy} onChange={(e) => { const file = e.target.files?.[0]; if (file) void upload(file); e.target.value = ""; }} /></label>}>
      <p className="text-xs text-muted-foreground">GST certificate, cancelled cheque, agreement and other supplier documents.</p><Failure error={fileError} />
      <MiniTable rows={files} empty="No attached documents" columns={[{ label: "File", render: (r) => r.original_name }, { label: "Uploaded", render: (r) => formatDate(r.created_at) }, { label: "", render: (r) => <Button size="sm" variant="outline" onClick={async () => { try { saveBlob(await filesApi.blob(r.id), r.original_name); } catch (e) { toast.error(errorMessage(e)); } }}>Download</Button> }]} />
    </Panel>
    <Panel title="Audit trail"><Failure error={activity.error} /><MiniTable rows={activity.rows} empty={activity.loading ? "Loading…" : "No audit events"} columns={[{ label: "Date", render: (r) => formatDate(r.created_at) }, { label: "Action", render: (r) => r.action.replace(/_/g, " ") }, { label: "Record", render: (r) => r.entity.replace(/_/g, " ") }, { label: "By", render: (r) => r.user_name ?? "System" }]} /><Pager {...activity} onPage={activity.setPage} /></Panel>
    {edit && <FormDialog open title="Edit supplier notes" size="md" submitLabel="Save notes" onOpenChange={setEdit} onSubmit={async ({ confirmed }) => { const r = await api.put(`/parties/${party.id}`, { ...party, roles: vendorToForm(party).roles, notes, version: party.version, confirm_duplicate: confirmed }); onChanged(); return r; }}><Field label="Notes"><Textarea autoFocus rows={6} maxLength={5000} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field></FormDialog>}
  </div>;
}
