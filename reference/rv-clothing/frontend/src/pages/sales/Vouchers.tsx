import { useState, type ReactNode } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { Ban, CalendarPlus, MapPin, Phone, Printer, UserRound } from "lucide-react";
import { FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { Facts, DrawerSection, RecordDrawer } from "@/components/erp/RecordDrawer";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { LocationSelect } from "@/components/erp/Pickers";
import { FilterSelect } from "@/components/FilterSelect";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { MiniTable } from "@/components/erp/MiniTable";
import { Field } from "@/components/raymond/Field";
import { DateInput, DateRangeInput, FieldGroup, MoneyInput, NumberStepper, PhoneInput } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import type { CountsSummary } from "@/types/common";

interface VoucherRow {
  id: number; code: string; customer_name: string | null; customer_phone: string | null; issued_at: string; location_name?: string; amount: number; balance: number; expires_on: string | null;
  status: "active" | "redeemed" | "expired" | "cancelled"; reason: string | null; return_no?: string | null; source_bill_no?: string | null;
}
interface VoucherDetail extends VoucherRow {
  location_id: number; source_return_id?: number | null; source_bill_id?: number | null; party_id?: number | null;
  approval_id?: number | null; approval_no?: string | null;
  issued_by_name: string | null; cancelled_by_name: string | null; cancel_reason?: string | null; party_name: string | null;
  redemptions: { id: number; bill_id?: number; amount: number; at: string; reversed_at: string | null; bill_no: string; location_name: string | null }[];
}
type Summary = CountsSummary & { outstanding?: number; active?: number };

/** SL-08 Credit Vouchers — panel embedded in SL-07 Counter & Cash. */
export function VouchersPanel() {
  const { locations } = useReference();
  const [, setParams] = useSearchParams();
  const list = useServerList<VoucherRow, Summary>(listFetcher("/vouchers"), {
    defaultSort: "issued",
    defaultDir: "desc",
    filterKeys: ["tab", "location_id", "from", "to"],
    defaultFilters: { tab: "active" },
    tabKeys: ["tab"],
  });
  const selectTab = (tab: string) => {
    if (tab !== "all") {
      list.setFilter("tab", tab);
      return;
    }
    // Leaving the tab out of the URL opens Active; keep All explicit.
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set("tab", "all");
      next.delete("page");
      return next;
    }, { replace: true });
  };
  const counts = list.summary?.counts ?? {};
  const columns: Column<VoucherRow>[] = [
    { key: "code", label: "Voucher", sortKey: "code", render: (r) => <div data-list-cell=""><p><strong className="font-mono">{r.code}</strong>{r.location_name ? <small>{r.location_name}</small> : null}</p></div> },
    { key: "issued", label: "Issued", sortKey: "issued", render: (r) => <>{formatDateTime(r.issued_at)}<small className="block text-muted-foreground">{r.return_no ? `Return ${r.return_no}` : r.source_bill_no ? `Bill ${r.source_bill_no}` : r.reason ?? "Issued by hand"}</small></> },
    { key: "customer", label: "Customer", render: (r) => <span>{r.customer_name ?? "-"}{r.customer_phone && <span className="block text-xs text-muted-foreground">{r.customer_phone}</span>}</span> },
    { key: "amount", label: "Value", sortKey: "amount", align: "right", render: (r) => inr(r.amount) },
    { key: "balance", label: "Balance", sortKey: "balance", align: "right", render: (r) => <span className={r.balance > 0 && r.status === "active" ? "font-semibold" : "text-muted-foreground"}>{inr(r.balance)}</span> },
    { key: "expires", label: "Valid till", sortKey: "expires", render: (r) => (r.expires_on ? formatDate(r.expires_on) : "No end") },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];
  return (
    <div className="space-y-4">
      <FigureRow className="sm:grid-cols-2" items={[{ label: "Active vouchers", value: String(list.summary?.active ?? 0) }, { label: "Value still to be spent", value: inr(list.summary?.outstanding ?? 0), tone: "warn" }]} />
      <div>
        <ListTabs ariaLabel="Voucher status" value={list.filters.tab ?? ""} onValueChange={selectTab}
          tabs={[{ value: "active", label: "Active", count: counts.active }, { value: "redeemed", label: "Used up", count: counts.redeemed }, { value: "expired", label: "Expired", count: counts.expired }, { value: "cancelled", label: "Cancelled", count: counts.cancelled }, { value: "all", label: "All" }]} />
        <ListShell
          list={list}
          columns={columns}
          searchPlaceholder="Voucher code, name or phone…"
          rowHref={(r) => `/sales/vouchers/${r.id}`}
          rowLabel={(r) => r.code}
          rowActions={(r) => <DropdownMenuItem asChild><a href={`/print/vouchers/${r.id}`} target="_blank" rel="noreferrer"><Printer className="h-4 w-4" /> Print slip</a></DropdownMenuItem>}
          itemLabel="vouchers"
          mainFilter={<FilterSelect
              icon={MapPin}
              value={list.filters.location_id}
              onChange={(v) => list.setFilter("location_id", v === "all" ? "" : v)}
              allLabel="All locations"
              options={locations.filter((l) => ["shop", "stall", "warehouse"].includes(l.type)).map((l) => ({ value: String(l.id), label: l.name }))}
            />}
          moreFilters={<DateRangeInput
              from={list.filters.from ?? ""}
              to={list.filters.to ?? ""}
              onChange={(from, to) => list.setFilters({ from, to })}
            />}
        />
      </div>
    </div>
  );
}

/** Legacy `/sales/vouchers` URL: forwards into SL-07 Counter & Cash → Credit vouchers. */
export default function Vouchers() {
  const [params] = useSearchParams();
  const openId = params.get("open");
  if (openId && /^[1-9]\d*$/.test(openId)) return <Navigate to={`/sales/vouchers/${openId}`} replace />;
  const next = new URLSearchParams(params);
  next.set("view", "vouchers");
  return <Navigate to={`/sales/shifts?${next.toString()}`} replace />;
}

export function VoucherDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged?: () => void }) {
  const { can } = useAuth();
  const { data: v, loading, error, reload } = useRecord<VoucherDetail>("/vouchers", id);
  const [mode, setMode] = useState<"cancel" | "extend" | null>(null);
  const refresh = () => { void reload(); onChanged?.(); };
  const manage = can("vouchers.manage");
  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} title={v?.code ?? "Voucher"} badge={v && <StatusBadge value={v.status} />}
      figures={v ? [
        { label: "Issued amount", value: inr(v.amount) },
        { label: "Spent", value: inr(v.redemptions.reduce((total, row) => total + (row.reversed_at ? 0 : row.amount), 0)) },
        { label: "Balance", value: inr(v.balance) },
        { label: "Valid until", value: v.expires_on ? formatDate(v.expires_on) : "No end" },
      ] : undefined}
      eyebrow={v?.issued_by_name ? `Issued by ${v.issued_by_name}` : undefined}
      facts={v ? [
        { label: "Customer", icon: UserRound, value: v.customer_name ?? "No name" },
        ...(v.customer_phone ? [{ label: "Mobile", icon: Phone, value: v.customer_phone, href: `tel:${v.customer_phone}` }] : []),
        ...(v.location_name ? [{ label: "Location", icon: MapPin, value: v.location_name }] : []),
      ] : undefined}
      actions={v && <>
        <Button size="sm" variant="outline" asChild><a href={`/print/vouchers/${v.id}`} target="_blank" rel="noreferrer"><Printer className="h-4 w-4" /> Print slip</a></Button>
        {manage && ["active", "expired"].includes(v.status) && v.balance > 0 && <Button size="sm" variant="outline" onClick={() => setMode("extend")}><CalendarPlus className="h-4 w-4" /> Extend</Button>}
        {manage && v.status === "active" && <Button size="sm" variant="destructiveOutline" onClick={() => setMode("cancel")}><Ban className="h-4 w-4" /> Cancel</Button>}
      </>}>
      {v && <>
        <Facts cols={3} items={([
          ["Issued", formatDateTime(v.issued_at)],
          ["From", v.return_no && v.source_return_id
            ? <Link to={`/sales/dispatch/returns/${v.source_return_id}`} className="text-primary underline-offset-2 hover:underline">Return {v.return_no}</Link>
            : v.source_bill_no && v.source_bill_id
              ? <Link to={`/print/pos-bills/${v.source_bill_id}`} className="text-primary underline-offset-2 hover:underline">Bill {v.source_bill_no}</Link>
              : v.return_no ? `Return ${v.return_no}` : v.source_bill_no ? `Bill ${v.source_bill_no}` : null],
          ["Reason", v.reason],
          ["Approval", v.approval_no],
          ["Customer account", v.party_name && v.party_id
            ? <Link to={`/sales/customers/${v.party_id}`} className="text-primary underline-offset-2 hover:underline">{v.party_name}</Link>
            : v.party_name],
          ["Cancelled", v.cancelled_by_name ? `${v.cancelled_by_name}${v.cancel_reason ? ` · ${v.cancel_reason}` : ""}` : null],
        ] as [string, ReactNode][]).filter(([label, value]) => label === "Reason" || Boolean(value))} />
        <DrawerSection title="Spent on">
          <MiniTable rows={v.redemptions} defaultSort="at" defaultDir="desc" empty="Not used yet" columns={[
            { label: "Bill", sortKey: "bill_no", sortValue: (r) => r.bill_no, render: (r) => r.bill_id ? <Link to={`/print/pos-bills/${r.bill_id}`} className="font-medium text-primary underline-offset-2 hover:underline">{r.bill_no}</Link> : r.bill_no },
            { label: "When", sortKey: "at", sortValue: (r) => r.at, render: (r) => formatDateTime(r.at) },
            { label: "Counter", render: (r) => r.location_name ?? "-" },
            { label: "Amount", align: "right", sortKey: "amount", sortValue: (r) => r.amount, render: (r) => <span className={r.reversed_at ? "text-muted-foreground line-through" : ""}>{inr(r.amount)}</span> },
            { label: "", render: (r) => (r.reversed_at ? <span className="text-xs text-muted-foreground">given back (bill voided)</span> : "") }]} />
        </DrawerSection>
      </>}
      {mode === "cancel" && v && <ReasonDialog title={`Cancel ${v.code}`} submit="Cancel voucher" description={`Its balance of ${inr(v.balance)} can no longer be spent.`} onClose={() => setMode(null)}
        onSubmit={async (reason) => { const r = await api.post(`/vouchers/${v.id}/cancel`, { reason }); refresh(); return r; }} />}
      {mode === "extend" && v && <ExtendDialog v={v} onClose={() => setMode(null)} onDone={refresh} />}
    </RecordDrawer>
  );
}

function ExtendDialog({ v, onClose, onDone }: { v: VoucherDetail; onClose: () => void; onDone: () => void }) {
  const [on, setOn] = useState(v.expires_on ?? "");
  const [reason, setReason] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Extend ${v.code}`} size="sm"
      onSubmit={async () => { const r = await api.post(`/vouchers/${v.id}/extend`, { expires_on: on || null, reason }); onDone(); return r; }}>
      <Field label="New expiry date" required hint={v.expires_on ? `Now ${formatDate(v.expires_on)}` : undefined}><DateInput value={on} onChange={setOn} presets={["today", "+7", "+30"]} /></Field>
      <Field label="Reason" required><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Customer was away" /></Field>
    </FormDialog>
  );
}

/** Issue a voucher by hand — on its own page (/sales/vouchers/new, VoucherFormPage). */
export function IssueDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: number | null) => void }) {
  const [f, setF] = useState({ location_id: null as number | null, amount: "", customer_name: "", customer_phone: "", reason: "", valid_days: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Issue a credit voucher" confirmSubmit={{ title: ("Issue a credit voucher") + "?", body: "This issues spendable credit to the selected customer.", confirmLabel: "Issue & print" }} size="md" submitLabel="Issue & print" onFieldErrors={setErrors}
      description="For goodwill or a correction. Vouchers for returns are made at the counter with the return."
      summary={<FormSummary rows={[
        { label: "Valid for", value: f.valid_days ? `${f.valid_days} days` : "Usual validity" },
        { label: "Voucher value", value: inr(Number(f.amount || 0)), strong: true },
      ]} />}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<{ id?: number; approval_id?: number }>("/vouchers", { location_id: f.location_id, amount: f.amount, customer_name: f.customer_name || null, customer_phone: f.customer_phone || null, reason: f.reason, valid_days: f.valid_days ? Number(f.valid_days) : null }, { idempotencyKey });
        onDone(r.data.id ?? null);
        return r;
      }}>
      <FieldGroup title="Voucher details">
        <Field label="Location" required error={errors.location_id}><LocationSelect value={f.location_id} onChange={(v) => setF({ ...f, location_id: v })} types={["shop", "stall", "warehouse"]} /></Field>
        <Field label="Value" required error={errors.amount}><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
        <Field label="Reason" required error={errors.reason} className="sm:col-span-2"><Textarea rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible forceOpen={Boolean(errors.customer_name || errors.customer_phone || errors.valid_days)}>
        <Field label="Customer" error={errors.customer_name}><Input value={f.customer_name} onChange={(e) => setF({ ...f, customer_name: e.target.value })} /></Field>
        <Field label="Mobile" error={errors.customer_phone}><PhoneInput value={f.customer_phone} onChange={(v) => setF({ ...f, customer_phone: v })} /></Field>
        <Field label="Valid for (days)" hint="Empty = the usual validity" error={errors.valid_days}><NumberStepper uom="days" min={1} value={f.valid_days} onChange={(v) => setF({ ...f, valid_days: v })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
