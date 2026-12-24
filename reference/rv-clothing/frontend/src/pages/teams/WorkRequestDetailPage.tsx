import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowUpRight, Ban, CalendarClock, CheckCircle2, HelpCircle, Pencil, Tag, User, UserCheck, XCircle } from "lucide-react";
import { toast } from "sonner";
import { RecordRoute } from "@/components/erp/recordSurface";
import { Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { Pipeline } from "@/components/erp/Pipeline";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/StatusBadge";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { pathSteps } from "./LeadPath";
import type { StaffOption, WorkRequestRow } from "./shared";

export default function WorkRequestDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const { user, can } = useAuth();
  const canManage = can("tasks.manage");
  const isOwner = (user?.role ?? "") === "owner";
  const myUserId = user?.user_id ?? null;

  const { data: r, loading, error, reload } = useRecord<WorkRequestRow & { can_edit?: boolean }>("/work-requests", id);
  const staff = useFetch<StaffOption[]>("/tasks/people");
  const myStaffId = (staff.data ?? []).find((s) => s.user_id === myUserId)?.id ?? null;

  const [busy, setBusy] = useState(false);
  const [reasonMode, setReasonMode] = useState<"decline" | "resolve" | "cancel" | null>(null);

  const isRaiser = !!r && ((myStaffId !== null && r.raised_by_staff_id === myStaffId) || (myUserId !== null && r.created_by === myUserId));
  const isDecider = !!r && (isOwner || (myStaffId !== null && r.decision_staff_id === myStaffId));
  const canApproveDecline = !!r && r.status === "pending" && isDecider && (isOwner || !isRaiser);
  const canEscalate = !!r && r.status === "pending" && !r.escalated && (isDecider || isRaiser);
  const canResolve = !!r && r.status === "approved" && (isDecider || isRaiser || canManage);
  const canCancel = !!r && (r.status === "pending" || r.status === "approved") && (isRaiser || isOwner);

  const runSimple = async (action: "approve" | "escalate") => {
    if (!r) return;
    if (
      action === "approve" &&
      !(await confirmAction({
        title: `Approve ${r.request_no}?`,
        body: "This request will be approved for fulfilment.",
        confirmLabel: "Approve",
      }))
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await api.post(`/work-requests/${r.id}/${action}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message || "Updated");
      void reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const waitsFor = r?.with ?? r?.decision_name ?? "the head";
  const step: NextStep | null = !r ? null
    : r.status === "pending" ? { title: canApproveDecline ? "Say yes or no" : `Wait for ${waitsFor}`, detail: r.escalated ? "It was sent up to the owner." : "The linked work waits for this answer.", action: canApproveDecline ? "approve" : null }
      : r.status === "approved" ? { title: "Do what was asked, then close it", detail: "Write what was done.", action: canResolve ? "resolve" : null }
        : { title: "This request is closed", detail: "Nothing more to do.", action: null, done: true };

  return (
    <RecordRoute backTo="/teams/tasks?tab=requests" backLabel="Work requests" code="TM-08">
      <RecordDrawer
        open
        onOpenChange={() => undefined}
        title={r?.request_no ?? "Work request"}
        icon={HelpCircle}
        subtitle={r?.title}
        facts={r ? [
          { icon: Tag, label: "Kind", value: r.type_label },
          { icon: User, label: "Asked by", value: r.raised_by_name ?? "—" },
          ...(r.with ? [{ icon: UserCheck, label: "With", value: r.with }] : []),
          { icon: CalendarClock, label: "Needed by", value: r.required_by ? formatDate(r.required_by) : "Not set" },
        ] : undefined}
        next={step ? <NextStepBanner step={step} action={
          step.action === "approve" ? <Button disabled={busy} onClick={() => void runSimple("approve")}><CheckCircle2 className="h-4 w-4" /> Approve</Button>
            : step.action === "resolve" ? <Button disabled={busy} onClick={() => setReasonMode("resolve")}><CheckCircle2 className="h-4 w-4" /> Resolve</Button> : undefined
        } /> : undefined}
        side={r ? <Panel title="Details">
          <Facts cols={2} items={[
            ["Task", r.task_id ? <Link to={`/teams/tasks/${r.task_id}`} className="text-primary hover:underline">{r.task_no}</Link> : null],
            ["Work card", r.work_order_id ? <Link to={`/production/work-orders/${r.work_order_id}`} className="text-primary hover:underline">{r.job_card_no}</Link> : r.job_card_no],
            ["Asked on", r.created_at ? formatDateTime(r.created_at) : null],
          ]} />
        </Panel> : undefined}
        badge={r && <StatusBadge value={r.status} />}
        loading={loading}
        error={error}
        actions={
          r && (
            <>
              {canApproveDecline && (
                <Button data-keep="" size="sm" variant="destructiveOutline" disabled={busy} onClick={() => setReasonMode("decline")}>
                  <XCircle className="h-4 w-4" /> Decline
                </Button>
              )}
              {canEscalate && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void runSimple("escalate")}>
                  <ArrowUpRight className="h-4 w-4" /> Escalate to Owner
                </Button>
              )}
              {canCancel && (
                <Button size="sm" variant="destructiveOutline" disabled={busy} onClick={() => setReasonMode("cancel")}>
                  <Ban className="h-4 w-4" /> Cancel
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={!r.can_edit}
                title={!r.can_edit ? "Only a pending request is edited by its requester or a task manager." : undefined}
                asChild={!!r.can_edit}
              >
                {r.can_edit ? (
                  <Link to={`/teams/tasks/requests/${r.id}/edit`}>
                    <Pencil className="h-4 w-4" /> Edit
                  </Link>
                ) : (
                  <>
                    <Pencil className="h-4 w-4" /> Edit
                  </>
                )}
              </Button>
            </>
          )
        }
      >
        {r && <>
          <Pipeline title="Request progress" label="Request progress" steps={pathSteps(["pending", "approved", "resolved"], r.status, { labels: { pending: "Asked" } })} />
          <Panel title="Why it is needed">
            <Facts cols={2} items={[["Reason", r.reason], ["What happens if it is late", r.impact]]} />
          </Panel>
          {(r.decision_note || r.actions_taken) && <Panel title="Answer">
            <Facts cols={2} items={[["Decision note", r.decision_note], ["What was done", r.actions_taken]]} />
          </Panel>}
        </>}
        {r && reasonMode && (
          <ReasonDialog
            title={
              reasonMode === "decline"
                ? `Decline ${r.request_no}`
                : reasonMode === "resolve"
                  ? `Resolve ${r.request_no}`
                  : `Cancel ${r.request_no}`
            }
            submit={reasonMode === "decline" ? "Decline" : reasonMode === "resolve" ? "Mark resolved" : "Cancel request"}
            destructive={reasonMode !== "resolve"}
            optional={reasonMode === "cancel"}
            label={reasonMode === "resolve" ? "Actions taken" : "Reason / note"}
            onClose={() => setReasonMode(null)}
            onSubmit={async (text, idempotencyKey) => {
              const body = reasonMode === "resolve" ? { actions: text } : { note: text || undefined };
              const res = await api.post(`/work-requests/${r.id}/${reasonMode}`, body, { idempotencyKey });
              setReasonMode(null);
              void reload();
              return res;
            }}
          />
        )}
      </RecordDrawer>
    </RecordRoute>
  );
}
