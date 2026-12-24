import { useSearchParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { HostelBookingDialog } from "./HostelBookingDialog";

/** SL-12 — A parent's hostel booking (/sales/collections/book?loc=ID) on a page of its own; the slip prints after saving. */
export default function HostelBookingPage() {
  const [params] = useSearchParams();
  const loc = Number(params.get("loc")) || null;
  const back = loc ? `/sales/dispatch?view=collections&location_id=${loc}` : "/sales/dispatch?view=collections";
  const nav = useFormRouteNav(back);
  return (
    <FormRoute backTo={back} backLabel="Dispatch & Collections · Collection desk" code="SL-12">
      <HostelBookingDialog open defaultLoc={loc} onClose={nav.close} onBooked={() => nav.saved(null)} />
    </FormRoute>
  );
}
