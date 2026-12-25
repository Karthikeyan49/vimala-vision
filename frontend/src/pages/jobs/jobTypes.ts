import type { ServiceName } from "@/lib/service";
import type { HistoryLine } from "@/types/vv";

export type JobKind = "new" | "shifting";
export type JobStatus = "application" | "allotted" | "materials" | "installed" | "moved" | "active" | "cancelled";
export interface Job {
  id: number; job_no: string; kind: JobKind; status: JobStatus; service: ServiceName; customer_id: number; customer_name: string; customer_phone: string; customer_phone2: string; customer_code: string;
  connection_id: number; user_ref: string | null; plan_id: number | null; plan_name: string; amount: number; months: number; plan_start: string | null; plan_end: string | null; staff: { id: number; name: string; phone: string }[]; visit_on: string | null; offer: string;
  old_address: string | null; address: string | null; hub_id: number | null; hub_name: string | null; latitude: number | null; longitude: number | null; reused: string[]; power_level: string; make: string; mac: string; technology: string; note: string; current_make: string; current_mac: string;
  allotted_at: string | null; materials_at: string | null; installed_at: string | null; active_at: string | null; cancelled_at: string | null; cancel_reason: string; created_at: string;
}
export interface JobDetail extends Job {
  advance: number; bills: { id: number; receipt_no: string; amount: number; method: string; collected_on: string }[];
  materials: { id: number; name: string; qty: string; uom: string; status: string; mac: string | null; by_name: string | null }[]; indents: { id: number; indent_no: string; status: string; items: string | null; created_at: string }[]; history: HistoryLine[];
}

/** The two pages over the same steps. */
type JobDef = { url: string; api: string; title: string; one: string; module: string; steps: [JobStatus, string][] };
export const JOB: Record<JobKind, JobDef> = {
  new: { url: "/new-connections", api: "/admin/new-connections", title: "New connections", one: "New connection", module: "new_connections", steps: [["application", "Application"], ["allotted", "Allotted"], ["materials", "Materials issued"], ["installed", "Installed"], ["active", "Active"]] },
  shifting: { url: "/shifting", api: "/admin/shifting", title: "Shifting", one: "Shifting", module: "shifting", steps: [["application", "Requested"], ["allotted", "Allotted"], ["materials", "Materials issued"], ["moved", "Moved"]] },
};
export const stepWord = (kind: JobKind, status: JobStatus) => (status === "cancelled" ? "Cancelled" : JOB[kind].steps.find(([k]) => k === status)?.[1] ?? status);
