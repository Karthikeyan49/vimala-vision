import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Ban, CalendarDays, CheckCircle2, Eraser, FileMinus, FilePlus, IndianRupee, MapPin, MessageSquare, Percent, Plus, Printer, ReceiptText, RotateCcw, Wallet } from "lucide-react";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Screen, TabbedList, FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { RecordDrawer, DrawerSection, Facts, MiniTable } from "@/components/erp/RecordDrawer";
import { PagedRecordCombobox, PartyPicker, type PartyHit } from "@/components/erp/Pickers";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, DateRangeInput, FieldGroup, MoneyInput, SegmentedControl } from "@/components/forms";
import { FormSummary } from "@/components/erp/FormSections";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { ListExport } from "@/components/raymond/ListExport";
import type { ExportSpec } from "@/lib/exportColumns";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { askReason } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, humanise, inr, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import type { CountsSummary } from "@/types/common";
import { toast } from "sonner";

interface NoteListRow {
  id: number;
  note_no: string;
  doc_type: "credit_note" | "debit_note";
  side: "customer" | "vendor";
  party_id: number | null;
  party_name: string | null;
  note_date: string;
  reason: string | null;
  ref_no: string | null;
  ref_invoice_id?: number | null;
  source_type?: string;
  taxable: number;
  tax_amount: number;
  total: number;
  applied: number;
  open: number;
  status: string;
}

/** A credit note is used, not paid: the same words as in the Status filter. */
const creditStatus: Record<string, string> = { unpaid: "Not used yet", part_paid: "Part used", paid: "Fully used" };
const noteStatusLabel = (docType: string | undefined, status: string) => (docType === "credit_note" ? creditStatus[status] : undefined);

interface NoteListSummary extends CountsSummary {
  open_credit?: number;
  open_debit?: number;
  write_off_limit?: number;
}

export interface NoteDetail {
  id: number;
  invoice_no: string;
  doc_type: "credit_note" | "debit_note";
  party_id: number | null;
  party_name: string | null;
  party_gstin: string | null;
  party_address: string | null;
  party_city: string | null;
  party_pin: string | null;
  party_mobile: string | null;
  party_state_code: string | null;
  source_type: string;
  invoice_date: string;
  due_date: string | null;
  taxable: number;
  tax_amount: number;
  total: number;
  paid: number;
  open: number;
  status: string;
  note_reason: string | null;
  reason_label: string | null;
  tax_rate: number | null;
  place_of_supply: string;
  place_of_supply_label: string;
  cgst: number;
  sgst: number;
  igst: number;
  intra: boolean;
  remarks: string | null;
  cancel_reason?: string | null;
  ref: { id: number; invoice_no: string; invoice_date: string } | null;
  lines: {
    hsn: string;
    desc: string;
    uqc: string;
    qty: number;
    rate: number;
    taxable: number;
    tax: number;
  }[];
  applied_to: {
    id: number;
    invoice_id: number;
    invoice_no: string;
    amount: number;
    status: string;
    created_at: string;
  }[];
  business: {
    name: string;
    address: string;
    phone: string;
    gstin: string;
    state: string;
    state_label: string;
    signatory: string;
  };
}

interface OpenInvoiceRow {
  id: number;
  doc_no: string;
  doc_date: string;
  due_date: string | null;
  total: number;
  paid: number;
  balance: number;
}

const EXPORT_SPEC: ExportSpec = {
  key: "notes",
  title: "Credit & Debit Notes",
  columns: [
    { key: "note_no", label: "Note No", value: (r) => (r as NoteListRow).note_no },
    { key: "doc_type", label: "Type", value: (r) => (r as NoteListRow).doc_type },
    { key: "note_date", label: "Date", value: (r) => (r as NoteListRow).note_date },
    { key: "party_name", label: "Party", value: (r) => (r as NoteListRow).party_name ?? "" },
    { key: "reason", label: "Reason", value: (r) => (r as NoteListRow).reason ?? "" },
    { key: "ref_no", label: "Original Invoice/Bill", value: (r) => (r as NoteListRow).ref_no ?? "" },
    { key: "taxable", label: "Taxable (₹)", value: (r) => (r as NoteListRow).taxable },
    { key: "tax_amount", label: "GST (₹)", value: (r) => (r as NoteListRow).tax_amount },
    { key: "total", label: "Total (₹)", value: (r) => (r as NoteListRow).total },
    { key: "applied", label: "Applied/Settled (₹)", value: (r) => (r as NoteListRow).applied },
    { key: "open", label: "Open (₹)", value: (r) => (r as NoteListRow).open },
    { key: "status", label: "Status", value: (r) => (r as NoteListRow).status },
  ],
};

export default function Notes() {
  const { can } = useAuth();
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get("tab") === "vendor" ? "vendor" : "customer";

  const list = useServerList<NoteListRow, NoteListSummary>(
    listFetcher<NoteListRow, NoteListSummary>("/notes"),
    {
      defaultSort: "date",
      defaultDir: "desc",
      filterKeys: ["tab", "kind", "status", "from", "to"],
      defaultFilters: { tab: initialTab },
      tabKeys: ["tab"],
    },
  );

  useOpenRedirect((id) => `/accounts/notes/${id}`);
  const [writeOffOpen, setWriteOffOpen] = useState(false);

  const counts = list.summary?.counts ?? {};
  const isVendorTab = list.filters.tab === "vendor";
  const navigate = useNavigate();

  const small = "block text-xs text-muted-foreground";
  const columns: Column<NoteListRow>[] = [
    { key: "no", label: "Note", sortKey: "no", render: (r) => <><strong>{r.note_no}</strong><small className={small}>{r.doc_type === "credit_note" ? "Credit note" : "Debit note"}</small></> },
    { key: "party", label: isVendorTab ? "Supplier" : "Customer", sortKey: "party", render: (r) => <span className="font-medium">{r.party_name ?? "—"}</span> },
    { key: "date", label: "Date", sortKey: "date", render: (r) => formatDate(r.note_date) },
    { key: "reason", label: "Reason", render: (r) => <>{humanise(r.reason)}{r.ref_no && <small className={small}>For {r.ref_no}</small>}</> },
    { key: "total", label: "Total", sortKey: "total", align: "right", render: (r) => <><span className="font-semibold">{inr(r.total)}</span><small className={small}>{inr(r.tax_amount)} GST</small></> },
    { key: "open", label: "Not used yet", align: "right", render: (r) => (r.open > 0 ? <span className="font-medium">{inr(r.open)}</span> : <span className="text-muted-foreground">—</span>) },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} label={noteStatusLabel(r.doc_type, r.status)} /> },
  ];

  return (
    <Screen
      code="AC-08"
      title="Credit & Debit Notes"
      subtitle="Corrections to invoices and bills" description="A credit note lowers what a customer owes; a debit note raises it. Supplier debit notes are worked on in Purchase Returns."
      actions={
        <>
          {can("accounts.manage") && (
            <>
              <Button variant="outline" onClick={() => setWriteOffOpen(true)}>
                <Eraser className="mr-1.5 h-4 w-4" /> Write off a balance
              </Button>
              <Button variant="outline" onClick={() => navigate("/accounts/notes/new?kind=debit")}>
                <Plus className="mr-1.5 h-4 w-4" /> New debit note
              </Button>
              <Button onClick={() => navigate("/accounts/notes/new?kind=credit")}>
                <Plus className="mr-1.5 h-4 w-4" /> New credit note
              </Button>
            </>
          )}
          <ListExport spec={EXPORT_SPEC} list={list} />
        </>
      }
    >
      <FigureRow
        items={[
          { label: "Credit notes not used", value: inr(list.summary?.open_credit ?? 0), tone: "warn" },
          { label: "Debit notes to collect", value: inr(list.summary?.open_debit ?? 0), tone: "good" },
          { label: "Customer notes", value: counts.customer ?? 0 },
          { label: "Supplier debit notes", value: counts.vendor ?? 0 },
        ]}
      />

      <TabbedList>
        <ListTabs
          ariaLabel="Customer or supplier"
          value={list.filters.tab || "customer"}
          onValueChange={(v) => list.setFilters({ tab: v, kind: "", status: "" })}
          tabs={[
            { value: "customer", label: "Customers", count: counts.customer },
            { value: "vendor", label: "Suppliers", count: counts.vendor },
          ]}
        />
        <ListShell
          list={list}
          columns={columns}
          searchPlaceholder="Note, customer, supplier or invoice…" rowLabel={(r) => r.note_no}
          // A supplier's debit note is worked on in Purchase Returns (set against a bill, refund, cancel, print).
          rowHref={(r) => (r.side === "customer" ? `/accounts/notes/${r.id}` : `/purchase/returns/debit-notes/${r.id}`)}
          empty={isVendorTab ? "No supplier debit notes" : "No customer credit or debit notes"}
          itemLabel="notes"
          mainFilter={<>
            {!isVendorTab && (
              <NativeSelect aria-label="Type" value={list.filters.kind ?? ""} onChange={(v) => list.setFilter("kind", v)} placeholder="All notes"
                options={[{ value: "credit", label: "Credit notes" }, { value: "debit", label: "Debit notes" }]} />
            )}
            <DateRangeInput from={list.filters.from ?? ""} to={list.filters.to ?? ""} onChange={(from, to) => list.setFilters({ from, to })} />
          </>}
          moreFilters={
            <NativeSelect aria-label="Status" value={list.filters.status ?? ""} onChange={(v) => list.setFilter("status", v)} placeholder="All statuses"
              options={isVendorTab
                ? [{ value: "open", label: "Open" }, { value: "adjusted", label: "Used" }, { value: "cancelled", label: "Cancelled" }]
                : [{ value: "unpaid", label: "Not used yet" }, { value: "part_paid", label: "Part used" }, { value: "paid", label: "Fully used" }, { value: "cancelled", label: "Cancelled" }]} />
          }
        />
      </TabbedList>

      {/* Write off Invoice Dialog */}
      {writeOffOpen && (
        <WriteOffInvoiceDialog
          writeOffLimit={list.summary?.write_off_limit ?? 0}
          onClose={() => setWriteOffOpen(false)}
          onWrittenOff={() => {
            setWriteOffOpen(false);
            list.reload();
          }}
        />
      )}
    </Screen>
  );
}

export function CustomerNoteDrawer({
  id,
  onClose,
  onChanged,
}: {
  id: number | null;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const { can } = useAuth();
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [applyOpen, setApplyOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);

  const loadDetail = useCallback(async (noteId: number) => {
    setLoadingDetail(true);
    setDetailError(null);
    try {
      const res = await api.get<NoteDetail>(`/notes/${noteId}`);
      setDetail(res.data);
    } catch (e) {
      setDetailError(errorMessage(e));
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (id) {
      void loadDetail(id);
    } else {
      setDetail(null);
    }
  }, [id, loadDetail]);

  const shareWhatsApp = (n: NoteDetail) => {
    const phone = (n.party_mobile ?? "").replace(/\D/g, "");
    const label = n.doc_type === "credit_note" ? "Credit Note" : "Debit Note";
    const text = `Namaste ${n.party_name || "Customer"}, ${label} ${n.invoice_no} dated ${formatDate(n.invoice_date)} for ${inr(n.total)} (${n.reason_label || "Adjustment"}) has been issued.`;
    const waUrl = phone
      ? `https://wa.me/${phone.length === 10 ? "91" + phone : phone}?text=${encodeURIComponent(text)}`
      : `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(waUrl, "_blank", "noopener,noreferrer");
  };

  const reverseSettlement = async (settlementId: number) => {
    const reason = await askReason({ title: "Take the credit note off this invoice?", label: "Why take it off?", submit: "Take off", destructive: true });
    if (!reason) return;
    try {
      await api.post(`/settlements/${settlementId}/reverse`, { reason });
      toast.success("Credit note taken off the invoice");
      if (id) void loadDetail(id);
      onChanged?.();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const isCredit = detail?.doc_type === "credit_note";
  const cancelled = detail?.status === "cancelled";
  const step: NextStep | null = !detail ? null
    : cancelled ? { title: "This note is cancelled", detail: detail.cancel_reason || "It counts nowhere.", action: null, done: true }
      : isCredit && detail.open > 0 ? { title: `${inr(detail.open)} is not set against any invoice`, detail: "It stays on the customer's account until it is used.", action: "apply" }
        : isCredit ? { title: "This credit note is fully used", detail: "Nothing more to do.", action: null, done: true }
          : detail.open > 0 ? { title: `${inr(detail.open)} to collect from the customer`, detail: "It is closed when the customer pays.", action: null }
            : { title: "This debit note is paid", detail: "Nothing more to do.", action: null, done: true };

  return (
    <RecordDrawer
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      wide
      loading={loadingDetail}
      error={detailError}
      title={detail?.invoice_no ?? "Note"}
      subtitle={detail ? detail.party_name ?? "Customer" : undefined}
      eyebrow={detail ? (isCredit ? "Credit note" : "Debit note") : undefined}
      icon={isCredit ? FileMinus : FilePlus}
      badge={detail && <StatusBadge value={detail.status} label={noteStatusLabel(detail.doc_type, detail.status)} />}
      facts={detail ? [
        { icon: CalendarDays, label: "Date", value: formatDate(detail.invoice_date) },
        { icon: ReceiptText, label: "Reason", value: detail.reason_label || humanise(detail.note_reason) },
        { icon: MapPin, label: "Place of supply", value: detail.place_of_supply_label },
      ] : undefined}
      figures={detail ? [
        { label: "Note total", value: inr(detail.total), sub: `${inr(detail.taxable)} before GST`, icon: IndianRupee },
        { label: "GST", value: inr(detail.tax_amount), sub: detail.intra ? `CGST ${inr(detail.cgst)} + SGST ${inr(detail.sgst)}` : `IGST ${inr(detail.igst)}`, icon: Percent },
        { label: isCredit ? "Set against invoices" : "Paid", value: inr(detail.paid), sub: isCredit ? "used so far" : "by the customer", icon: ReceiptText },
        { label: isCredit ? "Not used yet" : "To collect", value: inr(detail.open), sub: detail.open > 0 ? (isCredit ? "on the customer's account" : "still open") : "nothing left", icon: Wallet, tone: detail.open > 0 ? "warn" : "default" },
      ] : undefined}
      next={detail && step ? <NextStepBanner step={step} action={step.action && can("accounts.manage") ? (
        <Button onClick={() => setApplyOpen(true)}><CheckCircle2 className="h-4 w-4" /> Set against invoices</Button>
      ) : undefined} /> : undefined}
      side={detail ? <>
        <Panel title="Details">
          <Facts cols={2} items={[
            ["Customer", detail.party_id ? <Link key="p" to={`/accounts/statements/${detail.party_id}`} className="font-medium text-primary hover:underline">{detail.party_name}</Link> : detail.party_name],
            ["Customer GSTIN", detail.party_gstin || "Not registered"],
            ["First invoice", detail.ref ? (
              <Link key="ref" to={`/accounts/invoices/${detail.ref.id}`} className="font-medium text-primary hover:underline">
                {detail.ref.invoice_no} ({formatDate(detail.ref.invoice_date)})
              </Link>
            ) : "None, on account"],
            ["Made from", humanise(detail.source_type)],
          ]} />
        </Panel>
        {detail.remarks && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{detail.remarks}</p></Panel>}
      </> : undefined}
      actions={
        detail && (
          <>
            <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/notes/${detail.id}`, detail.invoice_no)}>
              <Printer className="mr-1.5 h-3.5 w-3.5" /> Print
            </Button>
            <Button size="sm" variant="outline" onClick={() => shareWhatsApp(detail)}>
              <MessageSquare className="mr-1.5 h-3.5 w-3.5" /> WhatsApp
            </Button>
            {can("accounts.manage") &&
              detail.source_type === "manual" &&
              detail.status !== "cancelled" &&
              (detail.doc_type === "credit_note" || detail.paid === 0) && (
                <Button size="sm" variant="destructive" onClick={() => setCancelOpen(true)}>
                  <Ban className="mr-1.5 h-3.5 w-3.5" /> Cancel note
                </Button>
              )}
          </>
        )
      }
    >
      {detail && (
        <>
          <DrawerSection title="Items">
            <MiniTable
              rows={detail.lines}
              columns={[
                { label: "Item", render: (l) => <>{l.desc}{l.hsn && <small className="block text-xs text-muted-foreground">HSN {l.hsn}</small>}</> },
                { label: "Qty", align: "right", render: (l) => (l.qty > 0 ? `${l.qty} ${l.uqc}` : "—") },
                { label: "Before GST", align: "right", render: (l) => inr(l.taxable) },
                { label: "GST", align: "right", render: (l) => <>{inr(l.tax)}<small className="block text-xs text-muted-foreground">{l.rate}%</small></> },
                { label: "Total", align: "right", render: (l) => inr(l.taxable + l.tax) },
              ]}
            />
          </DrawerSection>

          {detail.doc_type === "credit_note" && (
            <DrawerSection title={`Invoices it is set against (${detail.applied_to.length})`}>
              <MiniTable
                rows={detail.applied_to}
                empty="None yet. It stays on the customer's account."
                columns={[
                  {
                    label: "Invoice",
                    render: (s) => (
                      <Link to={`/accounts/invoices/${s.invoice_id}`} className="font-mono text-xs font-semibold text-primary hover:underline">
                        {s.invoice_no}
                      </Link>
                    ),
                  },
                  { label: "Date", render: (s) => formatDate(s.created_at) },
                  { label: "Amount", align: "right", render: (s) => inr(s.amount) },
                  { label: "Status", render: (s) => <StatusBadge value={s.status} /> },
                  {
                    label: "",
                    align: "right",
                    render: (s) =>
                      can("accounts.manage") && s.status === "active" ? (
                        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void reverseSettlement(s.id)}>
                          <RotateCcw className="mr-1 h-3 w-3" /> Take off
                        </Button>
                      ) : null,
                  },
                ]}
              />
            </DrawerSection>
          )}
        </>
      )}

      {applyOpen && detail && (
        <ApplyCreditNoteDialog
          note={detail}
          onClose={() => setApplyOpen(false)}
          onApplied={() => {
            setApplyOpen(false);
            void loadDetail(detail.id);
            onChanged?.();
          }}
        />
      )}

      {cancelOpen && detail && (
        <ReasonDialog
          title={`Cancel ${detail.invoice_no}`}
          description="If a credit note was set against invoices, it is taken off and those invoices are open again."
          label="Why cancel it?"
          submit="Cancel note"
          onClose={() => setCancelOpen(false)}
          onSubmit={async (reason) => {
            if (!reason.trim()) throw new Error("Write why it is cancelled");
            await api.post(`/notes/${detail.id}/cancel`, { reason: reason.trim() });
            void loadDetail(detail.id);
            onChanged?.();
            return { message: "Note cancelled" };
          }}
        />
      )}
    </RecordDrawer>
  );
}

/** A new credit or debit note as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newNote = (kind: "credit" | "debit" = "credit", over: Record<string, unknown> = {}): Record<string, any> => ({
  kind,
  party: null as PartyHit | null,
  invoiceId: "",
  noteDate: todayIso(),
  reason: kind === "credit" ? "discount" : "extra_charge",
  taxable: "",
  taxRate: "5",
  remarks: "",
  ...over,
});

/** Create a customer credit or debit note: on its own page from AC-08 (NoteFormPage); FormDialog draws it as a page there. */
export function NoteForm({
  form,
  setForm,
  onDone,
}: {
  form: Record<string, any>;
  setForm: (f: Record<string, any> | null) => void;
  onDone: (id: number) => void;
}) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const kind: "credit" | "debit" = form.kind === "debit" ? "debit" : "credit";
  const party: PartyHit | null = form.party ?? null;

  const taxAmt = Math.round(Number(form.taxable || 0) * Number(form.taxRate || 0)) / 100;
  const totalAmt = Number(form.taxable || 0) + taxAmt;

  const reasonOptions =
    kind === "credit"
      ? [
          { value: "discount", label: "Discount after sale" },
          { value: "rate_difference", label: "Rate difference" },
          { value: "other", label: "Other adjustment" },
        ]
      : [
          { value: "extra_charge", label: "Extra charge" },
          { value: "bounce_charges", label: "Cheque bounce charges" },
          { value: "rate_difference", label: "Rate difference" },
          { value: "other", label: "Other charge" },
        ];

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title={`New ${kind} note`} confirmSubmit={{ title: `Create ${kind} note?`, body: "This changes what the customer owes.", confirmLabel: `Create ${kind} note` }}
      subtitle={kind === "credit" ? "Lowers what the customer owes" : "Raises what the customer owes"}
      description={kind === "credit" ? "If you choose an open invoice, the note is set against it at once, up to what is due." : undefined}
      size="md"
      summary={<FormSummary rows={[
        { label: "Before GST", value: inr(Number(form.taxable || 0)) },
        { label: `GST ${form.taxRate || 0}%`, value: inr(taxAmt) },
        { label: "Note total", value: inr(totalAmt), strong: true },
      ]} />}
      submitLabel={`Create ${kind} note`}
      successMessage={`${kind === "credit" ? "Credit" : "Debit"} note created`}
      onSubmit={async ({ idempotencyKey }) => {
        if (!party && !form.invoiceId) {
          throw new Error("Choose the customer");
        }
        if (Number(form.taxable) <= 0) {
          throw new Error("Enter the amount before GST");
        }
        const res = await api.post<{ id: number }>(
          "/notes",
          {
            kind,
            party_id: party?.id,
            invoice_id: form.invoiceId ? Number(form.invoiceId) : undefined,
            note_date: form.noteDate,
            reason: form.reason,
            taxable: Number(form.taxable),
            tax_rate: form.taxRate !== "" ? Number(form.taxRate) : undefined,
            remarks: String(form.remarks || "").trim() || undefined,
          },
          { idempotencyKey },
        );
        onDone(res.data.id);
        return res;
      }}
    >
      <FieldGroup title="Customer and invoice" icon={ReceiptText}>
        <Field label="Customer" required>
          <PartyPicker
            role="customers"
            value={party?.id ?? null}
            selectedLabel={party?.name}
            onChange={(p) => setForm({ ...form, party: p, invoiceId: "" })}
          />
        </Field>
        <Field label="Invoice it corrects">
          <PagedRecordCombobox<{ id: number; invoice_no: string; invoice_date: string; total: number; paid: number }>
            path={party ? "/invoices" : null}
            params={party ? { party_id: party.id, tab: "sales" } : undefined}
            value={form.invoiceId}
            disabled={!party}
            onChange={(v) => set("invoiceId", v)}
            placeholder={party ? "None, on account" : "Choose a customer first"}
            emptyText={party ? "No sales invoices for this customer" : "Choose a customer first"}
            emptyOption={{ value: "", label: "None, on account" }}
            toOption={(i) => ({
              value: String(i.id),
              label: i.invoice_no,
              hint: formatDate(i.invoice_date),
              meta: `Total ${inr(i.total)} · Due ${inr(Math.max(0, i.total - i.paid))}`,
            })}
          />
        </Field>
      </FieldGroup>
      <FieldGroup title="Amount and reason" icon={IndianRupee}>
        <Field label="Date" required>
          <DateInput value={form.noteDate} onChange={(v) => set("noteDate", v)} presets={["today", "yesterday"]} />
        </Field>
        <Field label="Amount before GST" required>
          <MoneyInput min={0} value={form.taxable} onChange={(v) => set("taxable", v)} />
        </Field>
        <Field label="Reason" required className="sm:col-span-2">
          <ChoiceChips value={form.reason} onChange={(v) => set("reason", String(v))} options={reasonOptions} />
        </Field>
        <Field label="GST rate" className="sm:col-span-2">
          <SegmentedControl
            value={form.taxRate}
            onChange={(v) => set("taxRate", v)}
            options={[
              { value: "0", label: "No GST" },
              { value: "5", label: "5%" },
              { value: "12", label: "12%" },
              { value: "18", label: "18%" },
            ]}
          />
        </Field>
        <Field label="Note" className="sm:col-span-2">
          <Textarea rows={2} value={form.remarks} onChange={(e) => set("remarks", e.target.value)} placeholder="Printed on the note" />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

function ApplyCreditNoteDialog({
  note,
  onClose,
  onApplied,
}: {
  note: NoteDetail;
  onClose: () => void;
  onApplied: () => void;
}) {
  const [docs, setDocs] = useState<OpenInvoiceRow[]>([]);
  const [picked, setPicked] = useState<Record<number, string>>({});

  useEffect(() => {
    if (!note.party_id) return;
    api
      .get<OpenInvoiceRow[]>("/outstanding", { tab: "receivables", party_id: note.party_id, per_page: 100 })
      .then((r) => setDocs(r.data ?? []))
      .catch(() => setDocs([]));
  }, [note.party_id]);

  const totalPicked = Object.values(picked).reduce((s, n) => s + (Number(n) || 0), 0);

  const toggleDoc = (d: OpenInvoiceRow, checked: boolean) => {
    const next = { ...picked };
    if (checked) {
      const remaining = Math.max(0, note.open - totalPicked);
      next[d.id] = String(Math.min(d.balance, remaining > 0 ? remaining : d.balance));
    } else {
      delete next[d.id];
    }
    setPicked(next);
  };

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Set ${note.invoice_no} against invoices`} confirmSubmit={{ title: `Set ${note.invoice_no} against invoices?`, body: "The ticked invoices are paid from this credit note.", confirmLabel: `Use ${inr(totalPicked)}` }}
      description={
        <>
          Not used yet: <strong>{inr(note.open)}</strong> · Ticked: <strong>{inr(totalPicked)}</strong>
        </>
      }
      size="md"
      submitLabel={`Use ${inr(totalPicked)}`}
      disabled={totalPicked <= 0 || totalPicked > note.open + 0.005}
      successMessage="Credit note set against the invoices"
      onSubmit={async ({ idempotencyKey }) => {
        const allocations = Object.entries(picked)
          .filter(([, amt]) => Number(amt) > 0)
          .map(([id, amount]) => ({ invoice_id: Number(id), amount: Number(amount) }));
        if (allocations.length === 0) {
          throw new Error("Tick at least one invoice");
        }
        const res = await api.post(`/notes/${note.id}/apply`, { allocations }, { idempotencyKey });
        onApplied();
        return res;
      }}
    >
      <MiniTable
        rows={docs}
        empty={`No open invoices for ${note.party_name}.`}
        columns={[
          { label: "", render: (d) => <Checkbox aria-label={`Use on ${d.doc_no}`} checked={picked[d.id] !== undefined} onCheckedChange={(v) => toggleDoc(d, Boolean(v))} /> },
          { label: "Invoice", render: (d) => <><strong>{d.doc_no}</strong><small className="block text-xs text-muted-foreground">{formatDate(d.doc_date)}</small></> },
          { label: "Due", align: "right", render: (d) => inr(d.balance) },
          {
            label: "Use now", width: "w-36", align: "right",
            render: (d) => (
              <MoneyInput min={0} max={d.balance} className="h-8" disabled={picked[d.id] === undefined} value={picked[d.id] ?? ""} onChange={(v) => setPicked({ ...picked, [d.id]: v })} />
            ),
          },
        ]}
      />
    </FormDialog>
  );
}

function WriteOffInvoiceDialog({
  writeOffLimit = 0,
  onClose,
  onWrittenOff,
}: {
  writeOffLimit?: number;
  onClose: () => void;
  onWrittenOff: () => void;
}) {
  const [party, setParty] = useState<PartyHit | null>(null);
  const [docs, setDocs] = useState<OpenInvoiceRow[]>([]);
  const [invoiceId, setInvoiceId] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("Small balance rounding write-off");

  useEffect(() => {
    if (!party) {
      setDocs([]);
      setInvoiceId("");
      return;
    }
    api
      .get<OpenInvoiceRow[]>("/outstanding", { tab: "receivables", party_id: party.id, per_page: 100 })
      .then((r) => setDocs(r.data ?? []))
      .catch(() => setDocs([]));
  }, [party]);

  const selectedInvoice = docs.find((d) => String(d.id) === invoiceId);
  const needsSecondApproval = Number(amount) > 0 && (writeOffLimit <= 0 || Number(amount) > writeOffLimit + 0.004);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Write off a balance" confirmSubmit={{ title: "Write off this balance?", body: needsSecondApproval ? "This is above the limit, so it goes to a second person for approval." : "The customer will no longer owe this amount.", confirmLabel: "Write off", destructive: true }}
      description={
        writeOffLimit > 0
          ? `Closes a small balance the customer will not pay. Above ${inr(writeOffLimit)} a second person must approve.`
          : "Closes a balance the customer will not pay. A second person must approve."
      }
      size="sm"
      submitLabel="Write off"
      disabled={!invoiceId || Number(amount) <= 0}
      successMessage={(r) => (r as { message?: string } | null)?.message || "Invoice balance written off"}
      onSubmit={async ({ idempotencyKey }) => {
        if (!invoiceId || Number(amount) <= 0 || !reason.trim()) {
          throw new Error("Choose the invoice and enter the amount and reason");
        }
        const res = await api.post(`/invoices/${invoiceId}/write-off`, { amount: Number(amount), reason: reason.trim() }, { idempotencyKey });
        onWrittenOff();
        return res;
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Customer" required className="sm:col-span-2">
          <PartyPicker
            role="customers"
            value={party?.id ?? null}
            selectedLabel={party?.name}
            onChange={(p) => {
              setParty(p);
              setInvoiceId("");
              setAmount("");
            }}
          />
        </Field>
        <Field label="Open invoice" required className="sm:col-span-2">
          <NativeSelect
            value={invoiceId}
            disabled={!party}
            onChange={(v) => {
              setInvoiceId(v);
              const d = docs.find((x) => String(x.id) === v);
              if (d) setAmount(String(d.balance));
            }}
            placeholder={party ? "Choose open invoice…" : "Choose a customer first"}
            options={docs.map((d) => ({
              value: String(d.id),
              label: `${d.doc_no} · Due ${inr(d.balance)} (Total ${inr(d.total)})`,
            }))}
          />
        </Field>
        <Field label="Amount to write off" required>
          <MoneyInput min={0.01} max={selectedInvoice?.balance} value={amount} onChange={setAmount} />
        </Field>
        <Field label="Reason" required className="sm:col-span-2">
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
      {needsSecondApproval && (
        <div className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          {writeOffLimit > 0
            ? `Above the limit of ${inr(writeOffLimit)}, so a second person must approve it.`
            : "A second person must approve it first."}
        </div>
      )}
    </FormDialog>
  );
}
