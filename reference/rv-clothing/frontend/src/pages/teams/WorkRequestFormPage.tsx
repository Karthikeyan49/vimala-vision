import { useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { WorkRequestDialog } from "./Tasks";
import type { TaskDetail } from "./shared";

/** TM-08 — Raise a work request (/teams/tasks/requests/new). */
export default function WorkRequestFormPage() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const rawTaskId = Number(searchParams.get("task") || 0);
  const taskId = Number.isInteger(rawTaskId) && rawTaskId > 0 ? rawTaskId : null;
  const stateLabel = (location.state as { taskLabel?: string } | null)?.taskLabel ?? null;
  const taskRes = useRecord<TaskDetail>("/tasks", taskId && !stateLabel ? taskId : null);
  const taskLabel = stateLabel ?? (taskRes.data ? `${taskRes.data.task_no} · ${taskRes.data.title}` : taskId ? `Task #${taskId}` : null);

  const backTo = taskId ? `/teams/tasks?open=${taskId}` : "/teams/tasks?tab=requests";
  const nav = useFormRouteNav(backTo);
  const [dirty, setDirty] = useState(false);
  const savedRef = useRef(false);

  return (
    <FormRoute backTo={backTo} backLabel="My work & tasks" code="TM-08" dirty={dirty}>
      <WorkRequestDialog
        open
        onOpenChange={(o) => {
          if (o) return;
          // Leave the form after saving too: staying here let a second click save it twice.
          if (savedRef.current) nav.goTo(backTo);
          else nav.close();
        }}
        taskId={taskId}
        taskLabel={taskLabel}
        onSaved={() => {
          savedRef.current = true;
        }}
        onDirtyChange={setDirty}
      />
    </FormRoute>
  );
}
