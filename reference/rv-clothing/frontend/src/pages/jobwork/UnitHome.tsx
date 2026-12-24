import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Clock, Factory, Layers, PackageCheck, Scissors } from "lucide-react";
import { Avatar, Count, HeroAvatar, HeroBar, HeroStats, List, Loading, Pill, Row, greeting, shortDate } from "@/components/mobile/Mobile";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { qty } from "@/lib/units";
import { STAGES, STAGE_LABEL, stageLabel, type JobRow, type Stage, type UnitSummary } from "./jobwork";

interface WorkOrderListSummary {
  counts?: Record<string, number>;
  waiting_material?: number;
  stage_counts?: Partial<Record<Stage, number>>;
}

/** Unit phone app — Home (/unit-app): unit hero stats, material in hand, stage shortcuts and open job cards. */
export default function UnitHome() {
  const { user } = useAuth();
  const units = useFetch<UnitSummary[]>("/work-orders/unit-summary");
  const [jobRows, setJobRows] = useState<JobRow[]>([]);
  const [jobSummary, setJobSummary] = useState<WorkOrderListSummary | null>(null);
  const [jobsLoading, setJobsLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setJobsLoading(true);
    api
      .get<JobRow[]>("/work-orders", { open: 1, per_page: 12, sort: "expected", dir: "asc" })
      .then((res) => {
        if (!alive) return;
        setJobRows(res.data ?? []);
        setJobSummary(((res as unknown as { summary?: WorkOrderListSummary }).summary) ?? null);
      })
      .catch(() => {
        if (!alive) return;
        setJobRows([]);
      })
      .finally(() => {
        if (alive) setJobsLoading(false);
      });
    return () => { alive = false; };
  }, []);

  const unitRows = units.data ?? [];
  const counts = jobSummary?.counts;
  const stageCounts = jobSummary?.stage_counts;
  const place = unitRows.length === 1 ? unitRows[0].name : unitRows.length > 1 ? `${unitRows.length} units` : "Production unit";
  const openCards = unitRows.length
    ? unitRows.reduce((s, u) => s + u.open_cards, 0)
    : counts
      ? (counts.released ?? 0) + (counts.fabric_issued ?? 0) + (counts.in_progress ?? 0) + (counts.part_received ?? 0)
      : jobRows.length;
  const overdueCards = unitRows.length
    ? unitRows.reduce((s, u) => s + u.overdue_cards, 0)
    : (counts?.overdue ?? jobRows.filter((j) => j.overdue).length);
  const pendingPcs = unitRows.length ? unitRows.reduce((s, u) => s + u.pending_pcs, 0) : jobRows.reduce((s, j) => s + j.pending_pcs, 0);
  const fabricM = unitRows.reduce((s, u) => s + u.fabric_m, 0);
  const cutSets = unitRows.reduce((s, u) => s + u.cut_sets, 0);
  const waitingMaterial = jobSummary?.waiting_material ?? jobRows.filter((j) => j.status === "released").length;
  const readyQc = stageCounts
    ? (stageCounts.qc ?? 0) + (stageCounts.packed ?? 0)
    : jobRows.filter((j) => j.current_stage === "qc" || j.current_stage === "packed").length;

  return (
    <div className="space-y-5">
      <HeroBar eyebrow={greeting()} title={user?.name?.split(" ")[0] ?? "Unit"} place={place} right={<HeroAvatar name={user?.name} to="/unit-app/me" />}>
        <HeroStats
          items={[
            { label: "Open work cards", value: openCards },
            { label: "Overdue", value: overdueCards },
            { label: "Pieces pending", value: pendingPcs },
          ]}
        />
      </HeroBar>

      {(fabricM > 0 || cutSets > 0) && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border bg-card px-4 py-3 text-sm">
          <span className="flex items-center gap-2 text-muted-foreground">
            <Scissors className="h-4 w-4 text-primary" /> Material held at unit
          </span>
          <span className="font-semibold tabular-nums">
            {[fabricM > 0 ? qty(fabricM, "m") : null, cutSets > 0 ? qty(cutSets, "set") : null].filter(Boolean).join(" · ")}
          </span>
        </div>
      )}

      {(overdueCards > 0 || waitingMaterial > 0 || readyQc > 0) ? (
        <List title="Needs you">
          {overdueCards > 0 && (
            <Row
              to="/unit-app/jobs?stage=overdue"
              avatar={<Avatar icon={AlertTriangle} tone="danger" />}
              title="Overdue work cards"
              sub={`${overdueCards} card${overdueCards === 1 ? "" : "s"} past expected return date`}
              end={<Count n={overdueCards} />}
            />
          )}
          {readyQc > 0 && (
            <Row
              to="/unit-app/jobs?stage=qc"
              avatar={<Avatar icon={PackageCheck} tone="success" />}
              title="In QC or packed"
              sub={`${readyQc} card${readyQc === 1 ? "" : "s"} ready to report output`}
              end={<Count n={readyQc} />}
            />
          )}
          {waitingMaterial > 0 && (
            <Row
              to="/unit-app/jobs"
              avatar={<Avatar icon={Clock} tone="warning" />}
              title="Waiting for material"
              sub={`${waitingMaterial} released card${waitingMaterial === 1 ? "" : "s"} not yet issued cloth`}
              end={<Count n={waitingMaterial} />}
            />
          )}
        </List>
      ) : !jobsLoading ? (
        <p className="flex items-center gap-2 rounded-2xl bg-success/10 px-4 py-3 text-sm font-medium text-success">
          <CheckCircle2 className="h-5 w-5" /> On schedule — no overdue work cards
        </p>
      ) : null}

      <section>
        <h2 className="px-1 pb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Process stages</h2>
        <div className="grid grid-cols-3 gap-2.5">
          {STAGES.map((s) => {
            const n = stageCounts?.[s] ?? jobRows.filter((j) => j.current_stage === s).length;
            return (
              <Link
                key={s}
                to={`/unit-app/jobs?stage=${s}`}
                className="flex flex-col items-center gap-1 rounded-2xl border bg-card px-2 py-3 text-center active:bg-muted/70"
              >
                <span className="text-lg font-bold tabular-nums text-primary">{n}</span>
                <span className="text-xs font-medium text-foreground">{STAGE_LABEL[s]}</span>
              </Link>
            );
          })}
        </div>
      </section>

      {jobsLoading && !jobRows.length ? (
        <Loading />
      ) : jobRows.length > 0 ? (
        <List title="Open work cards">
          {jobRows.slice(0, 12).map((j) => (
            <Row
              key={j.id}
              to={`/unit-app/jobs/${j.id}`}
              avatar={<Avatar icon={ j.issue_kind === "cut_pieces" ? Layers : Factory } tone={j.overdue ? "danger" : j.age_tone === "warn" ? "warning" : "primary"} />}
              title={`${j.wo_no} · ${j.style_name}`}
              meta={j.age_days !== null ? `${j.age_days}d` : shortDate(j.expected_return_date)}
              sub={[j.school_name, `${j.pending_pcs} of ${j.planned_pcs} pcs pending`].filter(Boolean).join(" · ")}
              end={<Pill tone={j.overdue ? "danger" : j.age_tone === "warn" ? "warning" : "primary"}>{stageLabel(j.current_stage)}</Pill>}
            />
          ))}
        </List>
      ) : null}
    </div>
  );
}
