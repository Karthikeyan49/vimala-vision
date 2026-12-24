import { useParams, useSearchParams } from "react-router-dom";
import { PrintLayout } from "@/components/PrintLayout";
import { useBusinessProfile } from "@/hooks/useBusinessProfile";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { amountInWords } from "@/lib/amountInWords";
import { formatDate, inr } from "@/lib/format";
import type { DocBusiness } from "@/pages/sales/TaxDocument";

export interface Slip {
  id: number; run_no: string; month: string; month_label: string; staff_name: string; staff_code: string; designation: string | null; location_name: string | null; joining_date?: string | null;
  salary_type: "monthly" | "daily" | "piece_rate"; piece_wages?: number; piece_count?: number; pay_cycle?: "monthly" | "weekly"; employer_pf?: number; employer_esi?: number; monthly_salary: number; daily_rate: number; days_in_month: number; present: number; half_days: number; paid_leave: number; holidays: number; week_offs: number; absent: number; lop_days: number; paid_days: number;
  gross_earned: number; commission: number; overtime_minutes: number; overtime_amount: number; other_earnings: number; advance_recovery: number; pf_pct: number; pf: number; esi_pct: number; esi: number; other_deductions: number; net_pay: number;
  total_earnings: number; total_deductions: number; advance_balance: number; paid: boolean; paid_at: string | null; paid_via: string | null; account_name: string | null; bank_name: string | null; bank_account: string | null; notes: string | null;
}

/** One salary slip on half an A4 page. Used by the print page and the Staff app (Me → payslips). */
export function SlipView({ s, business }: { s: Slip; business?: Partial<DocBusiness> | null }) {
  const logo = useBusinessProfile()?.logo;
  const row = (label: string, v: number, show = true) => (show ? <div className="flex justify-between gap-3"><span>{label}</span><span className="tabular-nums">{inr(v)}</span></div> : null);
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-start justify-between border-b-2 border-foreground pb-2">
        <div className="flex min-w-0 items-start gap-3">
          {logo && <img src={logo} alt="" className="h-12 w-12 shrink-0 object-contain" />}
          <div className="min-w-0"><p className="text-lg font-bold">{business?.name ?? "RV Clothing"}</p><p className="whitespace-pre-line text-xs">{business?.address}</p>{business?.gstin && <p className="text-xs">GSTIN {business.gstin}</p>}</div>
        </div>
        <div className="text-right"><p className="font-bold uppercase">{s.pay_cycle === "weekly" ? "Wage slip" : "Salary slip"}</p><p className="text-xs">{s.pay_cycle === "weekly" ? "Weekly wages · " : ""}{s.month_label}</p><p className="text-xs">{s.run_no}</p></div>
      </div>
      <div className="grid grid-cols-2 gap-x-6 gap-y-0.5 text-xs">
        <p><span className="text-muted-foreground">Name </span><strong>{s.staff_name}</strong> ({s.staff_code})</p>
        <p><span className="text-muted-foreground">Designation </span>{s.designation ?? "—"}</p>
        <p><span className="text-muted-foreground">Works at </span>{s.location_name ?? "—"}</p>
        <p><span className="text-muted-foreground">Pay </span>{s.salary_type === "monthly" ? `${inr(s.monthly_salary)} a month` : s.salary_type === "piece_rate" ? "Piece rate (stage wages)" : `${inr(s.daily_rate)} a day`}</p>
        <p><span className="text-muted-foreground">Paid days </span><strong>{s.paid_days}</strong> of {s.days_in_month}</p>
        <p><span className="text-muted-foreground">Bank </span>{s.bank_account ? `${s.bank_name ?? ""} ${s.bank_account}` : "—"}</p>
      </div>
      <p className="text-[11px] text-muted-foreground">Present {s.present} · half days {s.half_days} · paid leave {s.paid_leave} · holidays {s.holidays} · weekly offs {s.week_offs} · absent {s.absent} · unpaid days {s.lop_days}{s.overtime_minutes ? ` · overtime ${Math.round(s.overtime_minutes / 6) / 10} h` : ""}</p>
      <div className="grid grid-cols-2 gap-4 text-xs">
        <div className="space-y-0.5 rounded border p-2">
          <p className="font-semibold uppercase text-muted-foreground">Earnings</p>
          {row("Salary earned", s.gross_earned, s.salary_type !== "piece_rate" || s.gross_earned > 0)}{row(`Piece wages${s.piece_count ? ` (${s.piece_count} pcs)` : ""}`, s.piece_wages ?? 0, (s.piece_wages ?? 0) > 0)}{row("Commission", s.commission, s.commission > 0)}{row("Overtime", s.overtime_amount, s.overtime_amount > 0)}{row("Other earnings", s.other_earnings, s.other_earnings > 0)}
          <div className="flex justify-between border-t pt-0.5 font-semibold"><span>Total earnings</span><span className="tabular-nums">{inr(s.total_earnings)}</span></div>
        </div>
        <div className="space-y-0.5 rounded border p-2">
          <p className="font-semibold uppercase text-muted-foreground">Deductions</p>
          {row(`PF${s.pf_pct ? ` (${s.pf_pct}%)` : ""}`, s.pf, s.pf > 0)}{row(`ESI${s.esi_pct ? ` (${s.esi_pct}%)` : ""}`, s.esi, s.esi > 0)}{row("Advance recovery", s.advance_recovery, s.advance_recovery > 0)}{row("Other deductions", s.other_deductions, s.other_deductions > 0)}
          {s.total_deductions === 0 && <p className="text-muted-foreground">None</p>}
          <div className="flex justify-between border-t pt-0.5 font-semibold"><span>Total deductions</span><span className="tabular-nums">{inr(s.total_deductions)}</span></div>
        </div>
      </div>
      <div className="flex items-center justify-between rounded bg-muted px-3 py-2">
        <span className="text-xs">{amountInWords(s.net_pay)}</span><span className="text-lg font-bold tabular-nums">Net pay {inr(s.net_pay)}</span>
      </div>
      <div className="flex justify-between text-[11px] text-muted-foreground">
        <span>{s.paid ? `Paid ${s.paid_at ? formatDate(s.paid_at) : ""} by ${s.paid_via ?? ""}${s.account_name ? ` (${s.account_name})` : ""}` : "Not paid yet"}{s.advance_balance > 0 ? ` · advance still owed ${inr(s.advance_balance)}` : ""}</span>
        {s.notes && <span>{s.notes}</span>}
      </div>
      <p className="pt-4 text-right text-xs">For {business?.name ?? "RV Clothing"} — {business?.signatory ?? "authorised signatory"}</p>
    </div>
  );
}

/** /print/salary-slips/:lineId — one slip; /print/salary-slips?run=ID — every slip of a payroll, two to a page. */
export default function SalarySlipPrint() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const run = params.get("run");
  const { data, loading, error } = useLoad(
    () => (run ? api.get<{ run_no: string; month: string; slips: Slip[]; business: DocBusiness }>(`/payroll/runs/${run}/slips`) : api.get<Slip & { business: DocBusiness }>(`/payroll/lines/${id}/slip`).then((r) => ({ data: { run_no: r.data.run_no, month: r.data.month, slips: [r.data], business: r.data.business } }))),
    [id, run],
  );
  const slips = data?.slips ?? [];
  return (
    <PrintLayout title={slips.length === 1 ? `Salary slip · ${slips[0].staff_name}` : `Salary slips · ${data?.run_no ?? ""}`} backTo="/teams/payroll" loading={loading} error={error}>
      {slips.map((s, i) => (
        <div key={s.id} className={i % 2 === 0 && i < slips.length - 1 ? "mb-8 border-b border-dashed pb-8" : i < slips.length - 1 ? "mb-8" : undefined}
          style={i % 2 === 1 && i < slips.length - 1 ? { breakAfter: "page", pageBreakAfter: "always" } : undefined}>
          <SlipView s={s} business={data?.business} />
        </div>
      ))}
    </PrintLayout>
  );
}
