import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { CheckCircle2, ChevronsRight, Factory, HelpCircle, History, Layers, PackageCheck, RotateCcw, Ruler, Scissors, Send } from "lucide-react";
import { toast } from "sonner";
import { ActionBar, BigButton, Block, BlockFacts, Empty, Loading, Pill, TopBar } from "@/components/mobile/Mobile";
import { Field } from "@/components/raymond/Field";
import { DateInput, NumberStepper, SegmentedControl, SizeQtyGrid } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime, formatQty, humanise, todayIso } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import { qty } from "@/lib/units";
import { AgePill, STAGEABLE, STAGES, StageStepper, dueText, goodAfterReject, stageLabel, stillToCome, type JobDetail, type Stage } from "./jobwork";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { confirmAction } from "@/lib/confirm";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { workCardNextStep, type NextStep } from "@/pages/production/manufacturingSteps";
import { StageProgressTables, StageSizeEntry } from "./StageProgress";
import { currentStageProgress, expectedQuantities, stageDoneTotal, stageOverruns, stagePayloadLines, validStageQuantities, type StageQuantities } from "./stageQuantities";

function unitNextStep(wo: JobDetail, isJobWorker: boolean): NextStep | null {
  const step = workCardNextStep(wo);
  if (!step || !isJobWorker) return step;
  if (step.action === "receive") {
    return {
      ...step,
      action: null,
      title: "Ready for warehouse check-in",
      detail: "Send a dispatch notice when goods leave your unit. The warehouse records final stock & billing on arrival.",
    };
  }
  if (step.action === "variance" || step.action === "recount" || step.action === "close") {
    return {
      ...step,
      action: null,
      title: step.action === "close" ? "Output received — warehouse will close card" : "Yield variance under warehouse review",
      detail: "Pending final warehouse verification and closure.",
    };
  }
  return step;
}

/** Unit phone app — Job card detail (/unit-app/jobs/:id): facts, issued items, stage/batch update, notices and receipts without commercial rates. */
export default function UnitJobDetail() {
  const { id } = useParams();
  const { user, can } = useAuth();
  const isJobWorker = user?.role === "job_worker";
  const { data: wo, loading, error, reload } = useRecord<JobDetail>("/work-orders", id ? Number(id) : null);

  const [busyStage, setBusyStage] = useState(false);
  const [stageBatchMode, setStageBatchMode] = useState(false);
  const [stageValues, setStageValues] = useState<StageQuantities>({});
  const [stageNote, setStageNote] = useState("");
  const [stageWarningReason, setStageWarningReason] = useState("");

  const [showReceive, setShowReceive] = useState(false);
  const [busyReceive, setBusyReceive] = useState(false);
  const [showDispatchNotice, setShowDispatchNotice] = useState(false);
  const [dispatchQtys, setDispatchQtys] = useState<Record<string, string>>({});
  const [dispatchDate, setDispatchDate] = useState(todayIso());
  const [dispatchNote, setDispatchNote] = useState("");

  const [showHelpRequest, setShowHelpRequest] = useState(false);
  const [helpNote, setHelpNote] = useState("");
  const [busyNotice, setBusyNotice] = useState(false);

  const [good, setGood] = useState<Record<string, string>>({});
  const [rej, setRej] = useState<Record<string, string>>({});
  const [backSets, setBackSets] = useState<Record<string, string>>({});
  const [recForm, setRecForm] = useState({
    received_date: todayIso(),
    used_metres: "",
    returned_metres: "",
    scrap_metres: "",
    scrap_reason: "",
    variance_reason: "",
  });

  const stageProgress = wo ? currentStageProgress(wo) : null;
  const stageDefaults = stageProgress ? JSON.stringify(expectedQuantities(stageProgress)) : null;
  const stageDirty = !!stageNote || !!stageWarningReason || (!!stageProgress && stageProgress.lines.some((l) => stageValues[l.variant_id] !== undefined && stageValues[l.variant_id] !== (JSON.parse(stageDefaults ?? "{}")[l.variant_id] ?? "")));
  const { markClean: cleanStage } = useUnsavedChanges(stageDirty, `unit-stage-${id}`);
  const receiveDirty = showReceive && (!!wo && (wo.lines.some((line) => (good[line.variant_id] ?? "") !== String(stillToCome(wo, line))) || Object.values(rej).some((v) => Number(v) !== 0) || Object.values(backSets).some((v) => Number(v) !== 0) || !!recForm.returned_metres || !!recForm.scrap_metres || !!recForm.scrap_reason || !!recForm.variance_reason || !!recForm.used_metres));
  const { markClean: cleanReceive } = useUnsavedChanges(receiveDirty, `unit-receive-${id}`);

  useEffect(() => {
    if (stageDefaults === null) return;
    setStageValues(JSON.parse(stageDefaults) as StageQuantities);
    setStageNote("");
    setStageWarningReason("");
  }, [wo?.id, wo?.current_stage, stageDefaults]);

  useEffect(() => {
    if (!wo) return;
    const defPending = Object.fromEntries(wo.lines.map((l) => [String(l.variant_id), String(Math.max(0, l.planned_qty - l.good_qty))]));
    setGood(Object.fromEntries(wo.lines.map((l) => [String(l.variant_id), String(stillToCome(wo, l))])));
    setDispatchQtys(defPending);
    setRej({});
    setBackSets({});
    setRecForm({ received_date: todayIso(), used_metres: "", returned_metres: "", scrap_metres: "", scrap_reason: "", variance_reason: "" });
  }, [wo]);

  const rec = wo?.reconciliation;
  const open = !!wo && ["fabric_issued", "in_progress", "part_received"].includes(wo.status);
  const canStage = !!wo && can(["production.stage", "production.manage"]) && STAGEABLE.includes(wo.status) && wo.next_stage !== null;
  const canBatchOnly = !!wo && can(["production.stage", "production.manage"]) && STAGEABLE.includes(wo.status) && wo.current_stage && wo.current_stage !== "done";
  const canReceive = !isJobWorker && (open || (!!wo && wo.status === "completed" && ((rec?.remaining_metres ?? 0) > 0 || (rec?.remaining_sets ?? 0) > 0))) && can("production.receive");
  const canDispatchNotice = isJobWorker && open && can(["production.stage", "production.receive", "production.view"]);
  const canRequestMaterial = !!wo && (open || wo.status === "released") && can(["production.stage", "production.issue", "production.receive", "production.view"]);
  const hasFabric = !!wo && ((rec?.issued_metres ?? 0) > 0 || wo.issue_kind === "fabric");
  const kits = useMemo(
    () => [...new Map((wo?.issues ?? []).filter((i) => i.kind === "cut_pieces" || i.kind === "goods").map((i) => [(i as { variant_id?: number }).variant_id ?? 0, i.variant_label])).entries()],
    [wo?.issues],
  );
  const stageOverrunList = stageProgress ? stageOverruns(stageProgress, stageValues) : [];
  const stageValid = !!stageProgress && validStageQuantities(stageProgress, stageValues, {
    allowOverrun: stageOverrunList.length > 0 && !!stageWarningReason.trim(),
    requirePositiveTotal: stageBatchMode,
  });

  const moveStage = async (target: Stage) => {
    if (!wo || !stageProgress || !stageValid) return;
    if (!(await confirmAction({
      title: stageBatchMode
        ? `Record ${stageProgress.label.toLowerCase()} batch on ${wo.wo_no}`
        : `${stageProgress.label} done — move ${wo.wo_no} to ${stageLabel(target)}`,
      body: stageBatchMode
        ? `Records ${stageDoneTotal(stageValues)} pieces in ${stageProgress.label} without advancing the stage.`
        : `Done ${stageDoneTotal(stageValues)} of ${stageProgress.expected_total} expected. The quantities for each size will be recorded.`,
      confirmLabel: stageBatchMode ? "Record batch" : "Move stage",
    }))) return;
    setBusyStage(true);
    try {
      const body: Record<string, unknown> = {
        stage: stageBatchMode ? (wo.current_stage ?? "cutting") : target,
        lines: stagePayloadLines(stageProgress, stageValues),
        note: stageNote || null,
      };
      if (stageBatchMode) body.record_batch = true;
      if (stageWarningReason.trim()) body.warning_reason = stageWarningReason.trim();
      const r = await api.post(
        `/work-orders/${wo.id}/stage`,
        body,
        { idempotencyKey: newIdempotencyKey() },
      );
      toast.success(r.message ?? (stageBatchMode ? `Recorded ${stageProgress.label.toLowerCase()} batch` : `Moved to ${stageLabel(target)}`));
      cleanStage();
      setStageNote("");
      setStageWarningReason("");
      await reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyStage(false);
    }
  };

  const sendUnitNotice = async (kind: "dispatch" | "material_request") => {
    if (!wo) return;
    setBusyNotice(true);
    try {
      const body =
        kind === "dispatch"
          ? {
              kind: "dispatch",
              notice_date: dispatchDate,
              note: dispatchNote.trim() || null,
              lines: wo.lines.map((l) => ({ variant_id: l.variant_id, qty: Number(dispatchQtys[l.variant_id] || 0) })).filter((l) => l.qty > 0),
            }
          : {
              kind: "material_request",
              notice_date: todayIso(),
              note: helpNote.trim(),
            };
      const r = await api.post(`/work-orders/${wo.id}/unit-notices`, body, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message ?? "Sent to warehouse");
      setShowDispatchNotice(false);
      setDispatchNote("");
      setShowHelpRequest(false);
      setHelpNote("");
      await reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyNotice(false);
    }
  };

  const acknowledge = async () => {
    if (!wo) return;
    setBusyStage(true);
    try { await api.post(`/work-orders/${wo.id}/start`, {}); await reload(); toast.success("Material acknowledged — work started"); }
    catch (e) { toast.error(errorMessage(e)); }
    finally { setBusyStage(false); }
  };

  const submitReceive = async () => {
    if (!wo) return;
    if (!(await confirmAction({ title: `Receive output for ${wo.wo_no}?`, body: "The entered finished pieces and returned materials will be received into stock and scrap recorded.", confirmLabel: "Save output" }))) return;
    setBusyReceive(true);
    try {
      const r = await api.post(
        `/work-orders/${wo.id}/receive`,
        {
          received_date: recForm.received_date,
          location_id: wo.receipt_location_id,
          used_metres: hasFabric ? recForm.used_metres : null,
          returned_metres: recForm.returned_metres || 0,
          scrap_metres: recForm.scrap_metres || 0,
          scrap_reason: recForm.scrap_reason || null,
          variance_reason: recForm.variance_reason || null,
          returned_sets: Object.entries(backSets)
            .filter(([, q]) => Number(q) > 0)
            .map(([variant_id, q]) => ({ variant_id: Number(variant_id), sets: Number(q) })),
          lines: wo.lines.map((l) => ({
            variant_id: l.variant_id,
            good_qty: good[l.variant_id] || 0,
            rejected_qty: rej[l.variant_id] || 0,
          })),
        },
        { idempotencyKey: newIdempotencyKey() },
      );
      toast.success(r.message ?? "Output reported");
      cleanReceive();
      setShowReceive(false);
      await reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyReceive(false);
    }
  };

  const goodTotal = Object.values(good).reduce((s, v) => s + (Number(v) || 0), 0);
  const over = !!wo && !!rec && rec.good_pcs + goodTotal > wo.planned_pcs;

  return (
    <div className="space-y-4">
      <TopBar
        back="/unit-app/jobs"
        title={wo?.wo_no ?? "Work card"}
        sub={wo ? `${wo.style_name}${wo.school_name ? ` · ${wo.school_name}` : ""}` : undefined}
      />

      {loading && !wo ? (
        <Loading />
      ) : error || !wo || !rec ? (
        <Empty icon={Factory} text={error || "Work card not found"} />
      ) : (
        <>
          <NextStepBanner step={unitNextStep(wo, isJobWorker)} />
          {wo.status === "fabric_issued" && can(["production.stage", "production.issue", "production.receive"]) && <BigButton busy={busyStage} onClick={() => void acknowledge()}>Acknowledge material and start</BigButton>}
          <Block
            title="Process stage"
            icon={Layers}
            right={<Pill tone={wo.overdue ? "danger" : wo.current_stage === "done" ? "success" : "primary"}>{stageLabel(wo.current_stage)}</Pill>}
          >
            <div className="space-y-3 p-4">
              {STAGEABLE.includes(wo.status) && <StageStepper current={wo.current_stage} progress={wo.stage_progress} onPick={canStage && !stageBatchMode ? (s) => void moveStage(s) : undefined} busy={busyStage} />}
              {(canStage || canBatchOnly) && stageProgress && (wo.next_stage || canBatchOnly) && (
                <div className="space-y-2.5 pt-1">
                  {canStage && canBatchOnly && (
                    <SegmentedControl
                      value={stageBatchMode ? "batch" : "move"}
                      onChange={(v) => setStageBatchMode(v === "batch")}
                      ariaLabel="Stage action"
                      options={[
                        { value: "move", label: "Advance stage" },
                        { value: "batch", label: "Record stage batch" },
                      ]}
                    />
                  )}
                  <StageSizeEntry progress={stageProgress} values={stageValues} onChange={setStageValues} mobile disabled={busyStage} />
                  {stageOverrunList.length > 0 && (
                    <Field label="Overrun reason" required hint="Cumulative stage output exceeds expected pieces">
                      <Textarea rows={2} value={stageWarningReason} disabled={busyStage} onChange={(e) => setStageWarningReason(e.target.value)} placeholder="e.g. Extra pieces cut from cloth roll" />
                    </Field>
                  )}
                  <Field label="Stage note" hint={stageDoneTotal(stageValues) < stageProgress.expected_total ? "Suggested: explain why fewer pieces were finished." : undefined}>
                    <Textarea rows={2} value={stageNote} disabled={busyStage} onChange={(e) => setStageNote(e.target.value)} placeholder="e.g. All cut, buttons on" />
                  </Field>
                  <BigButton
                    busy={busyStage}
                    disabled={!stageValid}
                    onClick={() => void moveStage(wo.next_stage ?? (wo.current_stage as Stage))}
                  >
                    <ChevronsRight className="h-5 w-5" /> {stageBatchMode ? `Record ${stageProgress.label.toLowerCase()} batch` : `Mark ${stageLabel(wo.current_stage).toLowerCase()} done`}
                  </BigButton>
                </div>
              )}
              {wo.status === "released" && (
                <p className="text-xs text-muted-foreground">Waiting for material to be issued before stage updates start.</p>
              )}
            </div>
          </Block>

          {!!wo.stage_progress?.length && <Block title="Stages" icon={Layers}><div className="p-3"><StageProgressTables progress={wo.stage_progress} /></div></Block>}

          <Block title="Work card facts" icon={Factory} right={<AgePill r={wo} long />}>
            <BlockFacts
              items={[
                ["Status", statusLabel(wo.status)],
                ["School", wo.school_name],
                ["Batch", wo.batch_no ? `${wo.batch_no}${wo.batch_season ? ` · ${wo.batch_season}` : ""}` : null],
                ["Unit", `${wo.unit_name}${wo.job_worker_name ? ` (${wo.job_worker_name})` : ""}`],
                ["Garment", `${wo.style_name} (${wo.style_sku})`],
                ["Pattern", wo.pattern_name],
                ["Pieces", `${rec.good_pcs} good / ${wo.planned_pcs} planned (${wo.pending_pcs} pending)`],
                ["First issued", formatDate(wo.first_issued_on)],
                ["Expected back", `${formatDate(wo.expected_return_date)}${dueText(wo) ? ` · ${dueText(wo)}` : ""}`],
                ["Deliver output to", wo.receipt_location_name],
                ["Instructions", wo.instructions],
              ]}
            />
          </Block>

          <Block title="Sizes to make" icon={PackageCheck}>
            <div className="divide-y text-sm">
              {wo.lines.map((l) => {
                const pending = Math.max(0, l.planned_qty - l.good_qty);
                return (
                  <div key={l.id} className="flex items-center justify-between px-4 py-2.5">
                    <div>
                      <span className="font-semibold">Size {l.size ?? l.variant_sku}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{l.variant_sku}</span>
                    </div>
                    <div className="text-right tabular-nums">
                      <span className="font-medium">{l.good_qty} / {l.planned_qty} pcs</span>
                      <span className="block text-xs text-muted-foreground">
                        {pending > 0 ? `${pending} pending` : "Complete"}
                        {l.rejected_qty > 0 ? ` · ${l.rejected_qty} rejected` : ""}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </Block>

          <Block
            title="Material issued"
            icon={Scissors}
            right={
              <span className="text-xs font-medium text-foreground">
                {[rec.remaining_metres > 0 ? `${qty(rec.remaining_metres, "m")} left` : null, rec.remaining_sets > 0 ? `${qty(rec.remaining_sets, "set")} left` : null]
                  .filter(Boolean)
                  .join(" · ") || "Reconciled"}
              </span>
            }
          >
            {wo.issues.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">No material issued yet.</p>
            ) : (
              <div className="divide-y text-sm">
                {wo.issues.map((i) => (
                  <div key={i.id} className="flex items-center justify-between px-4 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate font-medium" title={i.variant_label}>{i.kind === "fabric" ? wo.fabric_name ?? "Fabric" : i.variant_label}</p>
                      <p className="text-xs text-muted-foreground">
                        {i.issue_no} · {formatDate(i.issue_date)}
                        {i.lot_no ? ` · Lot ${i.lot_no}` : ""}
                        {i.challan ? ` · ${i.challan}` : ""}
                      </p>
                    </div>
                    <span className="shrink-0 font-semibold tabular-nums">
                      {i.kind === "fabric" ? qty(i.metres, "m") : qty(i.sets, i.kind === "goods" ? "pc" : "set")}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Block>

          {!!wo.trims?.lines.length && (
            <Block title="Trims & accessories" icon={Scissors}>
              <div className="divide-y text-sm">
                {wo.trims.lines.map((t) => (
                  <div key={t.variant_id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{t.label}</p>
                      <p className="text-xs text-muted-foreground">Required {qty(t.required, t.uom)} · Issued {qty(t.issued, t.uom)}</p>
                    </div>
                    <span className="shrink-0 font-semibold tabular-nums">{qty(t.at_unit, t.uom)} left</span>
                  </div>
                ))}
              </div>
            </Block>
          )}

          {!!wo.measurements?.length && (
            <Block title="Made-to-measure specs" icon={Ruler}>
              <div className="divide-y text-sm">
                {wo.measurements.map((m) => (
                  <div key={m.id} className="space-y-0.5 px-4 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{m.person_name}{m.class_name ? ` (${m.class_name})` : ""}</span>
                      <span className="text-xs font-semibold tabular-nums">{[m.final_size, m.fit_type, `${m.qty} pcs`].filter(Boolean).join(" · ")}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">{m.measurement_text}{m.instructions ? ` — ${m.instructions}` : ""}</p>
                  </div>
                ))}
              </div>
            </Block>
          )}

          {wo.rework && wo.rework.pending > 0 && (
            <Block title="Rework pending at unit" icon={RotateCcw}>
              <div className="divide-y text-sm">
                {wo.rework.lines.filter((l) => l.pending > 0).map((l) => (
                  <div key={l.variant_id} className="flex items-center justify-between px-4 py-2.5">
                    <span className="font-medium">Size {l.size ?? l.variant_sku}</span>
                    <span className="font-semibold tabular-nums text-warning">{l.pending} pcs pending</span>
                  </div>
                ))}
              </div>
            </Block>
          )}

          {canDispatchNotice && (
            <Block title="Dispatch notice to warehouse" icon={Send}>
              <div className="space-y-3 p-4">
                {!showDispatchNotice ? (
                  <BigButton variant="outline" onClick={() => setShowDispatchNotice(true)}>
                    <Send className="h-5 w-5" /> Send dispatch notice
                  </BigButton>
                ) : (
                  <div className="space-y-3">
                    <Field label="Dispatched by size">
                      <SizeQtyGrid
                        sizes={wo.lines.map((l) => ({ key: String(l.variant_id), label: l.size ?? l.variant_sku }))}
                        values={dispatchQtys}
                        onChange={setDispatchQtys}
                      />
                    </Field>
                    <Field label="Dispatch date" required>
                      <DateInput value={dispatchDate} onChange={setDispatchDate} />
                    </Field>
                    <Field label="Transport / sack note">
                      <Textarea rows={2} value={dispatchNote} onChange={(e) => setDispatchNote(e.target.value)} placeholder="e.g. 2 sacks dispatched by van" />
                    </Field>
                    <div className="grid grid-cols-2 gap-2">
                      <BigButton variant="outline" disabled={busyNotice} onClick={() => setShowDispatchNotice(false)}>Cancel</BigButton>
                      <BigButton
                        busy={busyNotice}
                        disabled={wo.lines.reduce((s, l) => s + (Number(dispatchQtys[l.variant_id] || 0) || 0), 0) <= 0}
                        onClick={() => void sendUnitNotice("dispatch")}
                      >
                        <Send className="h-4 w-4" /> Submit notice
                      </BigButton>
                    </div>
                  </div>
                )}
              </div>
            </Block>
          )}

          {canRequestMaterial && (
            <Block title="Requests & help" icon={HelpCircle}>
              <div className="space-y-3 p-4">
                {!showHelpRequest ? (
                  <Button type="button" variant="outline" className="w-full" onClick={() => setShowHelpRequest(true)}>
                    <HelpCircle className="mr-2 h-4 w-4" /> Request extra material / help
                  </Button>
                ) : (
                  <div className="space-y-3">
                    <Field label="What does the unit need?" required>
                      <Textarea rows={2} value={helpNote} onChange={(e) => setHelpNote(e.target.value)} placeholder="e.g. Short 3 m cloth or 150 buttons" />
                    </Field>
                    <div className="grid grid-cols-2 gap-2">
                      <BigButton variant="outline" disabled={busyNotice} onClick={() => setShowHelpRequest(false)}>Cancel</BigButton>
                      <BigButton busy={busyNotice} disabled={!helpNote.trim()} onClick={() => void sendUnitNotice("material_request")}>
                        Send request
                      </BigButton>
                    </div>
                  </div>
                )}
              </div>
            </Block>
          )}

          {!!wo.unit_notices?.length && (
            <Block title="Notices sent" icon={Send}>
              <div className="divide-y text-sm">
                {wo.unit_notices.map((n) => (
                  <div key={n.id} className="space-y-0.5 px-4 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{humanise(n.kind)} · {formatDate(n.notice_date)}</span>
                      <span className="text-xs font-semibold tabular-nums">
                        {n.kind === "dispatch" ? `${n.lines.reduce((s, l) => s + l.qty, 0)} pcs` : "Open"}
                        {n.receipt_id ? " · Received" : ""}
                      </span>
                    </div>
                    {n.note && <p className="text-xs text-muted-foreground">{n.note}</p>}
                  </div>
                ))}
              </div>
            </Block>
          )}

          {!!wo.receipts.length && (
            <Block title="Warehouse receipts" icon={PackageCheck}>
              <div className="divide-y text-sm">
                {wo.receipts.map((r) => (
                  <div key={r.id} className="space-y-0.5 px-4 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{r.receipt_no} · {formatDate(r.received_date)}</span>
                      <span className="text-xs font-semibold tabular-nums">{r.good_pcs} good{r.rejected_pcs ? `, ${r.rejected_pcs} rej` : ""}</span>
                    </div>
                    {!!r.lines?.length && (
                      <p className="text-xs text-muted-foreground">
                        {r.lines.map((l) => `${l.size ?? l.variant_sku}: ${formatQty(l.good_qty)}${l.rejected_qty ? ` (${formatQty(l.rejected_qty)} rej)` : ""}`).join(" · ")}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </Block>
          )}

          {canReceive && (
            <Block title="Report output" icon={PackageCheck}>
              <div className="space-y-3 p-4">
                {!showReceive ? (
                  <BigButton variant="outline" onClick={() => setShowReceive(true)}>
                    <PackageCheck className="h-5 w-5" /> Report finished pieces
                  </BigButton>
                ) : (
                  <div className="space-y-3">
                    <Field label="Good pieces by size" required>
                      <SizeQtyGrid
                        sizes={wo.lines.map((l) => ({ key: String(l.variant_id), label: l.size ?? l.variant_sku }))}
                        values={good}
                        onChange={setGood}
                      />
                    </Field>
                    <Field label="Rejected pieces by size">
                      <SizeQtyGrid
                        sizes={wo.lines.map((l) => ({ key: String(l.variant_id), label: l.size ?? l.variant_sku }))}
                        values={rej}
                        onChange={(next) => {
                          setGood(Object.fromEntries(wo.lines.map((l) => [String(l.variant_id), goodAfterReject(stillToCome(wo, l), good[l.variant_id], rej[l.variant_id], next[l.variant_id])])));
                          setRej(next);
                        }}
                      />
                    </Field>
                    {hasFabric && (
                      <div className="grid grid-cols-2 gap-2.5">
                        <Field label="Used metres" required hint={`${qty(rec.remaining_metres, "m")} at unit`}>
                          <NumberStepper uom="m" allowDecimal step={1} value={recForm.used_metres} onChange={(used_metres) => setRecForm({ ...recForm, used_metres })} />
                        </Field>
                        <Field label="Returned metres">
                          <NumberStepper uom="m" allowDecimal step={1} value={recForm.returned_metres} onChange={(returned_metres) => setRecForm({ ...recForm, returned_metres })} />
                        </Field>
                        <Field label="Scrap metres">
                          <NumberStepper uom="m" allowDecimal step={0.5} value={recForm.scrap_metres} onChange={(scrap_metres) => setRecForm({ ...recForm, scrap_metres })} />
                        </Field>
                        {Number(recForm.scrap_metres) > 0 && (
                          <Field label="Scrap reason" required className="col-span-2">
                            <Textarea rows={2} value={recForm.scrap_reason} onChange={(e) => setRecForm({ ...recForm, scrap_reason: e.target.value })} placeholder="e.g. End bit damage" />
                          </Field>
                        )}
                      </div>
                    )}
                    {rec.remaining_sets > 0 && kits.length > 0 && (
                      <div className="space-y-2 rounded-xl border bg-muted/20 p-3">
                        <p className="text-xs text-muted-foreground">
                          1 cut-piece set is consumed per piece reported. Enter any unused sets being returned:
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                          {kits.map(([vid, label]) => (
                            <Field key={vid} label={label}>
                              <NumberStepper uom="set" value={backSets[vid] ?? ""} onChange={(v) => setBackSets({ ...backSets, [vid]: v })} />
                            </Field>
                          ))}
                        </div>
                      </div>
                    )}
                    {over && (
                      <Field label="Reason for extra pieces above plan" required>
                        <Textarea
                          rows={2}
                          value={recForm.variance_reason}
                          onChange={(e) => setRecForm({ ...recForm, variance_reason: e.target.value })}
                          placeholder="e.g. Extra yield from cloth roll"
                        />
                      </Field>
                    )}
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <BigButton variant="outline" onClick={async () => {
                        if (receiveDirty && !(await confirmAction({ title: "Discard what you entered?", body: "You have changes in this form that are not saved.", confirmLabel: "Discard changes", cancelLabel: "Keep editing", destructive: true, safePrimary: true }))) return;
                        cleanReceive(); setShowReceive(false);
                      }} disabled={busyReceive}>
                        Cancel
                      </BigButton>
                      <BigButton busy={busyReceive} disabled={hasFabric && recForm.used_metres.trim() === ""} onClick={() => void submitReceive()}>
                        <CheckCircle2 className="h-5 w-5" /> Save output
                      </BigButton>
                    </div>
                  </div>
                )}
              </div>
            </Block>
          )}

          {wo.stages.length > 0 && (
            <Block title="Stage history" icon={History}>
              <div className="divide-y text-sm">
                {[...wo.stages].reverse().map((s) => (
                  <div key={s.id} className="flex items-center justify-between px-4 py-2.5">
                    <div>
                      <p className="font-medium">{stageLabel(s.stage)}{s.qty ? ` · ${s.qty} pcs` : ""}</p>
                      {s.note && <p className="text-xs text-muted-foreground">“{s.note}”</p>}
                    </div>
                    <span className="text-right text-xs text-muted-foreground">
                      {formatDateTime(s.created_at)}
                      {s.updated_by_name ? <span className="block">{s.updated_by_name}</span> : null}
                    </span>
                  </div>
                ))}
              </div>
            </Block>
          )}

          {(canStage || canReceive) && !showReceive && (
            <ActionBar>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {canStage && wo.next_stage && (
                  <BigButton busy={busyStage} disabled={!stageProgress || !validStageQuantities(stageProgress, stageValues)} onClick={() => void moveStage(wo.next_stage!)}>
                    <ChevronsRight className="h-5 w-5" /> Mark {stageLabel(wo.current_stage).toLowerCase()} done
                  </BigButton>
                )}
                {!!wo.trims?.lines.length && (
            <Block title="Trims & accessories" icon={Scissors}>
              <div className="divide-y text-sm">
                {wo.trims.lines.map((t) => (
                  <div key={t.variant_id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{t.label}</p>
                      <p className="text-xs text-muted-foreground">Required {qty(t.required, t.uom)} · Issued {qty(t.issued, t.uom)}</p>
                    </div>
                    <span className="shrink-0 font-semibold tabular-nums">{qty(t.at_unit, t.uom)} left</span>
                  </div>
                ))}
              </div>
            </Block>
          )}

          {!!wo.measurements?.length && (
            <Block title="Made-to-measure specs" icon={Ruler}>
              <div className="divide-y text-sm">
                {wo.measurements.map((m) => (
                  <div key={m.id} className="space-y-0.5 px-4 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{m.person_name}{m.class_name ? ` (${m.class_name})` : ""}</span>
                      <span className="text-xs font-semibold tabular-nums">{[m.final_size, m.fit_type, `${m.qty} pcs`].filter(Boolean).join(" · ")}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">{m.measurement_text}{m.instructions ? ` — ${m.instructions}` : ""}</p>
                  </div>
                ))}
              </div>
            </Block>
          )}

          {wo.rework && wo.rework.pending > 0 && (
            <Block title="Rework pending at unit" icon={RotateCcw}>
              <div className="divide-y text-sm">
                {wo.rework.lines.filter((l) => l.pending > 0).map((l) => (
                  <div key={l.variant_id} className="flex items-center justify-between px-4 py-2.5">
                    <span className="font-medium">Size {l.size ?? l.variant_sku}</span>
                    <span className="font-semibold tabular-nums text-warning">{l.pending} pcs pending</span>
                  </div>
                ))}
              </div>
            </Block>
          )}

          {canDispatchNotice && (
            <Block title="Dispatch notice to warehouse" icon={Send}>
              <div className="space-y-3 p-4">
                {!showDispatchNotice ? (
                  <BigButton variant="outline" onClick={() => setShowDispatchNotice(true)}>
                    <Send className="h-5 w-5" /> Send dispatch notice
                  </BigButton>
                ) : (
                  <div className="space-y-3">
                    <Field label="Dispatched by size">
                      <SizeQtyGrid
                        sizes={wo.lines.map((l) => ({ key: String(l.variant_id), label: l.size ?? l.variant_sku }))}
                        values={dispatchQtys}
                        onChange={setDispatchQtys}
                      />
                    </Field>
                    <Field label="Dispatch date" required>
                      <DateInput value={dispatchDate} onChange={setDispatchDate} />
                    </Field>
                    <Field label="Transport / sack note">
                      <Textarea rows={2} value={dispatchNote} onChange={(e) => setDispatchNote(e.target.value)} placeholder="e.g. 2 sacks dispatched by van" />
                    </Field>
                    <div className="grid grid-cols-2 gap-2">
                      <BigButton variant="outline" disabled={busyNotice} onClick={() => setShowDispatchNotice(false)}>Cancel</BigButton>
                      <BigButton
                        busy={busyNotice}
                        disabled={wo.lines.reduce((s, l) => s + (Number(dispatchQtys[l.variant_id] || 0) || 0), 0) <= 0}
                        onClick={() => void sendUnitNotice("dispatch")}
                      >
                        <Send className="h-4 w-4" /> Submit notice
                      </BigButton>
                    </div>
                  </div>
                )}
              </div>
            </Block>
          )}

          {canRequestMaterial && (
            <Block title="Requests & help" icon={HelpCircle}>
              <div className="space-y-3 p-4">
                {!showHelpRequest ? (
                  <Button type="button" variant="outline" className="w-full" onClick={() => setShowHelpRequest(true)}>
                    <HelpCircle className="mr-2 h-4 w-4" /> Request extra material / help
                  </Button>
                ) : (
                  <div className="space-y-3">
                    <Field label="What does the unit need?" required>
                      <Textarea rows={2} value={helpNote} onChange={(e) => setHelpNote(e.target.value)} placeholder="e.g. Short 3 m cloth or 150 buttons" />
                    </Field>
                    <div className="grid grid-cols-2 gap-2">
                      <BigButton variant="outline" disabled={busyNotice} onClick={() => setShowHelpRequest(false)}>Cancel</BigButton>
                      <BigButton busy={busyNotice} disabled={!helpNote.trim()} onClick={() => void sendUnitNotice("material_request")}>
                        Send request
                      </BigButton>
                    </div>
                  </div>
                )}
              </div>
            </Block>
          )}

          {!!wo.unit_notices?.length && (
            <Block title="Notices sent" icon={Send}>
              <div className="divide-y text-sm">
                {wo.unit_notices.map((n) => (
                  <div key={n.id} className="space-y-0.5 px-4 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{humanise(n.kind)} · {formatDate(n.notice_date)}</span>
                      <span className="text-xs font-semibold tabular-nums">
                        {n.kind === "dispatch" ? `${n.lines.reduce((s, l) => s + l.qty, 0)} pcs` : "Open"}
                        {n.receipt_id ? " · Received" : ""}
                      </span>
                    </div>
                    {n.note && <p className="text-xs text-muted-foreground">{n.note}</p>}
                  </div>
                ))}
              </div>
            </Block>
          )}

          {!!wo.receipts.length && (
            <Block title="Warehouse receipts" icon={PackageCheck}>
              <div className="divide-y text-sm">
                {wo.receipts.map((r) => (
                  <div key={r.id} className="space-y-0.5 px-4 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{r.receipt_no} · {formatDate(r.received_date)}</span>
                      <span className="text-xs font-semibold tabular-nums">{r.good_pcs} good{r.rejected_pcs ? `, ${r.rejected_pcs} rej` : ""}</span>
                    </div>
                    {!!r.lines?.length && (
                      <p className="text-xs text-muted-foreground">
                        {r.lines.map((l) => `${l.size ?? l.variant_sku}: ${formatQty(l.good_qty)}${l.rejected_qty ? ` (${formatQty(l.rejected_qty)} rej)` : ""}`).join(" · ")}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </Block>
          )}

          {canReceive && (
                  <BigButton variant={canStage && wo.next_stage ? "outline" : "primary"} onClick={() => setShowReceive(true)}>
                    <PackageCheck className="h-5 w-5" /> Report output
                  </BigButton>
                )}
              </div>
            </ActionBar>
          )}
        </>
      )}
    </div>
  );
}
