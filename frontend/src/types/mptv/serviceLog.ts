// ── v2 §10.4 — day-wise / month-wise service report ─────────────────────────

export interface ServiceLogRow {
  period: string;
  tickets_raised: number;
  tickets_solved: number;
  in_person: number;
  remote: number;
  self_assigned: number;
  escalated: number;
  customers_served: number;
  avg_resolution_minutes: number | null;
}

export interface ServiceLog {
  granularity: "day" | "month";
  from: string;
  to: string;
  rows: ServiceLogRow[];
  by_customer: Array<{
    customer_id: number;
    customer_name: string | null;
    customer_code: string | null;
    tickets_raised: number;
    tickets_solved: number;
    last_ticket_at: string;
  }>;
}
