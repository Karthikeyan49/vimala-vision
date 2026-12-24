import { useNavigate } from "react-router-dom";

import { MachineForm } from "@/pages/Machines";

/**
 * Add Asset — the inward form at its own address.
 *
 * The two list pages used to render this form themselves, as a dialog stretched
 * to the full viewport over the list they were standing on. That gave the user
 * a page that behaved like a popup: two scrollbars for one axis, no back
 * control, and a second dialog stacking on top whenever a picker opened.
 *
 * Stock no longer comes through this physical-asset form. Its own page selects
 * an existing catalogue item and adds quantity manually.
 */
export default function MachineFormPage() {
  const navigate = useNavigate();
  const back = "/inventory/assets";

  return (
    <MachineForm
      open
      pageMode
      defaultClass="asset"
      // Cancel and the back control both mean "leave without saving".
      onOpenChange={(v) => { if (!v) navigate(back, { replace: true }); }}
      onSuccess={() => navigate(back, { replace: true })}
    />
  );
}
