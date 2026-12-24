import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CalendarDays, ExternalLink, Hash, IndianRupee, UserRound, Wallet } from "lucide-react";
import { toast } from "sonner";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { DetailTimeline, type TimelineItem } from "@/components/DetailTimeline";
import { InlineField } from "@/components/InlineField";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { rechargeApi } from "@/lib/api/mptv/recharges";
import { dash, formatDate, formatDateTime, formatPeriod, humanise, inr, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Recharge } from "@/types/mptv/recharges";

/**
 * Recharge detail — req.md §8.
 *
 * A payment is small enough to fit in a table row, which is exactly why the
 * things that matter about it never made it there: which cycle it covers, what
 * reference it was banked under, and what anybody wrote on it at the time. All
 * of that is captured on the form and then only ever seen again by reopening
 * the form. It lives here instead.
 */
/**
 * "2025-05" + 16 → "2026-09". Date arithmetic, not string arithmetic, so
 * December rolls the year instead of producing month 13.
 */
function addMonths(period: string, n: number): string {
  const [year, month] = (period ?? "").split("-").map(Number);
  if (!year || !month) return period;
  const at = new Date(year, month - 1 + n, 1);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`;
}

export default function RechargeDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [recharge, setRecharge] = useState<Recharge | null>(null);
  const [loading, setLoading]   = useState(true);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    rechargeApi.get(id)
      .then((res) => setRecharge(res.data))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Recharge not found");
        navigate("/recharges");
      })
      .finally(() => setLoading(false));
  }, [id, navigate]);

  if (loading) return <PageLoadingSkeleton />;
  if (!recharge) return null;

  const paid = recharge.status === "paid";

  const timeline: TimelineItem[] = [
    {
      label: "Recharge raised",
      at: recharge.created_at,
      tone: "done",
      description: `${formatPeriod(recharge.period_month)} · ${inr(recharge.amount)} expected`,
    },
    {
      label: "Cycle opens",
      at: recharge.period_start,
      tone: recharge.period_start ? "done" : "pending",
      description: recharge.period_start
        ? null
        : "This row predates cycle dates being stored — only the billing month is known",
    },
    {
      label: "Payment due",
      at: recharge.period_due,
      tone: paid ? "done" : "warn",
    },
    {
      label: paid ? "Paid" : "Not yet paid",
      at: recharge.paid_on,
      tone: paid ? "done" : "pending",
      description: paid
        ? `${inr(recharge.amount)} by ${humanise(recharge.method)}${recharge.reference_no ? ` · ref ${recharge.reference_no}` : ""}`
        : "No payment recorded against this cycle",
    },
  ];

  if (recharge.updated_at && recharge.updated_at !== recharge.created_at) {
    timeline.push({
      label: "Record last changed",
      at: recharge.updated_at,
      tone: "done",
    });
  }

  /*
   * How many cycles this one payment settles, and the last of them.
   *
   * Coverage is a single run: the billing month plus (months_covered - 1)
   * further months. Old rows written before migration 184 have no value and
   * mean one cycle, which is what they were recorded as.
   */
  const months = Math.max(1, recharge.months_covered || 1);
  const coversThrough = formatPeriod(addMonths(recharge.period_month, months - 1));

  return (
    <RecordDetailPage>
      {/* A recharge is a sum of money against one customer for one month. Who,
          how it was paid, under what reference, and by when — the four things
          asked when a payment is queried. */}
      <RecordProfileHeader
        backTo="/recharges"
        backLabel="Recharge"
        crumb={`Recharge ${recharge.id}`}
        icon={IndianRupee}
        eyebrow={recharge.reference_no || undefined}
        status={
          <Badge className={cn("border capitalize", statusClass(recharge.status))}>
            {humanise(recharge.status)}
          </Badge>
        }
        title={inr(recharge.amount)}
        subtitle={
          <>
            <UserRound className="h-3.5 w-3.5" aria-hidden />
            <span>{dash(recharge.customer_name)}</span>
            <span aria-hidden>·</span>
            <span>{formatPeriod(recharge.period_month)}</span>
          </>
        }
        facts={[
          { icon: UserRound, label: "Customer", value: recharge.customer_name ?? "" },
          { icon: Wallet, label: "Method", value: humanise(recharge.method) },
          { icon: Hash, label: "Reference no", value: recharge.reference_no ?? "" },
          {
            icon: CalendarDays, label: "Paid on",
            value: recharge.paid_on ? formatDate(recharge.paid_on) : "",
          },
        ]}
        actions={
          recharge.customer_id ? (
            <Button size="sm" variant="outline" onClick={() => navigate(`/customers/${recharge.customer_id}`)}>
              <ExternalLink className="h-4 w-4" /> Open customer
            </Button>
          ) : undefined
        }
      />

      {/* One column, not two.
          The Cycle timeline card that filled the right-hand third has gone: it
          restated, as four dots, the same four dates already printed as labelled
          fields on the left — raised, opens, due, paid. Two readings of one set
          of facts, side by side, with the smaller one taking a third of the
          page. Dropping the card and the column it sat in gives the fields the
          full width instead of leaving a hole where it was. */}
      <div className="grid grid-cols-1 gap-6">
        <div className="space-y-6">
          <SectionCard title="Payment">
            <DetailFieldGrid>
              <InlineField label="Amount"       display={inr(recharge.amount)} />
              <InlineField label="Status"       display={humanise(recharge.status)} />
              <InlineField label="Method"       display={humanise(recharge.method)} />
              <InlineField label="Reference no" value={recharge.reference_no} />
              <InlineField label="Paid on"      display={recharge.paid_on ? formatDate(recharge.paid_on) : "Not paid"} />
              <InlineField label="Raised"       display={formatDateTime(recharge.created_at)} />
            </DetailFieldGrid>
          </SectionCard>

          <SectionCard
            title="Billing cycle"
            subtitle={months > 1
              ? `One payment settling ${months} cycles — ${formatPeriod(recharge.period_month)} through ${coversThrough}`
              : "A rolling-30 customer can have two cycles inside one calendar month"}
          >
            <DetailFieldGrid>
              <InlineField label="Billing month" display={formatPeriod(recharge.period_month)} />
              <InlineField label="Cycle starts"  display={formatDate(recharge.period_start)} />
              <InlineField label="Cycle due"     display={formatDate(recharge.period_due)} />
              {/* What this payment actually bought.
                  The page showed the month it was FILED AGAINST and stopped, so
                  a ₹5,100 payment clearing seventeen months and a ₹300 payment
                  clearing one were the same record on screen — and the seventeen
                  months it settled were readable nowhere in the system. */}
              <InlineField
                label="Months covered"
                display={`${months} ${months === 1 ? "month" : "months"}`}
              />
              <InlineField label="Covers through" display={coversThrough} />
            </DetailFieldGrid>
          </SectionCard>

          <SectionCard title="Customer">
            <DetailFieldGrid>
              <InlineField label="Name"  value={recharge.customer_name} />
              {/* Both, and labelled as the Customer record labels them. This
                  said "Code" and showed the generated id, so the code the
                  customer actually quotes was on no billing screen at all. */}
              <InlineField label="Code"        value={recharge.customer_manual_code} />
              <InlineField label="Customer ID" value={recharge.customer_code} />
              <InlineField label="Phone"       value={recharge.customer_phone} />
            </DetailFieldGrid>
          </SectionCard>

          {recharge.notes && (
            <SectionCard title="Notes">
              <p className="text-sm text-card-foreground whitespace-pre-line">{recharge.notes}</p>
            </SectionCard>
          )}
        </div>

      </div>
    </RecordDetailPage>
  );
}
