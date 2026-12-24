import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormSummary } from "@/components/erp/FormSections";
import { FormDialog } from "@/components/erp/FormDialog";
import { DrawerSection, Facts, MiniTable } from "@/components/erp/RecordDrawer";
import { VariantPicker } from "@/components/erp/Pickers";
import { PartyContacts, type PartyContact } from "@/components/party/PartyContacts";
import { GstinField, PartyKycFields, kycPayload, type PartyKyc } from "@/components/party/PartyKycFields";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListExport } from "@/components/raymond/ListExport";
import { EXPORTS } from "@/lib/exportColumns";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, FieldGroup, MoneyInput, NumberStepper, PhoneInput, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { api, listFetcher } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { days, formatDate, inr } from "@/lib/format";
import { qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";
import { Pager, usePagedFetch } from "./shared";
import { versionOf } from "@/lib/editVersion";

interface VendorRow {
  id: number; code: string; name: string; mobile: string | null; city: string | null; gstin: string | null; is_supplier: boolean; is_job_worker: boolean; is_active: boolean;
  msme: boolean; msme_type: string | null; payable: number | null; overdue: number | null; open_po_value: number; last_purchase: string | null; on_time_pct: number | null; rejection_pct: number | null;
  credit_days: number | null; credit_limit: number | null; credit_used: number | null; credit_available: number | null;
}
export interface Party extends PartyKyc {
  id: number; code: string; name: string; mobile: string | null; email: string | null; address: string | null; city: string | null; pin: string | null; contact_person: string | null;
  credit_days: number | null; credit_limit: number | null; payment_terms: string | null; lead_days: number | null; is_supplier: boolean; is_customer: boolean; is_school: boolean; is_institution: boolean; is_job_worker: boolean;
  is_active: boolean; version: number; tds_rate: number | null;
}
interface Stats {
  payable: number | null; overdue: number | null; bills_outstanding: number | null; debit_notes_open: number | null; open_pos: number; open_po_value: number; purchases_fy: number; fy_start: string;
  on_time_pct: number | null; avg_delay_days: number; actual_lead_days?: number | null; overdue_open_pos?: number; rejection_pct: number | null; returns_value: number; open_replacements_count?: number; open_replacements_value?: number; last_purchase: string | null; receipts_12m: number;
  msme_overdue: { days: number; count: number; amount: number; oldest_days: number } | null;
  credit?: { limit: number | null; used: number; available: number | null; open_bills?: number; unbilled_pos?: number; open_debit_notes?: number; unallocated_advances?: number; overdue?: number; credit_days?: number | null } | null;
}
export interface Detail { party: Party; contacts: PartyContact[]; stats: Stats; warnings: string[]; state_label: string }

const TABS = [["", "All", "all"], ["supplier", "Suppliers", "supplier"], ["job_worker", "Job workers", "job_worker"], ["msme", "MSME", "msme"], ["inactive", "Inactive", "inactive"]];
const pct = (v: number | null | undefined) => (v === null || v === undefined ? "-" : `${v}%`);

/** PU-06 Vendors - suppliers and job workers with what we owe, what is on order and how they deliver. */
export default function Vendors() {
  const { can } = useAuth();
  const manage = can(["contacts.manage", "masters.manage"]);
  const list = useServerList<VendorRow, CountsSummary>(listFetcher("/vendors"), { defaultSort: "name", filterKeys: ["tab"] });
  const navigate = useNavigate();
  const counts = list.summary?.counts ?? {};
  const money = can(["purchase.view", "accounts.view"]);
  useOpenRedirect((id) => `/purchase/vendors/${id}`);

  const columns: Column<VendorRow>[] = [
    { key: "name", label: "Supplier", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.name}</strong><small>{r.code}{r.city ? ` · ${r.city}` : ""}</small>{r.gstin && <small>{r.gstin}</small>}</p></div> },
    { key: "type", label: "Type", render: (r) => <div className="flex flex-wrap gap-1">{r.is_supplier && <Badge variant="outline" className="text-[11px]">Supplier</Badge>}{r.is_job_worker && <Badge variant="outline" className="text-[11px]">Job worker</Badge>}{r.msme && <Badge className="bg-warning/10 text-[11px] text-warning hover:bg-warning/10">MSME</Badge>}</div> },
    { key: "mobile", label: "Mobile", render: (r) => r.mobile ?? "—" },
    ...(money ? [
      { key: "payable", label: "We owe", sortKey: "payable", align: "right" as const, render: (r: VendorRow) => <span className={r.payable && r.payable > 0 ? "font-semibold" : "text-muted-foreground"}>{inr(r.payable ?? 0)}</span> },
      { key: "overdue", label: "Overdue", sortKey: "overdue", align: "right" as const, render: (r: VendorRow) => (r.overdue ? <span className="font-semibold text-destructive">{inr(r.overdue)}</span> : "-") },
      {
        key: "credit",
        label: "Credit",
        align: "right" as const,
        render: (r: VendorRow) =>
          r.credit_limit !== null ? (
            <span className={(r.credit_used ?? 0) > r.credit_limit ? "font-semibold text-destructive" : ""}>
              {inr(r.credit_used ?? 0, 0)} / {inr(r.credit_limit, 0)}
            </span>
          ) : r.credit_days !== null ? (
            <span className="text-muted-foreground">{r.credit_days}d</span>
          ) : (
            "-"
          ),
      },
    ] : []),
    { key: "open", label: "On order", sortKey: "open_po", align: "right", render: (r) => (r.open_po_value ? inr(r.open_po_value, 0) : "-") },
  ];

  return (
    <Screen code="PU-06" title="Suppliers" description="Find suppliers, job workers, open orders and balances."
      actions={<>
        <ListExport spec={EXPORTS.vendors} list={list} />
        {manage && <Button onClick={() => navigate("/purchase/vendors/new")}><Plus className="h-4 w-4" /> Add supplier</Button>}
      </>}>
      <div>
        <ListShell list={list} columns={columns} searchPlaceholder="Name, code, GSTIN, phone or city…" rowHref={(r) => `/purchase/vendors/${r.id}`} itemLabel="suppliers"
          rowLabel={(r) => r.name} rowActions={manage ? (r) => <DropdownMenuItem onSelect={() => navigate(`/purchase/vendors/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit supplier</DropdownMenuItem> : undefined}
          mainFilter={<NativeSelect aria-label="Supplier type" placeholder={`All active${counts.all == null ? "" : ` (${counts.all})`}`}
            value={list.filters.tab ?? ""} onChange={(v) => list.setFilter("tab", v)}
            options={TABS.slice(1).map(([value, label, key]) => ({ value, label: `${label}${counts[key] == null ? "" : ` (${counts[key]})`}` }))} />} />
      </div>
    </Screen>
  );
}

/** A new supplier as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const blankVendor = (): Record<string, any> => ({ name: "", roles: ["supplier"], mobile: "", email: "", address: "", city: "", pin: "", contact_person: "", credit_days: "", credit_limit: "", payment_terms: "", lead_days: "", is_active: true, gst_registration: "unregistered" });
/** A saved vendor (GET /vendors/{id} → party) as the form edits it. */
// eslint-disable-next-line react-refresh/only-export-components
export function vendorToForm(p: Party): Record<string, any> {
  const roles = [p.is_supplier && "supplier", p.is_customer && "customer", p.is_school && "school", p.is_institution && "institution", p.is_job_worker && "job_worker"].filter(Boolean);
  return { ...p, roles, credit_days: p.credit_days ?? "", credit_limit: p.credit_limit ?? "", lead_days: p.lead_days ?? "", tds_rate: p.tds_rate ?? "" };
}

/**
 * PU-06 vendor form — every detail of a supplier / job worker (contact, buying terms, GST and KYC, MSME, bank, TDS).
 * On its own page from the Vendors list (VendorFormPage), and the SAME form in the pop-up behind "+ New supplier" in
 * any supplier picker (components/erp/QuickCreate). onDone gets the saved id and the saved record.
 */
export function VendorForm({ form, setForm, onDone, title, kind = "vendor" }: { kind?: "supplier" | "job worker" | "vendor"; form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id?: number, saved?: { id: number } & Record<string, unknown>) => void; title?: string }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [warnings, setWarnings] = useState<string[]>([]);
  const set = (patch: Record<string, unknown>) => setForm({ ...form, ...patch });
  const roles: string[] = form.roles ?? [];
  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={title ?? (form.id ? `Edit ${form.name}` : "New supplier")} size="lg" submitLabel={form.id ? "Save supplier" : `Add ${kind === "job worker" ? kind : "supplier"}`}
      summary={<FormSummary rows={[
        { label: "Name", value: form.name || "—" },
        { label: "GSTIN", value: form.gstin || "—" },
        { label: "Credit days", value: form.credit_days === "" ? "—" : form.credit_days },
      ]} />} onFieldErrors={setErrors}
      footerNote={warnings.length ? <span className="text-warning">{warnings.join(" ")}</span> : undefined}
      onSubmit={async ({ confirmed }) => {
        const body = {
          name: form.name, roles, mobile: form.mobile, email: form.email || null, address: form.address || null, city: form.city || null, pin: form.pin || null, contact_person: form.contact_person || null,
          credit_days: form.credit_days === "" ? null : form.credit_days, credit_limit: form.credit_limit === "" ? null : form.credit_limit, payment_terms: form.payment_terms || null, lead_days: form.lead_days === "" ? null : form.lead_days, is_active: !!form.is_active,
          ...kycPayload(form), version: form.version, confirm_duplicate: confirmed,
        };
        const r = form.id ? await api.put<{ id: number } & Record<string, unknown>>(`/parties/${form.id}`, body) : await api.post<{ id: number } & Record<string, unknown>>("/parties", body);
        const w = (r as unknown as { warnings?: string[] }).warnings ?? [];
        if (w.length) toast.warning(w.join(" "));
        setWarnings([]);
        onDone(r.data.id, r.data);
        return r;
      }}>
      <FieldGroup title="Supplier">
        <Field label="Role" required className="sm:col-span-2" error={errors.roles}>
          <ChoiceChips multiple value={roles.filter((r) => ["supplier", "job_worker"].includes(r))} onChange={(v) => set({ roles: [...roles.filter((r) => !["supplier", "job_worker"].includes(r)), ...(v as string[])] })}
            options={[{ value: "supplier", label: "Supplier" }, { value: "job_worker", label: "Job worker" }]} />
        </Field>
        <Field label="Name" required error={errors.name} ><Input autoFocus value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Mobile" required error={errors.mobile}><PhoneInput value={form.mobile ?? ""} onChange={(v) => set({ mobile: v })} /></Field>
        <GstinField value={form as PartyKyc} onChange={(patch) => set(patch as Record<string, unknown>)} error={errors.gstin} />
        <Field label="City"><Input value={form.city ?? ""} onChange={(e) => set({ city: e.target.value })} /></Field>
        <Field label="Credit days" hint="Due date of a bill = bill date + this" error={errors.credit_days}><NumberStepper uom="days" value={form.credit_days} onChange={(v) => set({ credit_days: v })} /></Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary="Address, payment terms, tax, MSME and bank" forceOpen={Object.keys(errors).some((k) => !["roles", "name", "mobile", "gstin", "city", "credit_days"].includes(k))}>
        <Field label="Email" error={errors.email}><Input type="email" autoComplete="email" value={form.email ?? ""} onChange={(e) => set({ email: e.target.value })} /></Field>
        <Field label="Contact person"><Input value={form.contact_person ?? ""} onChange={(e) => set({ contact_person: e.target.value })} /></Field>
        <Field label="Address" className="sm:col-span-2"><Textarea rows={2} value={form.address ?? ""} onChange={(e) => set({ address: e.target.value })} placeholder="12, Mill Road, Erode" /></Field>
        <Field label="PIN"><Input className="max-w-[8rem]" inputMode="numeric" maxLength={6} value={form.pin ?? ""} onChange={(e) => set({ pin: e.target.value.replace(/\D/g, "").slice(0, 6) })} placeholder="638001" /></Field>
        <Field label="Credit limit" error={errors.credit_limit}><MoneyInput value={form.credit_limit ?? ""} onChange={(v) => set({ credit_limit: v })} /></Field>
        <Field label="Payment terms" className="sm:col-span-2"><Textarea rows={2} value={form.payment_terms ?? ""} onChange={(e) => set({ payment_terms: e.target.value })} placeholder="30 days from bill" /></Field>
        <Field label="Delivery time" hint="Northern mills take about 60 days" error={errors.lead_days}><NumberStepper uom="days" value={form.lead_days} onChange={(v) => set({ lead_days: v })} /></Field>
        <div className="sm:col-span-2">
          <PartyKycFields hideGstin value={form as PartyKyc} onChange={(patch) => set(patch as Record<string, unknown>)} errors={errors} />
        </div>
      </FieldGroup>
      {form.id && <SwitchRow label="Active" hint="An inactive supplier cannot be chosen on a new order" checked={!!form.is_active} onChange={(v) => set({ is_active: v })} />}
    </FormDialog>
  );
}


export function ProfileTab({ d, manage, onChanged }: { d: Detail; manage: boolean; onChanged: () => void }) {
  const p = d.party;
  return (
    <div className="space-y-6">
      <DrawerSection title="Business">
        <Facts items={[["Mobile", p.mobile], ["Email", p.email], ["Contact person", p.contact_person], ["Address", [p.address, p.city, p.pin].filter(Boolean).join(", ")], ["Shipping address", p.shipping_address],
          ["Credit days", p.credit_days !== null && p.credit_days !== undefined ? `${p.credit_days} days` : null],
          ["Credit limit", p.credit_limit !== null && p.credit_limit !== undefined ? inr(p.credit_limit, 0) : null],
          ["Credit used", d.stats.credit ? inr(d.stats.credit.used, 0) : null],
          ["Credit available", d.stats.credit?.available !== null && d.stats.credit?.available !== undefined ? inr(d.stats.credit.available, 0) : null],
          ["Payment terms", p.payment_terms], ["Lead time", p.lead_days ? `${p.lead_days} days` : null]]} />
      </DrawerSection>
      <DrawerSection title="Tax and bank">
        <Facts items={[["GST registration", <span key="r" className="capitalize">{p.gst_registration ?? "unregistered"}</span>], ["GSTIN", p.gstin ? <span key="g" className="font-mono">{p.gstin}</span> : null], ["State", d.state_label], ["PAN", p.pan],
          ["MSME", p.msme_type ? `${p.msme_type}${p.msme_no ? ` · ${p.msme_no}` : ""}` : null], ["Bank", [p.bank_name, p.bank_account].filter(Boolean).join(" · ")], ["IFSC", p.bank_ifsc],
          ["TDS", p.tds_section ? `${p.tds_section}${p.tds_rate ? ` @ ${p.tds_rate}%` : ""}` : null]]} />
        {p.notes && <p className="whitespace-pre-line rounded bg-muted px-3 py-2 text-sm">{p.notes}</p>}
      </DrawerSection>
      <DrawerSection title="Contact people"><PartyContacts partyId={p.id} canEdit={manage} onChanged={onChanged} /></DrawerSection>
    </div>
  );
}

export function OrdersTab({ id }: { id: number }) {
  const t = usePagedFetch<{ id: number; po_no: string; po_date: string; expected_date: string; status: string; total: number; revision: number; uoms?: string | null; ordered_qty: number; received_qty: number; overdue: boolean }>(`/vendors/${id}/orders`);
  const fmtUom = (val: number, uoms?: string | null) => {
    const u = (uoms ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return u.length === 1 ? qty(val, u[0]) : qty(val);
  };
  return (
    <div className="space-y-2">
      <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No purchase orders yet"} columns={[
        { label: "PO", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/purchase/orders/${r.id}`}>{r.po_no}{r.revision ? ` rev ${r.revision}` : ""}</Link> },
        { label: "Date", render: (r) => formatDate(r.po_date) },
        { label: "Expected", render: (r) => <span className={r.overdue ? "font-semibold text-destructive" : ""}>{formatDate(r.expected_date)}</span> },
        { label: "Received", align: "right", render: (r) => `${fmtUom(r.received_qty, r.uoms)} / ${fmtUom(r.ordered_qty, r.uoms)}` },
        { label: "Status", render: (r) => <StatusBadge value={r.status} /> }, { label: "Value", align: "right", render: (r) => inr(r.total) }]} />
      <Pager page={t.page} pages={t.pages} total={t.total} onPage={t.setPage} />
    </div>
  );
}

export function ReceiptsTab({ id }: { id: number }) {
  const t = usePagedFetch<{ id: number; grn_no: string; receipt_date: string; status: string; po_id: number | null; po_no: string | null; direct: boolean; late: boolean; days_late: number | null; uoms?: string | null; received: number; rejected: number; taxable_value?: number; value_with_gst?: number; value: number }>(`/vendors/${id}/receipts`);
  const fmtUom = (val: number, uoms?: string | null) => {
    const u = (uoms ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return u.length === 1 ? qty(val, u[0]) : qty(val);
  };
  return (
    <div className="space-y-2">
      <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No goods received yet"} columns={[
        { label: "GRN", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/purchase/receipts?open=${r.id}`}>{r.grn_no}</Link> },
        { label: "Date", render: (r) => formatDate(r.receipt_date) }, { label: "PO", render: (r) => r.po_id ? <Link className="text-primary hover:underline" to={`/purchase/orders/${r.po_id}`}>{r.po_no}</Link> : <span className="text-muted-foreground">No PO</span> },
        { label: "Timing", render: (r) => (r.po_no ? (r.late ? <span className="text-destructive">{days(r.days_late)} late</span> : <span className="text-success">On time</span>) : "-") },
        { label: "Rejected", align: "right", render: (r) => (r.rejected ? <span className="text-destructive">{fmtUom(r.rejected, r.uoms)}</span> : "-") },
        { label: "Value (incl. GST)", align: "right", render: (r) => <span>{inr(r.value_with_gst ?? r.value)}{r.taxable_value != null && r.taxable_value !== (r.value_with_gst ?? r.value) && <span className="block text-[11px] text-muted-foreground">taxable {inr(r.taxable_value)}</span>}</span> }, { label: "Status", render: (r) => <StatusBadge value={r.status} /> }]} />
      <Pager page={t.page} pages={t.pages} total={t.total} onPage={t.setPage} />
    </div>
  );
}

export function BillsTab({ id }: { id: number }) {
  const t = usePagedFetch<{ uid: string; kind: "bill" | "debit_note"; id: number; doc_no: string; doc_date: string; due_date: string | null; total: number; balance: number; status: string; msme_overdue: boolean; overdue: boolean }>(`/vendors/${id}/bills`);
  return (
    <div className="space-y-2">
      <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No bills or debit notes yet"} columns={[
        { label: "Document", render: (r) => <Link className="font-medium text-primary hover:underline" to={r.kind === "debit_note" ? `/purchase/returns?tab=debit_notes&open=${r.id}` : `/accounts/invoices?tab=bills&open=${r.id}`}>{r.doc_no}</Link> },
        { label: "Type", render: (r) => (r.kind === "bill" ? "Supplier bill" : "Debit note") }, { label: "Date", render: (r) => formatDate(r.doc_date) },
        { label: "Due", render: (r) => (r.due_date ? <span className={r.overdue ? "font-semibold text-destructive" : ""}>{formatDate(r.due_date)}</span> : "-") },
        { label: "Total", align: "right", render: (r) => inr(r.total) },
        { label: "Balance", align: "right", render: (r) => <span className={r.balance < 0 ? "text-success" : ""}>{r.balance < 0 ? `- ${inr(-r.balance)}` : inr(r.balance)}</span> },
        { label: "Status", render: (r) => <span className="flex flex-wrap items-center gap-1"><StatusBadge value={r.status} />{r.msme_overdue && <Badge className="bg-warning/10 text-[11px] text-warning hover:bg-warning/10">Over 45 days</Badge>}</span> }]} />
      <Pager page={t.page} pages={t.pages} total={t.total} onPage={t.setPage} />
    </div>
  );
}

interface VItem { id: number; variant_id: number; label: string; uom: string; vendor_sku: string | null; moq: number | null; pack_name: string | null; pack_qty: number | null; purchase_uom?: string | null; conversion_factor?: number | null; lead_days: number | null; preferred: boolean; notes: string | null; last_rate: number | null; last_po_date: string | null; last_rate_source?: string | null; best_quote: { net_rate: number; valid_until: string | null } | null }

export function ItemsTab({ id, canEdit }: { id: number; canEdit: boolean }) {
  const t = usePagedFetch<VItem>(`/vendors/${id}/items`);
  const [form, setForm] = useState<Record<string, any> | null>(null);
  const remove = async (i: VItem) => {
    if (!(await confirmAction({ title: `Remove ${i.label}?`, body: "It will be removed from this supplier's item list.", confirmLabel: "Remove", destructive: true }))) return;
    try { await api.delete(`/vendors/${id}/items/${i.id}`); toast.success("Removed"); t.reload(); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <div className="space-y-3">
      {canEdit && <div className="flex justify-end"><Button size="sm" variant="outline" onClick={() => setForm({ variant_id: null, label: "", uom: "", vendor_sku: "", moq: "", lead_days: "", preferred: false, notes: "", pack_name: "", pack_qty: "", purchase_uom: "", conversion_factor: "" })}><Plus className="h-4 w-4" /> Add item</Button></div>}
      <MiniTable rows={t.rows} empty={t.loading ? "Loading…" : "No items for this supplier yet."} columns={[
        { label: "Item", render: (i) => <span>{i.label}{i.preferred && <Badge variant="outline" className="ml-2 text-[11px]">Preferred</Badge>}</span> },
        { label: "Supplier code", render: (i) => i.vendor_sku ?? "-" }, { label: "Minimum order", align: "right", render: (i) => (i.moq ? qty(i.moq, i.uom) : "-") },
        { label: "Pack / purchase UOM", align: "right", render: (i) => (i.conversion_factor || i.pack_qty ? `${i.purchase_uom ?? i.pack_name ?? "Pack"} = ${i.conversion_factor ?? i.pack_qty} ${i.uom}` : "-") },
        { label: "Lead", align: "right", render: (i) => (i.lead_days !== null ? `${i.lead_days} d` : "-") },
        { label: "Last purchase", align: "right", render: (i) => (i.last_rate !== null ? <span>{inr(i.last_rate)}<span className="block text-[11px] text-muted-foreground">{formatDate(i.last_po_date)}{i.last_rate_source === "direct_grn" ? " (direct)" : ""}</span></span> : "-") },
        { label: "Quoted", align: "right", render: (i) => (i.best_quote ? <span>{inr(i.best_quote.net_rate)}<span className="block text-[11px] text-muted-foreground">{i.best_quote.valid_until ? `till ${formatDate(i.best_quote.valid_until)}` : "no end date"}</span></span> : "-") },
        ...(canEdit ? [{ label: "", align: "right" as const, render: (i: VItem) => <span className="flex justify-end gap-1"><Button size="icon" variant="outline" className="h-8 w-8" aria-label="Edit" onClick={() => setForm(i)}><Pencil className="h-4 w-4" /></Button><Button size="icon" variant="outline" className="h-8 w-8" aria-label="Remove" onClick={() => remove(i)}><Trash2 className="h-4 w-4" /></Button></span> }] : [])]} />
      <Pager page={t.page} pages={t.pages} total={t.total} onPage={t.setPage} />
      {form && <ItemForm vendorId={id} form={form} onClose={() => setForm(null)} onDone={t.reload} />}
    </div>
  );
}

function ItemForm({ vendorId, form, onClose, onDone }: { vendorId: number; form: Record<string, any>; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState(form);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={f.id ? `Edit ${form.label}` : "Add item to supplier"} size="md" onFieldErrors={setErrors}
      onSubmit={async () => {
        const conv = f.conversion_factor || f.pack_qty || null;
        const puom = f.purchase_uom || f.pack_name || (conv ? "Carton" : null);
        const body = {
          variant_id: f.variant_id,
          vendor_sku: f.vendor_sku || null,
          moq: f.moq || null,
          lead_days: f.lead_days === "" || f.lead_days === null ? null : f.lead_days,
          preferred: !!f.preferred,
          notes: f.notes || null,
          pack_name: conv ? puom : null,
          pack_qty: conv,
          purchase_uom: puom,
          conversion_factor: conv,
        };
        const r = f.id ? await api.put(`/vendors/${vendorId}/items/${f.id}`, { ...body, version: versionOf(form) }) : await api.post(`/vendors/${vendorId}/items`, body);
        onDone();
        return r;
      }}>
      {!f.id && <Field label="Item" required error={errors.variant_id}><VariantPicker value={f.variant_id} selectedLabel={f.label} onChange={(v) => setF({ ...f, variant_id: v?.id ?? null, label: v?.label ?? "", uom: v?.uom ?? "" })} /></Field>}
      <div className="grid grid-cols-3 gap-3">
        <Field label="Supplier's code" className="col-span-1"><Input className="max-w-[10rem]" value={f.vendor_sku ?? ""} onChange={(e) => setF({ ...f, vendor_sku: e.target.value })} /></Field>
        <Field label="Minimum order" hint="Least they will sell" error={errors.moq}><NumberStepper uom={f.uom} value={f.moq ?? ""} onChange={(v) => setF({ ...f, moq: v })} /></Field>
        <Field label="Lead days" error={errors.lead_days}><NumberStepper uom="days" value={f.lead_days ?? ""} onChange={(v) => setF({ ...f, lead_days: v })} /></Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Purchase unit" hint="e.g. Box, Carton, Bale, Cone"><Input value={f.purchase_uom ?? f.pack_name ?? ""} onChange={(e) => setF({ ...f, purchase_uom: e.target.value, pack_name: e.target.value })} placeholder="Carton" /></Field>
        <Field label="Conversion factor" hint={`Stock ${f.uom || "units"} per 1 purchase unit`} error={errors.conversion_factor ?? errors.pack_qty}><NumberStepper uom={f.uom} value={f.conversion_factor ?? f.pack_qty ?? ""} onChange={(v) => setF({ ...f, conversion_factor: v, pack_qty: v })} /></Field>
      </div>
      <Field label="Note"><Input value={f.notes ?? ""} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      <SwitchRow label="Preferred supplier for this item" checked={!!f.preferred} onChange={(v) => setF({ ...f, preferred: v })} />
    </FormDialog>
  );
}

export function PerformanceTab({ id }: { id: number }) {
  const { data } = useFetch<{ months: { month: string; pos: number; po_value: number; receipts: number; on_time_pct: number | null; avg_delay_days: number; rejection_pct: number | null; purchase_value: number; returned_value: number }[] }>(`/vendors/${id}/performance`);
  const months = data?.months ?? [];
  const peak = Math.max(1, ...months.map((m) => m.purchase_value));
  return (
    <MiniTable rows={months} empty="Loading…" columns={[
      { label: "Month", render: (m) => formatDate(`${m.month}-01`) }, { label: "POs", align: "right", render: (m) => m.pos || "-" },
      { label: "Bought", align: "right", render: (m) => (
        <span className="flex items-center justify-end gap-2"><span className="hidden h-1.5 w-24 overflow-hidden rounded bg-muted sm:block"><span className="block h-full bg-primary" style={{ width: `${(m.purchase_value / peak) * 100}%` }} /></span>{m.purchase_value ? inr(m.purchase_value, 0) : "-"}</span>) },
      { label: "Receipts", align: "right", render: (m) => m.receipts || "-" },
      { label: "On time", align: "right", render: (m) => <span className={m.on_time_pct !== null && m.on_time_pct < 70 ? "text-destructive" : ""}>{pct(m.on_time_pct)}</span> },
      { label: "Days late", align: "right", render: (m) => (m.avg_delay_days ? m.avg_delay_days : "-") },
      { label: "Rejected", align: "right", render: (m) => pct(m.rejection_pct) }, { label: "Returned", align: "right", render: (m) => (m.returned_value ? inr(m.returned_value, 0) : "-") }]} />
  );
}
