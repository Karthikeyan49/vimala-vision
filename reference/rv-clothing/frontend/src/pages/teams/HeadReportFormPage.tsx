import { useState } from "react";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { NewReportDialog } from "./TeamReports";
import type { Department, StaffOption } from "./shared";

const BACK_TO = "/teams/reports";

/** TM-09 — Create a head report (/teams/reports/head/new) on a page of its own. */
export default function HeadReportFormPage() {
  const { user } = useAuth();
  const nav = useFormRouteNav(BACK_TO);
  const staffOptions = useFetch<StaffOption[]>("/tasks/people");
  const myStaff = (staffOptions.data ?? []).find((s) => s.user_id === user?.user_id) ?? null;
  const [dirty, setDirty] = useState(false);

  if (staffOptions.loading && !staffOptions.data) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading staff profile…
      </p>
    );
  }

  return (
    <FormRoute backTo={BACK_TO} backLabel="Head reports & meetings" code="TM-09" dirty={dirty}>
      <NewReportDialog
        open
        onOpenChange={(o) => !o && nav.close()}
        defaultDepartment={(myStaff?.department as Department | undefined) ?? "sales"}
        onCreated={(r) => nav.saved(r.id)}
        onDirtyChange={setDirty}
      />
    </FormRoute>
  );
}
