/** What the server sends for Vimala Vision's own records. */
import type { ServiceName } from "@/lib/service";

export type ConnectionState = "pending" | "active" | "ending" | "expired" | "inactive" | "no_plan" | "disconnected";

export interface Connection {
  id: number; customer_id: number; service: ServiceName; user_ref: string | null;
  plan_id: number | null; plan_name: string; amount: number; months: number; plan_start: string | null; plan_end: string | null;
  status: "pending" | "active" | "disconnected"; state: ConnectionState;
  address: string | null; hub_id: number | null; hub_name: string | null; latitude: number | null; longitude: number | null;
  technology: string; make: string; mac: string; power_level: string;
  connected_on: string | null; disconnect_on: string | null; disconnected_on: string | null;
}

export interface CustomerRow {
  id: number; customer_code: string; name: string; phone: string; connection_id: number | null; service: ServiceName | null; user_ref: string | null;
  plan_name: string | null; amount: number; plan_end: string | null; connected_on: string | null; address: string | null; hub_name: string | null; has_location: boolean;
  state: ConnectionState | null; connections: number; due: number;
}

export interface Recharge {
  id: number; connection_id: number; service: ServiceName; user_ref: string | null; plan_name: string; months: number; period_start: string; period_end: string;
  amount: number; paid_amount: number; status: "unpaid" | "part" | "paid"; paid_on: string | null; paid_via: string; note: string;
  /** Pay later: recharged first, paid on `pay_on` (`pay_next`: with the next month, when the plan ends). */
  carried: boolean; pay_on: string | null; pay_next: boolean;
  /** Paid already: the day it has to be recharged in the portal, and who did it. */
  portal_due: string | null; portal_done_at: string | null; portal_done_by: string;
}

export interface CustomerItem {
  id: number; direction: "given" | "returned"; reason: string; item_name: string; make: string; mac: string; qty: number; uom: string; is_free: boolean; amount: number; on_date: string; note: string; ticket_id: number | null; staff: string | null;
}

export interface HistoryLine { id: number; note: string; done_by: string; created_at: string; kind?: string; connection_id?: number | null }

export interface CustomerCard {
  id: number; customer_code: string; name: string; phone: string; phone2: string; email: string | null; gstin: string; permanent_address: string | null; locality: string; notes: string | null; created_at: string;
  connections: Connection[]; amount_due: number; months_due: number; free_replacements: number; open_tickets: number;
  recharges: Recharge[]; items: CustomerItem[]; history: HistoryLine[];
  tickets: { id: number; ticket_number: string; kind: TicketKind; title: string; status: string; temp_fix: boolean; created_at: string; resolved_at: string | null; power_reading: string; staff: string | null }[];
}

export type TicketKind = "issue" | "collection" | "recovery" | "office" | "recharge";
export type TicketStatus = "new" | "assigned" | "accepted" | "fixed" | "closed" | "cancelled";

export interface TicketRow {
  id: number; ticket_number: string; kind: TicketKind; title: string; problem: string; note: string | null; status: TicketStatus; urgent: boolean; service: ServiceName | null;
  temp_fix: boolean; temp_reason: string; temp_date: string | null; temp_count: number; temp_late: boolean;
  customer_id: number | null; customer_name: string | null; customer_phone: string | null; customer_phone2: string | null; customer_code: string | null; connection_id: number | null; user_ref: string | null; plan_name: string | null; plan_end: string | null;
  address: string | null; latitude: number | null; longitude: number | null; make: string | null; mac: string | null; technology: string | null; power_level: string | null;
  hub_id: number | null; hub_name: string | null; staff: { id: number; name: string; phone: string }[]; due_on: string | null; found: string; power_reading: string; cancel_reason: string;
  finish_lat: number | null; finish_lng: number | null;
  created_at: string; assigned_at: string | null; accepted_at: string | null; fixed_at: string | null; closed_at: string | null; raised_by: string; waiting_minutes: number;
  /** Recharge now, pay later. No `pay_on`: with next month. */
  recharge: { asked_by: string; plan_id: number | null; plan_name: string; months: number; amount: number; pay_on: string | null } | null;
}

export interface OpenMonth { recharge_id: number | null; service: string; user_ref: string | null; plan_name: string; period_start: string; period_end: string; left: number; amount: number; carried: boolean; pay_on: string | null; pay_next: boolean }

export interface TicketDetail extends TicketRow {
  /** On an open Collection ticket: every unpaid month, with the exact total. */
  to_collect?: { due: number; months: number; lines: OpenMonth[] };
  photos: { id: number; type: "issue" | "power" | "other"; taken_at: string; by: string | null; removed: boolean; this_visit: boolean; size: number }[];
  asked: { id: number; indent_no: string; status: string; items: string | null }[];
  recovery: { id: number; label: string; make: string; mac: string; qty: number; recovered: boolean | null; reason: string; return_id: number | null; return_no: string | null; return_status: string | null }[];
  materials: { id: number; name: string; mac: string | null; qty: number; uom: string; status: string; recorded_at: string; by_name: string | null }[];
  items: { id: number; direction: string; reason: string; item_name: string; make: string; mac: string; qty: number; uom: string }[];
  history: HistoryLine[];
}

export interface Plan { id: number; service: ServiceName; name: string; amount: number; months: number; is_active: boolean; customers: number }
export interface Area { id: number; hub_code: string; name: string; latitude: number | null; longitude: number | null; technician_id: number | null; staff_name: string | null; status: "active" | "inactive"; notes: string | null; customers: number; open_tickets: number; states?: Record<string, number>; services?: Record<string, number> }
