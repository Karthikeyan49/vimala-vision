import { useEffect, useMemo, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { TaskFormDialog, type TaskParentPrefill } from "./Tasks";
import type { StaffOption, TaskDetail } from "./shared";

const BACK_TO = "/teams/tasks";

/** TM-08 — Create task (/teams/tasks/new, optional ?parent=id) and edit task (/teams/tasks/:id/edit). */
export default function TaskFormPage() {
  const params = useParams();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const parentId = !editId && Number(searchParams.get("parent")) > 0 ? Number(searchParams.get("parent")) : null;
  const stateParent = (location.state as { parent?: TaskParentPrefill } | null)?.parent ?? null;

  const nav = useFormRouteNav(BACK_TO);
  const { data: task, loading, error } = useRecord<TaskDetail>("/tasks", editId);
  const {
    data: parentRecord,
    loading: parentLoading,
    error: parentError,
  } = useRecord<TaskDetail>("/tasks", !stateParent ? parentId : null);
  const staffOptions = useFetch<StaffOption[]>("/tasks/people");
  const [dirty, setDirty] = useState(false);

  const parentTask = useMemo<TaskParentPrefill | null>(
    () =>
      stateParent
      ?? (parentRecord
        ? {
            id: parentRecord.id,
            task_no: parentRecord.task_no,
            title: parentRecord.title,
            department: parentRecord.department,
            head_staff_id: parentRecord.head_staff_id,
          }
        : null),
    [stateParent, parentRecord],
  );

  useEffect(() => {
    if (task) setTabTitle(location.pathname, `Edit ${task.task_no}`);
    else if (parentTask) setTabTitle(location.pathname, `Subtask of ${parentTask.task_no}`);
  }, [location.pathname, task, parentTask]);

  if (editId && !task) {
    return error
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading task…</p>;
  }

  if (!editId && parentId && !parentTask) {
    return parentError
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{parentError}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{parentLoading && <Loader2 className="h-4 w-4 animate-spin" />} Loading parent task…</p>;
  }

  return (
    <FormRoute backTo={BACK_TO} backLabel="My work & tasks" code="TM-08" dirty={dirty}>
      <TaskFormDialog
        key={editId ?? (parentTask?.id ?? "new")}
        open
        onOpenChange={(o) => !o && nav.close()}
        task={editId ? task! : null}
        parentTask={parentTask}
        staff={staffOptions.data ?? []}
        onSaved={(saved) => nav.saved(saved?.id ?? editId ?? undefined)}
        onDirtyChange={setDirty}
      />
    </FormRoute>
  );
}
