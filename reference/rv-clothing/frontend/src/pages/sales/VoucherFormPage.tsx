import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { IssueDialog } from "./Vouchers";

/** SL-08 — Issue a credit voucher (/sales/vouchers/new) on a page of its own; the voucher prints and opens in the list. */
export default function VoucherFormPage() {
  const nav = useFormRouteNav("/sales/shifts?view=vouchers");
  return (
    <FormRoute backTo="/sales/shifts?view=vouchers" backLabel="Counter & Cash · Credit vouchers" code="SL-08">
      <IssueDialog onClose={nav.close} onDone={(id) => { if (id) { window.open(`/print/vouchers/${id}`, "_blank"); nav.saved(id); } else { nav.close(); } }} />
    </FormRoute>
  );
}
