import { useState } from "react";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { NewMeetingDialog } from "./TeamReports";
import type { StaffOption } from "./shared";

const BACK_TO = "/teams/reports?tab=meetings";

/** TM-09 — Create a meeting with decision tasks (/teams/reports/meetings/new) on a page of its own. */
export default function MeetingFormPage() {
  const { user } = useAuth();
  const nav = useFormRouteNav(BACK_TO);
  const staffOptions = useFetch<StaffOption[]>("/tasks/people");
  const myStaff = (staffOptions.data ?? []).find((s) => s.user_id === user?.user_id) ?? null;
  const [dirty, setDirty] = useState(false);

  if (staffOptions.loading && !staffOptions.data) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading staff directory…
      </p>
    );
  }

  return (
    <FormRoute backTo={BACK_TO} backLabel="Meetings" code="TM-09" dirty={dirty}>
      <NewMeetingDialog
        open
        onOpenChange={(o) => !o && nav.close()}
        staff={staffOptions.data ?? []}
        defaultChairId={myStaff?.id ?? null}
        onCreated={(m) => nav.saved(m.id)}
        onDirtyChange={setDirty}
      />
    </FormRoute>
  );
}
