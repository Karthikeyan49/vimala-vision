import { Star } from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { SamplePhotoThumb } from "../AttachmentsPanel";

export interface SampleCriterion {
  key: string;
  label: string;
  needs_value?: boolean;
  placeholder?: string;
}

export interface SampleCheckEntry {
  criterion: string;
  label?: string | null;
  value?: string | null;
  ok: boolean;
}

export interface SampleMarksData {
  id: number;
  sample_no: string;
  round_no?: number;
  status: "requested" | "received" | "approved" | "rejected" | string;
  sample_ref: string | null;
  requested_on?: string | null;
  received_on?: string | null;
  score: number | null;
  checks?: SampleCheckEntry[] | null;
  notes: string | null;
  checked_by_name?: string | null;
  checked_at?: string | null;
  photo_id?: number | null;
  photo_count?: number;
}

function buildLabelMap(criteria?: SampleCriterion[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const c of criteria ?? []) map.set(c.key, c.label);
  return map;
}

function checkLabel(check: SampleCheckEntry, labelMap: Map<string, string>): string {
  return check.label || labelMap.get(check.criterion) || check.criterion;
}

function formatCheckText(check: SampleCheckEntry, labelMap: Map<string, string>): string {
  const label = checkLabel(check, labelMap);
  const val = check.value?.trim();
  return `${check.ok ? "✓" : "✗"} ${label}${val ? ` ${val}` : ""}`;
}

/** Displays sample QC status, star score, per-criterion ✓ / ✗ chips, checker info and notes. */
export function SampleMarks({
  sample,
  criteria,
  size = "full",
}: {
  sample: SampleMarksData;
  criteria?: SampleCriterion[];
  size?: "full" | "compact";
}) {
  const labelMap = buildLabelMap(criteria);
  const checks = sample.checks ?? [];
  const unchecked = sample.status === "requested" || sample.status === "received";

  if (unchecked) {
    if (size === "compact") {
      return (
        <div className="space-y-0.5 pt-0.5 text-[11px]" title={sample.notes ?? undefined}>
          <div className="flex flex-wrap items-center gap-1">
            <span className="font-medium text-muted-foreground">Quality:</span>
            <StatusBadge value={sample.status} />
            <span className="text-muted-foreground">Not checked yet</span>
          </div>
        </div>
      );
    }
    return (
      <div className="space-y-1 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge value={sample.status} />
          <span className="text-muted-foreground">Not checked yet</span>
        </div>
        <p className="text-[11px] text-muted-foreground">
          {sample.sample_no}
          {sample.sample_ref ? ` · ${sample.sample_ref}` : ""}
          {sample.received_on ? ` · rcvd ${formatDate(sample.received_on)}` : ""}
        </p>
        {sample.notes && <p className="text-[11px] text-muted-foreground">{sample.notes}</p>}
      </div>
    );
  }

  if (size === "compact") {
    return (
      <div className="space-y-1 pt-0.5 text-[11px]" title={sample.notes ?? undefined}>
        <div className="flex flex-wrap items-center gap-1">
          <span className="font-medium text-muted-foreground">Quality:</span>
          <StatusBadge value={sample.status} />
          {sample.score !== null && sample.score !== undefined && (
            <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
              <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
              {sample.score}/5
            </span>
          )}
        </div>
        {checks.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {checks.map((c, idx) => (
              <span
                key={`${c.criterion}-${idx}`}
                className={cn(
                  "inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium leading-tight",
                  c.ok
                    ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                    : "border-red-200 bg-red-50 text-red-800",
                )}
              >
                {formatCheckText(c, labelMap)}
              </span>
            ))}
          </div>
        )}
        {sample.status === "rejected" && sample.notes && (
          <p className="rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[11px] text-red-800">
            {sample.notes}
          </p>
        )}
      </div>
    );
  }

  const scoreVal = sample.score !== null && sample.score !== undefined ? Math.max(0, Math.min(5, Math.round(sample.score))) : null;

  return (
    <div className="space-y-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusBadge value={sample.status} />
        {(sample.round_no ?? 1) > 1 && <span className="rounded border px-1 py-0.5 text-[10px] font-medium text-muted-foreground">Round {sample.round_no}</span>}
        {scoreVal !== null && (
          <span className="inline-flex items-center gap-1 font-medium text-amber-700" aria-label={`${sample.score}/5`}>
            <span className="inline-flex items-center gap-0.5">
              {[1, 2, 3, 4, 5].map((n) => (
                <Star
                  key={n}
                  className={cn(
                    "h-3 w-3",
                    n <= scoreVal ? "fill-amber-400 text-amber-500" : "text-muted-foreground/30",
                  )}
                />
              ))}
            </span>
            <span>{sample.score}/5</span>
          </span>
        )}
        {sample.photo_id ? <SamplePhotoThumb photoId={sample.photo_id} alt={sample.sample_no} /> : null}
      </div>
      <p className="text-[11px] text-muted-foreground">
        {sample.sample_no}
        {sample.sample_ref ? ` · ${sample.sample_ref}` : ""}
      </p>
      {checks.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {checks.map((c, idx) => (
            <span
              key={`${c.criterion}-${idx}`}
              className={cn(
                "inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium leading-tight",
                c.ok
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-red-200 bg-red-50 text-red-800",
              )}
            >
              {formatCheckText(c, labelMap)}
            </span>
          ))}
        </div>
      )}
      {(sample.checked_by_name || sample.checked_at) && (
        <p className="text-[11px] text-muted-foreground">
          checked by {sample.checked_by_name || "QC"}
          {sample.checked_at ? ` · ${formatDate(sample.checked_at)}` : ""}
        </p>
      )}
      {sample.notes && (
        <p
          className={cn(
            "text-[11px]",
            sample.status === "rejected"
              ? "rounded border border-red-200 bg-red-50 px-2 py-1 text-red-800"
              : "text-muted-foreground",
          )}
        >
          {sample.notes}
        </p>
      )}
    </div>
  );
}
