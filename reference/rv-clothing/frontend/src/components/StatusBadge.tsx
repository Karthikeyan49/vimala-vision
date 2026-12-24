import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { statusLabel } from "@/lib/status";

/**
 * The status pill: one colour per value, from this map only.
 *
 *   <StatusBadge value={order.status} />          // "Ready to Deliver"
 *   <StatusBadge value={bill.payment_status} />   // "Partly Paid"
 *
 * Labels come from `lib/status.ts`. A value missing from the map falls back to
 * muted — add it here rather than inventing a colour at the call site. For a
 * garment's stage, prefer <StagePill>, which also honours the server's labels.
 */
export const STATUS_STYLES: Record<string, string> = {
  // ── Documents ──
  draft: "bg-gray-100 text-gray-600 border-gray-200",
  ordered: "bg-sky-50 text-sky-700 border-sky-200",
  part_received: "bg-amber-50 text-amber-700 border-amber-200",
  received: "bg-emerald-50 text-emerald-700 border-emerald-200",
  closed: "bg-slate-100 text-slate-600 border-slate-200",
  cancelled: "bg-red-50 text-red-600 border-red-200",
  pending_qc: "bg-amber-50 text-amber-700 border-amber-200",
  accepted: "bg-emerald-50 text-emerald-700 border-emerald-200",
  returned: "bg-violet-50 text-violet-700 border-violet-200",
  passed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  failed: "bg-red-50 text-red-600 border-red-200",
  partial: "bg-amber-50 text-amber-700 border-amber-200",

  // ── Measurements (fit) ──
  alteration: "bg-amber-50 text-amber-700 border-amber-200",
  custom: "bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200",
  superseded: "bg-slate-100 text-slate-500 border-slate-200",

  // ── Transfers ──
  requested: "bg-blue-50 text-blue-700 border-blue-200",
  approved: "bg-indigo-50 text-indigo-700 border-indigo-200",
  dispatched: "bg-orange-50 text-orange-700 border-orange-200",
  in_transit: "bg-orange-50 text-orange-700 border-orange-200",

  // ── Work orders ──
  released: "bg-blue-50 text-blue-700 border-blue-200",
  fabric_issued: "bg-indigo-50 text-indigo-700 border-indigo-200",
  in_progress: "bg-sky-50 text-sky-700 border-sky-200",
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200",

  // ── Sales ──
  confirmed: "bg-blue-50 text-blue-700 border-blue-200",
  to_produce: "bg-violet-50 text-violet-700 border-violet-200",
  ready: "bg-emerald-100 text-emerald-800 border-emerald-300",
  part_dispatched: "bg-amber-50 text-amber-700 border-amber-200",
  delivered: "bg-emerald-50 text-emerald-700 border-emerald-200",
  packed: "bg-sky-50 text-sky-700 border-sky-200",
  quarantined: "bg-amber-50 text-amber-700 border-amber-200",
  restocked: "bg-emerald-50 text-emerald-700 border-emerald-200",
  written_off: "bg-gray-100 text-gray-600 border-gray-200",
  part_returned: "bg-amber-50 text-amber-700 border-amber-200",
  needs_review: "bg-red-50 text-red-600 border-red-200",
  resolved: "bg-emerald-50 text-emerald-700 border-emerald-200",

  // ── Money ──
  unpaid: "bg-red-50 text-red-600 border-red-200",
  part_paid: "bg-amber-50 text-amber-700 border-amber-200",
  paid: "bg-emerald-50 text-emerald-700 border-emerald-200",
  posted: "bg-indigo-50 text-indigo-700 border-indigo-200",
  void: "bg-gray-100 text-gray-500 border-gray-200",
  sales: "bg-sky-50 text-sky-700 border-sky-200",
  credit_note: "bg-violet-50 text-violet-700 border-violet-200",
  cash: "bg-emerald-50 text-emerald-700 border-emerald-200",
  upi: "bg-violet-50 text-violet-700 border-violet-200",
  split: "bg-sky-50 text-sky-700 border-sky-200",
  bank: "bg-blue-50 text-blue-700 border-blue-200",
  cheque: "bg-slate-100 text-slate-600 border-slate-200",
  card: "bg-indigo-50 text-indigo-700 border-indigo-200",

  // ── Items & channels ──
  fabric: "bg-teal-50 text-teal-700 border-teal-200",
  garment: "bg-sky-50 text-sky-700 border-sky-200",
  cut_kit: "bg-violet-50 text-violet-700 border-violet-200",
  accessory: "bg-slate-100 text-slate-600 border-slate-200",
  school: "bg-indigo-50 text-indigo-700 border-indigo-200",
  wholesale: "bg-amber-50 text-amber-700 border-amber-200",
  institution: "bg-rose-50 text-rose-700 border-rose-200",
  website: "bg-sky-50 text-sky-700 border-sky-200",
  retail: "bg-emerald-50 text-emerald-700 border-emerald-200",
  warehouse: "bg-teal-50 text-teal-700 border-teal-200",
  shop: "bg-sky-50 text-sky-700 border-sky-200",
  stall: "bg-amber-50 text-amber-700 border-amber-200",
  unit: "bg-indigo-50 text-indigo-700 border-indigo-200",
  online: "bg-violet-50 text-violet-700 border-violet-200",
  in_house: "bg-sky-50 text-sky-700 border-sky-200",
  job_work: "bg-indigo-50 text-indigo-700 border-indigo-200",

  // ── Generic ──
  active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  inactive: "bg-gray-100 text-gray-500 border-gray-200",
  retired: "bg-gray-100 text-gray-500 border-gray-200",
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  open: "bg-red-50 text-red-600 border-red-200",
  overdue: "bg-red-50 text-red-600 border-red-200",
  advance_due: "bg-amber-50 text-amber-700 border-amber-200",
  low: "bg-red-50 text-red-600 border-red-200",
  processed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  duplicate: "bg-gray-100 text-gray-500 border-gray-200",
  normal: "bg-gray-100 text-gray-600 border-gray-200",
  high: "bg-amber-50 text-amber-700 border-amber-200",
  urgent: "bg-red-50 text-red-600 border-red-200",

  // ── Meeting 2 modules ──
  planned: "bg-blue-50 text-blue-700 border-blue-200",
  cut: "bg-emerald-50 text-emerald-700 border-emerald-200",
  usable: "bg-teal-50 text-teal-700 border-teal-200",
  scrap: "bg-gray-100 text-gray-600 border-gray-200",
  in_stock: "bg-emerald-50 text-emerald-700 border-emerald-200",
  consumed: "bg-gray-100 text-gray-500 border-gray-200",
  at_unit: "bg-indigo-50 text-indigo-700 border-indigo-200",
  cutting: "bg-sky-50 text-sky-700 border-sky-200",
  stitching: "bg-indigo-50 text-indigo-700 border-indigo-200",
  finishing: "bg-violet-50 text-violet-700 border-violet-200",
  qc: "bg-amber-50 text-amber-700 border-amber-200",
  qc_passed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  checked: "bg-emerald-100 text-emerald-800 border-emerald-300",
  printed: "bg-sky-50 text-sky-700 border-sky-200",
  attached: "bg-indigo-50 text-indigo-700 border-indigo-200",
  opened: "bg-gray-100 text-gray-600 border-gray-200",
  short: "bg-red-50 text-red-600 border-red-200",
  barcoded: "bg-emerald-50 text-emerald-700 border-emerald-200",
  to_barcode: "bg-amber-50 text-amber-700 border-amber-200",
  not_needed: "bg-gray-100 text-gray-500 border-gray-200",
  expired: "bg-gray-100 text-gray-500 border-gray-200",
  upcoming: "bg-sky-50 text-sky-700 border-sky-200",
  closing: "bg-amber-50 text-amber-700 border-amber-200",
  pending_approval: "bg-amber-50 text-amber-700 border-amber-200",
  rejected: "bg-red-50 text-red-600 border-red-200",
  refunded: "bg-violet-50 text-violet-700 border-violet-200",
  applied: "bg-sky-50 text-sky-700 border-sky-200",
  deposit: "bg-emerald-50 text-emerald-700 border-emerald-200",
  refund: "bg-violet-50 text-violet-700 border-violet-200",
  male: "bg-sky-50 text-sky-700 border-sky-200",
  female: "bg-rose-50 text-rose-700 border-rose-200",
  student: "bg-indigo-50 text-indigo-700 border-indigo-200",
  walk_in: "bg-gray-100 text-gray-600 border-gray-200",
  done: "bg-sky-50 text-sky-700 border-sky-200",
  verified: "bg-emerald-50 text-emerald-700 border-emerald-200",
  missed: "bg-red-50 text-red-600 border-red-200",
  not_done: "bg-amber-50 text-amber-700 border-amber-200",
  new: "bg-blue-50 text-blue-700 border-blue-200",
  contacted: "bg-sky-50 text-sky-700 border-sky-200",
  visited: "bg-indigo-50 text-indigo-700 border-indigo-200",
  quoted: "bg-violet-50 text-violet-700 border-violet-200",
  negotiation: "bg-amber-50 text-amber-700 border-amber-200",
  won: "bg-emerald-100 text-emerald-800 border-emerald-300",
  lost: "bg-gray-100 text-gray-500 border-gray-200",
  sent: "bg-sky-50 text-sky-700 border-sky-200",
  declined: "bg-red-50 text-red-600 border-red-200",
  idea: "bg-gray-100 text-gray-600 border-gray-200",
  sampling: "bg-sky-50 text-sky-700 border-sky-200",
  sample_approved: "bg-indigo-50 text-indigo-700 border-indigo-200",
  catalogued: "bg-violet-50 text-violet-700 border-violet-200",
  bulk_inquiry: "bg-amber-50 text-amber-700 border-amber-200",
  in_production: "bg-emerald-50 text-emerald-700 border-emerald-200",
  dropped: "bg-gray-100 text-gray-500 border-gray-200",
  essential: "bg-amber-50 text-amber-700 border-amber-200",
  set: "bg-violet-50 text-violet-700 border-violet-200",
  package: "bg-teal-50 text-teal-700 border-teal-200",
  manufactured: "bg-sky-50 text-sky-700 border-sky-200",
  purchased: "bg-amber-50 text-amber-700 border-amber-200",
  both: "bg-indigo-50 text-indigo-700 border-indigo-200",
  basic: "bg-gray-100 text-gray-600 border-gray-200",
  standard: "bg-sky-50 text-sky-700 border-sky-200",
  premium: "bg-amber-50 text-amber-800 border-amber-300",
  queued: "bg-sky-50 text-sky-700 border-sky-200",
  skipped: "bg-gray-100 text-gray-500 border-gray-200",
  advance: "bg-emerald-50 text-emerald-700 border-emerald-200",
  exchange: "bg-violet-50 text-violet-700 border-violet-200",
  // ERP standard
  submitted: "bg-blue-50 text-blue-700 border-blue-200",
  converted: "bg-emerald-50 text-emerald-700 border-emerald-200",
  part_converted: "bg-amber-50 text-amber-700 border-amber-200",
  awarded: "bg-emerald-50 text-emerald-700 border-emerald-200",
  credited: "bg-emerald-50 text-emerald-700 border-emerald-200",
  adjusted: "bg-emerald-50 text-emerald-700 border-emerald-200",
  part_adjusted: "bg-amber-50 text-amber-700 border-amber-200",
  counting: "bg-sky-50 text-sky-700 border-sky-200",
  in_review: "bg-amber-50 text-amber-700 border-amber-200",
  recount: "bg-orange-50 text-orange-700 border-orange-200",
  redeemed: "bg-slate-100 text-slate-600 border-slate-200",
  deposited: "bg-sky-50 text-sky-700 border-sky-200",
  cleared: "bg-emerald-50 text-emerald-700 border-emerald-200",
  bounced: "bg-red-50 text-red-600 border-red-200",
  issued: "bg-blue-50 text-blue-700 border-blue-200",
  present: "bg-emerald-50 text-emerald-700 border-emerald-200",
  absent: "bg-red-50 text-red-600 border-red-200",
  half_day: "bg-amber-50 text-amber-700 border-amber-200",
  on_leave: "bg-violet-50 text-violet-700 border-violet-200",
  holiday: "bg-slate-100 text-slate-600 border-slate-200",
  week_off: "bg-slate-100 text-slate-600 border-slate-200",
  late: "bg-orange-50 text-orange-700 border-orange-200",
  finalised: "bg-indigo-50 text-indigo-700 border-indigo-200",
  credit_hold: "bg-red-50 text-red-600 border-red-200",
  rework: "bg-orange-50 text-orange-700 border-orange-200",
  seconds: "bg-amber-50 text-amber-700 border-amber-200",
  goods: "bg-sky-50 text-sky-700 border-sky-200",
  service: "bg-indigo-50 text-indigo-700 border-indigo-200",
  expense: "bg-amber-50 text-amber-700 border-amber-200",
  contra: "bg-slate-100 text-slate-600 border-slate-200",
  on_account: "bg-indigo-50 text-indigo-700 border-indigo-200",
  voucher: "bg-violet-50 text-violet-700 border-violet-200",
  // Phase 5 CRM, Sample Kits & Campaigns
  meeting_planned: "bg-indigo-50 text-indigo-700 border-indigo-200",
  samples_presented: "bg-violet-50 text-violet-700 border-violet-200",
  quotation: "bg-purple-50 text-purple-700 border-purple-200",
  interested: "bg-amber-50 text-amber-700 border-amber-200",
  out: "bg-amber-50 text-amber-700 border-amber-200",
  liked: "bg-emerald-50 text-emerald-700 border-emerald-200",
  changes_requested: "bg-amber-50 text-amber-700 border-amber-200",
  sending: "bg-blue-50 text-blue-700 border-blue-200",
  skipped_no_consent: "bg-gray-100 text-gray-500 border-gray-200",
  skipped_duplicate: "bg-slate-100 text-slate-500 border-slate-200",
  kept_by_school: "bg-amber-50 text-amber-700 border-amber-200",
  sample_kept: "bg-amber-50 text-amber-700 border-amber-200",
  sample_write_off: "bg-red-50 text-red-600 border-red-200",
  samples: "bg-violet-50 text-violet-700 border-violet-200",
  eligible: "bg-emerald-50 text-emerald-700 border-emerald-200",
};

const FALLBACK = "bg-muted text-muted-foreground border-border";

interface StatusBadgeProps {
  value: string | null | undefined;
  /** Override the text (the colour still follows `value`). */
  label?: string;
  styleMap?: Record<string, string>;
  className?: string;
}

export function StatusBadge({ value, label, styleMap = STATUS_STYLES, className }: StatusBadgeProps) {
  const key = value ?? "";
  return (
    <Badge data-list-status="" variant="outline" className={cn("border whitespace-nowrap", styleMap[key] ?? FALLBACK, className)}>
      {label ?? statusLabel(key)}
    </Badge>
  );
}

export default StatusBadge;
