import { useState } from "react";
import { generatePath, Link, useNavigate } from "react-router-dom";
import { CalendarDays, Check, CheckCircle2, ExternalLink, Eye, FileText, IndianRupee, Layers, MapPin, ShieldCheck, Timer, UserRound, X } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { FilterSelect } from "@/components/FilterSelect";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate, formatDateTime, inr, humanise } from "@/lib/format";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import type { CountsSummary } from "@/types/common";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";

export interface Approval {
  id: number; request_no: string; kind: string; kind_label: string; ref_type: string; ref_id: number; ref_label: string; amount: number | null; reason: string | null; payload: Record<string, unknown> | null;
  status: string; requested_by_name: string; decided_by_name: string | null; decided_at: string | null; decision_note: string | null; location_name: string | null; created_at: string;
  can_decide: boolean; age_hours: number; asked_by_me: boolean;
}

/** Where each kind of request is looked at in full (direct detail routes). */
const OPEN: Record<string, (id: number) => string> = {
  purchase_order: (id) => `/purchase/orders/${id}`,
  requisition: (id) => `/purchase/requisitions/${id}`,
  stock_count: (id) => `/inventory/counts/${id}`,
  sales_order: (id) => `/sales/orders/${id}`,
  expense: (id) => `/accounts/expenses/${id}`,
  leave_request: (id) => `/teams/leave/${id}`,
  salary_advance: (id) => `/teams/payroll/advances/${id}`,
  student: (id) => `/sales/students/${id}`,
  stall: (id) => `/schools/stalls/${id}`,
  stall_event: (id) => `/schools/stalls/${id}`,
  stock_transfer: (id) => `/inventory/transfers/${id}`,
  school_production_plan: (id) => `/production/plans/${id}`,
  work_order: (id) => `/production/work-orders/${id}`,
};

const OPEN_LABEL: Record<string, string> = {
  school_production_plan: "Open school job card",
  work_order: "Open work card",
  purchase_order: "Open purchase order",
  requisition: "Open requisition",
  stock_count: "Open stock count",
  sales_order: "Open sales order",
  expense: "Open expense",
  leave_request: "Open leave request",
  salary_advance: "Open salary advance",
  student: "Open student",
  stall: "Open stall",
  stall_event: "Open stall",
  stock_transfer: "Open transfer",
};

const MONEY_PAYLOAD_KEYS = new Set([
  "amount", "total", "instalment", "credit_limit", "outstanding", "order_total",
  "over_by", "exposure", "abs_value", "variance_value", "refund_amount", "po_total",
]);
const DATE_PAYLOAD_KEYS = new Set(["from_date", "to_date", "expected_date", "required_date", "bill_date"]);

function formatDays(n: number): string {
  const clean = Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, "");
  return `${clean} ${Math.abs(n) === 1 ? "day" : "days"}`;
}

/** Typed primary metric for an approval request (GA4C-09): leave shows days, plans show pieces, money kinds show INR. */
// eslint-disable-next-line react-refresh/only-export-components
export function formatApprovalValue(a: Pick<Approval, "kind" | "amount" | "payload">): { label: string; value: string } | null {
  if (a.kind === "leave" && a.amount !== null && a.amount !== undefined) {
    return { label: "Duration", value: formatDays(Number(a.amount)) };
  }
  if (a.kind === "production_plan") {
    const qtyVal = a.payload?.total ?? a.amount;
    if (qtyVal !== null && qtyVal !== undefined && Number.isFinite(Number(qtyVal))) {
      return { label: "Planned qty", value: `${Number(qtyVal).toLocaleString("en-IN")} pcs` };
    }
    return null;
  }
  if (a.kind === "stall_close" && Array.isArray(a.payload?.diffs)) {
    const n = a.payload.diffs.length;
    return { label: "Stock diffs", value: `${n} ${n === 1 ? "line" : "lines"}` };
  }
  if (a.amount !== null && a.amount !== undefined) {
    return { label: "Amount", value: inr(Number(a.amount)) };
  }
  return null;
}

function formatPayloadValue(kind: string, key: string, val: unknown): string {
  if (val === null || val === undefined || val === "") return "—";
  if (typeof val === "boolean") return val ? "Yes" : "No";
  if (typeof val === "number" || (typeof val === "string" && val.trim() !== "" && Number.isFinite(Number(val)))) {
    const num = Number(val);
    if (kind === "production_plan" && key === "total") return `${num.toLocaleString("en-IN")} pcs`;
    if (kind === "production_plan" && key === "revision") return `Revision ${num}`;
    if (key === "days") return formatDays(num);
    if (MONEY_PAYLOAD_KEYS.has(key)) return inr(num);
    if (key.endsWith("_pct")) return `${num}%`;
  }
  if (DATE_PAYLOAD_KEYS.has(key) && typeof val === "string") return formatDate(val);
  if (typeof val === "object") {
    if (Array.isArray(val)) return `${val.length} item(s)`;
    return Object.entries(val as Record<string, unknown>)
      .filter(([, x]) => x !== null && x !== undefined && x !== "")
      .map(([k, x]) => `${k.replace(/_/g, " ")}: ${typeof x === "object" ? JSON.stringify(x) : String(x)}`)
      .join(" · ");
  }
  return String(val);
}

/** Every kind of request, as the API names them. */
const KINDS: { value: string; label: string }[] = [
  { value: "po_approval", label: "Purchase order above the limit" },
  { value: "requisition", label: "Purchase requisition" },
  { value: "receipt_diff_writeoff", label: "Receipt shortage write-off" },
  { value: "stock_count", label: "Stock count difference" },
  { value: "transfer", label: "Stock transfer" },
  { value: "transfer_loss", label: "Transfer loss on the way" },
  { value: "transfer_damage_writeoff", label: "Damaged on the way" },
  { value: "production_plan", label: "School job card" },
  { value: "credit_override", label: "Order beyond the credit limit" },
  { value: "sales_discount", label: "Sales order discount" },
  { value: "pos_discount", label: "Counter discount" },
  { value: "goodwill_voucher", label: "Goodwill credit voucher" },
  { value: "dispatch_reversal", label: "Dispatch reversal" },
  { value: "advance_refund", label: "Advance refund" },
  { value: "stall_close", label: "Stall close with a difference" },
  { value: "expense", label: "Expense above the limit" },
  { value: "invoice_write_off", label: "Invoice write-off" },
  { value: "leave", label: "Leave request" },
  { value: "salary_advance", label: "Salary advance" },
];

/** A decision taken on its own screen (GET /approvals/elsewhere). */
interface Elsewhere { source: string; label: string; count: number; link: string; items: { id: number; doc_no: string; label: string | null; at: string | null; link: string }[] }
const age = (h: number) => (h < 1 ? "just now" : h < 24 ? `${h} h` : `${Math.floor(h / 24)} d`);

/** ST-08 Approvals — everything waiting for your decision, what you asked for, and what was decided. */
export default function Approvals() {
  const navigate = useNavigate();
  const list = useServerList<Approval, CountsSummary>(listFetcher("/approvals"), { defaultSort: "created", defaultDir: "desc", filterKeys: ["box", "kind", "status"], defaultFilters: { box: "mine" }, tabKeys: ["box"] });
  const box = (list.filters.box || "mine") as "mine" | "requested" | "decided";
  const counts = list.summary?.counts ?? {};
  useOpenRedirect((id) => generatePath("/settings/approvals/:id", { id: String(id) }));
  const columns: Column<Approval>[] = [
    { key: "what", label: "Request", render: (r) => <div data-list-cell=""><p><strong>{r.kind_label}</strong><small>{r.request_no} · {r.ref_label}</small></p></div> },
    { key: "amount", label: "Amount or quantity", align: "right", render: (r) => formatApprovalValue(r)?.value ?? "—" },
    { key: "reason", label: "Why", render: (r) => <span className="line-clamp-2">{r.reason ?? "—"}</span> },
    { key: "who", label: "Asked by", render: (r) => <span>{r.asked_by_me ? "You" : r.requested_by_name}<span className="block text-xs text-muted-foreground">{r.location_name ?? ""}</span></span> },
    { key: "created", label: "Asked on", sortKey: "created", render: (r) => formatDateTime(r.created_at) },
    { key: "age", label: box === "decided" ? "Decided" : "Waiting", ...(box === "decided" ? { sortKey: "decided" } : {}), render: (r) => (box === "decided" ? <span>{formatDateTime(r.decided_at)}{r.decided_by_name && <span className="block text-xs text-muted-foreground">{r.decided_by_name}</span>}</span> : <span className={r.age_hours >= 48 ? "font-semibold text-warning" : ""}>{age(r.age_hours)}</span>) },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];
  return (
    <Screen code="ST-08" title="Approvals" subtitle="Requests that wait for a yes or a no" description="Purchase orders, requisitions, school job cards, transfers, stock counts, credit limits, expenses, leave and advances. The person who asked does not decide, except the owner.">
      {box === "mine" && <ElsewherePanel />}
      <div>
        <ListTabs ariaLabel="Approvals" value={box} onValueChange={(v) => list.setFilters({ box: v, status: "" })}
          tabs={[{ value: "mine", label: "Waiting for me", count: counts.mine }, { value: "requested", label: "Asked by me", count: counts.requested }, { value: "decided", label: "Decided", count: counts.decided }]} />
        <ListShell list={list} columns={columns} searchPlaceholder="Request number, reason or person…" rowHref={(r) => `/settings/approvals/${r.id}`} rowLabel={(r) => r.request_no} itemLabel="requests" empty="No requests here"
          mainFilter={<FilterSelect icon={Layers} value={list.filters.kind} onChange={(v) => list.setFilter("kind", v === "all" ? "" : v)} allLabel="All requests" options={KINDS} />}
          moreFilters={box === "mine" ? undefined : <FilterSelect icon={CheckCircle2} value={list.filters.status} onChange={(v) => list.setFilter("status", v === "all" ? "" : v)} allLabel="All statuses"
            options={[...(box === "requested" ? [{ value: "pending_approval", label: "Waiting" }] : []), { value: "approved", label: "Approved" }, { value: "rejected", label: "Rejected" }, { value: "cancelled", label: "Cancelled" }]} />}
          rowActions={(r) => <>
            <DropdownMenuItem onSelect={() => navigate(`/settings/approvals/${r.id}`)}><Eye className="h-4 w-4" /> {r.can_decide ? "Open and decide" : "Open"}</DropdownMenuItem>
            {OPEN[r.ref_type] && <DropdownMenuItem onSelect={() => navigate(OPEN[r.ref_type](r.ref_id))}><ExternalLink className="h-4 w-4" /> {OPEN_LABEL[r.ref_type] ?? "Open the record"}</DropdownMenuItem>}
          </>}
          rowClassName={(r) => (r.can_decide && r.age_hours >= 48 ? "bg-warning/10" : undefined)} />
      </div>
    </Screen>
  );
}

/** What else waits for this person on other screens — each group links to where it is decided. */
function ElsewherePanel() {
  const { can } = useAuth();
  const allowed = can(["stock.approve", "stock.adjust", "production.approve", "settlements.approve", "payments.record"]);
  const { data } = useFetch<Elsewhere[]>(allowed ? "/approvals/elsewhere" : null);
  if (!data?.length) return null;
  return (
    <section aria-label="Also waiting on other screens"><Panel title="Also waiting for a decision on other screens" icon={Timer}>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {data.map((g) => (
          <div key={g.source} className="rounded-lg border px-3 py-2">
            <Link to={g.link} className="flex items-center justify-between gap-2 text-sm font-medium text-primary hover:underline">
              <span>{g.label}</span><span className="rounded bg-warning/10 px-1.5 text-xs font-semibold text-warning">{g.count}</span>
            </Link>
            <ul className="mt-1 space-y-0.5 text-xs">
              {g.items.map((i) => (
                <li key={`${g.source}-${i.id}`}><Link to={i.link} className="hover:underline"><span className="font-medium">{i.doc_no}</span>{i.label ? ` · ${i.label}` : ""}</Link>
                  {i.at && <span className="text-muted-foreground"> · {formatDateTime(i.at)}</span>}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Panel></section>
  );
}

interface DiffRow {
  variant_id?: number;
  label?: string;
  uom?: string;
  sku?: string;
  variant_sku?: string;
  item?: string;
  size?: string;
  expected?: number;
  book_qty?: number;
  actual?: number;
  counted?: number;
  counted_qty?: number;
  diff?: number;
  diff_qty?: number;
}

export function ApprovalDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged?: () => void }) {
  const { role, user } = useAuth();
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const { data, error, reload } = useFetch<Approval>(id ? `/approvals/${id}` : null);
  const a = data && data.id === id ? data : null;
  const [mode, setMode] = useState<"approve" | "reject" | null>(null);
  const open = a ? OPEN[a.ref_type]?.(a.ref_id) : null;
  const openLabel = a ? (OPEN_LABEL[a.ref_type] ?? `Open ${a.ref_type.replace(/_/g, " ")}`) : "Open source";
  const primaryValue = a ? formatApprovalValue(a) : null;

  const payloadEntries = Object.entries(a?.payload ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "");
  const refundLabels: Record<string, string> = { so_no: "Sales order", reference: "Payment reference" };
  const factLabels: Record<string, string> = { adv_no: "Advance number", staff_id: "Staff record number", instalment: "Taken back each month", po_no: "Purchase order", so_no: "Sales order", party_id: "Party record number" };
  const scalarFacts: [string, string][] = payloadEntries
    // The number cards already show these two.
    .filter(([k]) => !(a?.kind === "production_plan" && k === "total") && !(a?.kind === "leave" && k === "days"))
    .filter(([k, v]) => !Array.isArray(v) && !(a?.kind === "stall_close" && k === "book") && !(a?.kind === "advance_refund" && k === "sales_order_id"))
    .map(([k, v]) => [(a?.kind === "advance_refund" ? refundLabels[k] : undefined) ?? factLabels[k] ?? humanise(k), formatPayloadValue(a?.kind ?? "", k, v)]);
  const stallDiffs: DiffRow[] = a?.kind === "stall_close" && Array.isArray(a.payload?.diffs)
    ? (a.payload.diffs as DiffRow[])
    : [];
  const otherArrays = payloadEntries.filter(([k, v]) => Array.isArray(v) && !(a?.kind === "stall_close" && k === "diffs"));

  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={id !== null && !a && !error} error={!a ? error : null} title={a ? `${a.kind_label} · ${a.request_no}` : "Approval"} badge={a && <StatusBadge value={a.status} />}
      icon={ShieldCheck} eyebrow="Approval request"
      facts={a ? [
        { icon: FileText, label: "For", value: a.ref_label },
        ...(a.location_name ? [{ icon: MapPin, label: "Location", value: a.location_name }] : []),
        { icon: CalendarDays, label: "Asked on", value: formatDateTime(a.created_at) },
      ] : undefined}
      figures={a ? [
        { label: primaryValue?.label ?? "Amount", value: primaryValue?.value ?? "—", sub: a.kind_label, icon: IndianRupee },
        { label: "Asked by", value: a.asked_by_me ? "You" : a.requested_by_name, sub: a.asked_by_me ? "your own request" : "", icon: UserRound },
        a.decided_at
          ? { label: "Decided on", value: formatDate(a.decided_at), sub: formatDateTime(a.decided_at), icon: Timer }
          : { label: "Waiting for", value: age(a.age_hours), sub: a.age_hours >= 48 ? "more than two days" : "since it was asked", tone: a.age_hours >= 48 ? "warn" : "default", icon: Timer },
        { label: "Decided by", value: a.decided_by_name ?? "—", sub: a.decided_at ? "" : "no decision yet", icon: ShieldCheck },
      ] : undefined}
      next={a && a.status === "pending_approval" ? (a.can_decide
        ? <NextStepBanner step={{ title: "Approve or reject this request", detail: "Look at the facts below first. A rejection needs a reason.", action: null }}
            action={<Button size="sm" onClick={() => setMode("approve")}><Check className="h-4 w-4" /> Approve</Button>} />
        : <NextStepBanner step={{ title: "Waiting for a decision", detail: a.asked_by_me && !isOwner ? "You asked for this — someone else decides." : "You cannot decide this kind of request, or it is for another location.", action: null }} />) : undefined}
      actions={a && <>
        {a.can_decide && a.status !== "pending_approval" && <Button size="sm" onClick={() => setMode("approve")}><Check className="h-4 w-4" /> Approve</Button>}
        {a.can_decide && <Button size="sm" variant="outline" onClick={() => setMode("reject")}><X className="h-4 w-4" /> Reject</Button>}
        {open && <Button size="sm" variant="outline" asChild><Link to={open}><ExternalLink className="h-4 w-4" /> {openLabel}</Link></Button>}
      </>}>
      {a && <>
        {a.kind === "production_plan" && open && (
          <div className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">
            Before you decide, look at the sizes, the formula, the stock and the fabric to buy on the{" "}
            <Link to={open} className="font-semibold text-primary underline">school job card</Link>.
          </div>
        )}
        <DrawerSection title="Why it was asked"><p className="whitespace-pre-line text-sm">{a.reason ?? "No reason was given."}</p></DrawerSection>
        {scalarFacts.length > 0 && (
          <DrawerSection title="What to check">
            <Facts cols={3} items={scalarFacts} />
          </DrawerSection>
        )}
        {stallDiffs.length > 0 && (
          <DrawerSection title={`Stock differences at the stall (${stallDiffs.length})`}>
            <MiniTable rows={stallDiffs} empty="No differences" columns={[
              { label: "Item", render: (d) => d.label || (d.item ? `${d.item}${d.size ? ` · ${d.size}` : ""}` : (d.variant_sku ?? d.sku ?? (d.variant_id ? `Variant #${d.variant_id}` : "—"))) },
              { label: "Expected", align: "right", render: (d) => { const v = d.book_qty ?? d.expected; return v !== undefined && v !== null ? v : "—"; } },
              { label: "Counted", align: "right", render: (d) => { const v = d.counted_qty ?? d.actual ?? d.counted; return v !== undefined && v !== null ? v : "—"; } },
              {
                label: "Difference",
                align: "right",
                render: (d) => {
                  const diff = d.diff_qty ?? d.diff;
                  if (diff === undefined || diff === null) return "—";
                  const n = Number(diff);
                  return <span className={n < 0 ? "font-semibold text-destructive" : "font-semibold text-warning"}>{n > 0 ? `+${diff}` : String(diff)}</span>;
                },
              },
            ]} />
          </DrawerSection>
        )}
        {otherArrays.map(([k, v]) => (
          <DrawerSection key={k} title={`${k.replace(/_/g, " ")} (${(v as unknown[]).length})`}>
            <ul className="space-y-1 text-xs text-muted-foreground">
              {(v as unknown[]).slice(0, 20).map((item, idx) => (
                <li key={idx} className="rounded border bg-muted/20 px-2 py-1">
                  {typeof item === "object" && item !== null ? formatPayloadValue(a.kind, k, item) : String(item)}
                </li>
              ))}
            </ul>
          </DrawerSection>
        ))}
        {a.decision_note && <DrawerSection title="Notes"><p className="whitespace-pre-line text-sm">{a.decision_note}</p></DrawerSection>}
      </>}
      {mode && a && <ReasonDialog title={`${mode === "approve" ? "Approve" : "Reject"} ${a.request_no}`} submit={mode === "approve" ? "Approve" : "Reject"} destructive={mode === "reject"} optional={mode === "approve"} label={mode === "approve" ? "Note" : "Reason"}
        onClose={() => setMode(null)} onSubmit={async (note) => { const r = await api.post(`/approvals/${a.id}/${mode}`, { note: note || null }); void reload(); onChanged?.(); return r; }} />}
    </RecordDrawer>
  );
}
