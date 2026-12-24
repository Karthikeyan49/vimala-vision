import type { NextStep } from "@/components/erp/NextStepBanner";
import { formatDate, inr } from "@/lib/format";
import { qty } from "@/lib/units";

/*
 * What each document waits for now, in the order the work really happens:
 *   ask → order → receive → bill → pay        (buying)
 *   order → reserve / make / buy → send → collect the money   (selling)
 *   send → receive                              (moving)
 * The page shows it under the title (NextStepBanner) and gives the button for `action`. Work cards and school job
 * cards have theirs in pages/production/manufacturingSteps.ts. Only what the document itself says is used here.
 */

const EPS = 0.0005;
const sum = <T,>(rows: T[], of: (r: T) => number) => rows.reduce((s, r) => s + of(r), 0);
/** "120 pcs", or a plain number when metres and pieces are mixed. */
const amount = (n: number, uoms: (string | null | undefined)[]) => {
  const u = [...new Set(uoms.filter(Boolean))];
  return u.length === 1 ? qty(n, u[0]!) : `${Math.round(n * 1000) / 1000}`;
};

export function reqNextStep(r: { status: string; lines: { pending_qty: number; uom: string }[]; pos: { po_no: string; status: string }[] }): NextStep {
  if (r.status === "draft") return { title: "Send this request for approval", detail: "Nobody can order it before that.", action: "submit" };
  if (r.status === "rejected") return { title: "Change it and send it again", detail: "It was not approved. The reason is below.", action: "submit" };
  if (r.status === "pending_approval") return { title: "Approve this request", detail: "After approval it can be ordered from a supplier or sent from another location.", action: "approve" };
  const left = r.lines.filter((l) => l.pending_qty > EPS);
  if (["approved", "part_converted"].includes(r.status) && left.length) {
    return { title: `Order ${amount(sum(left, (l) => l.pending_qty), left.map((l) => l.uom))} from a supplier`, detail: "The items and quantities are carried to the purchase order. You only choose the supplier and check the rate.", action: "po" };
  }
  const draft = r.pos.find((p) => p.status === "draft");
  if (draft) return { title: `Place ${draft.po_no}`, detail: "The purchase order is made but not sent to the supplier yet.", action: "open_po" };
  if (r.status === "cancelled") return { title: "Request cancelled", detail: "Nothing more to do.", action: null, done: true };
  return { title: "Everything asked for is ordered or closed", detail: "Follow the goods on the purchase orders below.", action: null, done: true };
}

export function poNextStep(po: {
  status: string; supplier_name: string; location_name: string; expected_date: string; overdue?: boolean; total: number;
  lines: { uom: string; balance_qty: number; still_due_qty?: number | null }[];
}, more: { unbilledReceipt?: string | null; toPay: number }): NextStep {
  if (po.status === "draft") return { title: `Place this order with ${po.supplier_name}`, detail: `It is a draft of ${inr(po.total)}. The supplier does not have it yet.`, action: "place" };
  if (po.status === "pending_approval") return { title: "Approve this order", detail: `${inr(po.total)} waits for approval before it goes to ${po.supplier_name}.`, action: "approve" };
  if (po.status === "cancelled") return { title: "Order cancelled", detail: "Nothing more to do.", action: null, done: true };
  // The bill of goods already here comes before the goods still to come: it is on the desk today.
  if (more.unbilledReceipt) return { title: `Enter the supplier's bill for ${more.unbilledReceipt}`, detail: "The goods are in. The receipt, supplier and due date are filled in for you.", action: "bill" };
  if (["ordered", "part_received"].includes(po.status)) {
    const due = po.lines.filter((l) => (l.still_due_qty ?? l.balance_qty) > EPS);
    return { title: `Receive ${amount(sum(due, (l) => l.still_due_qty ?? l.balance_qty), due.map((l) => l.uom))} at ${po.location_name}`,
      detail: po.overdue ? `Expected on ${formatDate(po.expected_date)}, so it is late. Call the supplier, or receive the goods when they come.` : `Expected on ${formatDate(po.expected_date)}. Press Receive when the goods come.`, action: "receive" };
  }
  if (more.toPay > 0.5) return { title: `Pay ${po.supplier_name} ${inr(more.toPay)}`, detail: "The goods are in and the bill is entered.", action: "pay" };
  return { title: "This order is finished", detail: "Goods received, bill entered and paid.", action: null, done: true };
}

export function grnNextStep(g: {
  status: string; bills: { id: number; bill_no: string; total: number; paid: number }[]; billable_value?: number;
  lines: { qc_status: string }[]; po_no: string | null;
}, more: { labelsLeft: boolean }): NextStep {
  if (g.status === "cancelled") return { title: "Receipt cancelled", detail: "Its stock was taken out again.", action: null, done: true };
  const qc = g.lines.filter((l) => l.qc_status === "pending").length;
  if (qc) return { title: "Finish the quality check", detail: `${qc} line${qc === 1 ? " is" : "s are"} not in stock until checked.`, action: "qc" };
  if (more.labelsLeft) return { title: "Print the labels for these goods", detail: "They are in stock. Put a label on each piece before it goes to a shop.", action: "labels" };
  if (!g.bills.length && (g.billable_value ?? 0) > 0.004) return { title: "Enter the supplier's bill", detail: `The bill should come to ${inr(g.billable_value ?? 0)} before GST. The rest is filled in for you.`, action: "bill" };
  const open = g.bills.find((b) => b.total - b.paid > 0.5);
  if (open) return { title: `Pay bill ${open.bill_no}: ${inr(open.total - open.paid)}`, detail: "The goods are in and the bill is entered.", action: "open_bill" };
  return { title: "This receipt is finished", detail: "The goods are in stock.", action: null, done: true };
}

export function transferNextStep(t: {
  status: string; from_name: string; to_name: string; approval?: { status: string } | null;
  lines: { requested_qty: number; dispatched_qty: number; received_qty: number; uom: string }[];
}): NextStep {
  if (t.status === "cancelled") return { title: "Transfer cancelled", detail: "No stock moved.", action: null, done: true };
  if (t.approval?.status === "pending_approval") return { title: "Waiting for approval", detail: "It can be sent once an approver agrees.", action: null };
  const uoms = t.lines.map((l) => l.uom);
  if (["requested", "approved"].includes(t.status)) return { title: `Send ${amount(sum(t.lines, (l) => l.requested_qty - l.dispatched_qty), uoms)} from ${t.from_name}`, detail: `Press Dispatch when the goods leave. ${t.to_name} gets the stock only when they receive it.`, action: "dispatch" };
  if (["dispatched", "part_received"].includes(t.status)) return { title: `Receive ${amount(sum(t.lines, (l) => Math.max(0, l.dispatched_qty - l.received_qty)), uoms)} at ${t.to_name}`, detail: "Count what really came. Anything missing stays “in transit” until it is settled.", action: "receive" };
  return { title: `The goods are at ${t.to_name}`, detail: "They can be sold or used there now.", action: null, done: true };
}

export function soNextStep(so: {
  status: string; customer_name: string; required_date: string; collect_location_id: number | null; collect_location_name: string | null;
  lines: { uom: string; reserved_qty: number; dispatched_qty: number; short_qty: number; free_now: number }[];
  tracking: { fulfilment: string; pending_qty: number; reserved_qty: number; po_qty: number; wo_planned: number; wo_good: number }[];
  progress: { with: string[] };
  dispatches?: { dispatch_no: string; status: string }[];
}, balance: number): NextStep {
  if (so.status === "cancelled") return { title: "Order cancelled", detail: "Its stock is free again.", action: null, done: true };
  if (so.status === "draft") return { title: "Confirm this order", detail: `Check it with ${so.customer_name}. Confirming keeps free stock aside for them.`, action: "confirm" };
  if (so.status === "credit_hold") return { title: "On hold: the customer is over the credit limit", detail: "Collect a payment or get the hold approved, then check the credit again.", action: "credit" };
  if (so.status === "pending_approval") return { title: "Waiting for approval", detail: "Stock is kept aside after a supervisor approves.", action: null };
  const uoms = so.lines.map((l) => l.uom);
  const ready = sum(so.lines, (l) => l.reserved_qty);
  const short = sum(so.lines, (l) => l.short_qty);
  if (!["dispatched", "delivered"].includes(so.status)) {
    const free = sum(so.lines, (l) => Math.min(l.short_qty, Math.max(0, l.free_now)));
    if (free > EPS) return { title: `Keep ${amount(free, uoms)} aside for this order`, detail: "The stock is free now. Reserve it before someone else sells it.", action: "reserve" };
    // All of it is ready, or part of it is and nothing more has to be started: hand that over.
    if (ready > EPS && short <= EPS) {
      return so.collect_location_id
        ? { title: `Prepare ${amount(ready, uoms)} for collection at ${so.collect_location_name ?? "the shop"}`, detail: "Move the pieces on to packed and to the collection point. The customer takes them there.", action: "move_on" }
        : { title: `Send ${amount(ready, uoms)} to ${so.customer_name}`, detail: `All of it is in stock. Needed by ${formatDate(so.required_date)}. The invoice is made with the dispatch.`, action: "dispatch" };
    }
    const lacking = so.tracking.map((l) => ({ how: l.fulfilment, left: l.pending_qty - l.reserved_qty - l.po_qty - Math.max(0, l.wo_planned - l.wo_good) })).filter((l) => l.left > EPS);
    const make = sum(lacking.filter((l) => l.how === "make" || l.how === "buy_process"), (l) => l.left);
    const buy = sum(lacking.filter((l) => l.how === "buy"), (l) => l.left);
    const also = ready > EPS ? ` ${amount(ready, uoms)} in stock can be sent now.` : "";
    if (short > EPS && buy > EPS && buy >= make) return { title: `Buy ${amount(buy, uoms)} that are missing`, detail: `The items and quantities are carried to the purchase order.${also}`, action: "buy" };
    if (short > EPS && make > EPS) return { title: `Make ${amount(make, uoms)} that are missing`, detail: `The garment, sizes and quantities are carried to the work card.${also}`, action: "make" };
    if (short > EPS) return { title: `Waiting for ${amount(short, uoms)}`, detail: `${so.progress.with.length ? `With ${so.progress.with.join(", ")}.` : "It is being made or bought."}${also}`, action: ready > EPS ? "dispatch" : null };
  }
  if (balance > 0.5) return { title: `Collect ${inr(balance)} from ${so.customer_name}`, detail: "The goods are sent.", action: "pay" };
  const packed = so.dispatches?.find((d) => d.status === "packed");
  if (packed) return { title: `Send the parcel ${packed.dispatch_no}`, detail: "It is packed and has not left yet.", action: "parcel" };
  return { title: "This order is finished", detail: "Sent and paid.", action: null, done: true };
}

export function dispatchNextStep(d: { status: string; check_status: string; ship_to: string | null; customer_name: string; school_name: string | null; so_no: string; replacements?: { dispatch_no: string; status: string }[] }): NextStep {
  const who = d.school_name ?? d.customer_name;
  if (d.status === "cancelled") return { title: "Dispatch cancelled", detail: "The stock is back.", action: null, done: true };
  if (d.check_status === "short") return { title: "Settle the shortage", detail: `${who} got less than we sent. Say what happens with the missing pieces.`, action: "shortage" };
  if (d.status === "packed") return { title: "Send the parcel", detail: "Press Mark shipped when it leaves, with the vehicle or courier.", action: "ship" };
  if (d.status === "in_transit") return { title: `Has it reached ${who}?`, detail: "Mark it delivered when they have it.", action: "deliver" };
  if (d.check_status === "not_checked") return { title: `Count the goods at ${who}`, detail: "Write what really arrived, so a shortage is found the same day.", action: "check" };
  const again = d.replacements?.find((r) => ["packed", "in_transit"].includes(r.status));
  if (again) return again.status === "packed"
    ? { title: `Send the missing pieces: ${again.dispatch_no}`, detail: "They are packed, at no charge. Mark that parcel shipped when it leaves.", action: "replacement" }
    : { title: `The missing pieces are on the way: ${again.dispatch_no}`, detail: `Mark that parcel delivered when ${who} has it.`, action: "replacement" };
  return { title: "Delivered and checked", detail: `Any money still due is on order ${d.so_no}.`, action: null, done: true };
}
