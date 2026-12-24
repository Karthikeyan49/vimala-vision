import { useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useAuth } from "@/contexts/AuthContext";
import { RequestDialog } from "./Leave";

/** TM-06 — Put in leave for someone (/teams/leave/new) or ask for own leave (/staff-app/leave/new or /teams/leave/new?self=1). */
export default function LeaveFormPage() {
  const { can } = useAuth();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const isPhone = location.pathname.startsWith("/staff-app/");
  const canForOthers = can(["leave.approve", "attendance.manage"]);
  const self = isPhone || searchParams.get("self") === "1" || !canForOthers;
  const backTo = self ? "/staff-app/me" : "/teams/leave";
  const nav = useFormRouteNav(backTo);
  const [dirty, setDirty] = useState(false);
  const savedIdRef = useRef<number | null>(null);
  const savedRef = useRef(false);

  return (
    <FormRoute backTo={backTo} backLabel={self ? "Me" : "Leave"} code="TM-06" dirty={dirty}>
      <RequestDialog
        self={self}
        onClose={() => {
          if (savedRef.current) {
            // Leave the form after saving: staying here let a second click save it twice.
            const id = savedIdRef.current;
            nav.goTo(id ? `${self ? "/staff-app/leave" : "/teams/leave"}/${id}` : backTo);
          } else {
            nav.close();
          }
        }}
        onDone={(id) => {
          savedRef.current = true;
          savedIdRef.current = id ?? null;
        }}
        onDirtyChange={setDirty}
      />
    </FormRoute>
  );
}
