import { useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { SegmentedControl } from "@/components/forms";
import { PrintLayout, type PrintPaper } from "@/components/PrintLayout";
import { useBusinessProfile } from "@/hooks/useBusinessProfile";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { billBody, fromServer, type ServerBillCopy } from "@/lib/pos/receipt";

/** A counter bill from the server's copy, on an A5 or A4 sheet (no new bill, no stock movement — UAT-19). */
export default function BillPrint() {
  const { id } = useParams();
  const { data: b, loading, error } = useLoad(() => api.get<ServerBillCopy>(`/pos/bills/${id}`), [id]);
  const logo = useBusinessProfile()?.logo;
  const [paper, setPaper] = useState<PrintPaper>("A5");
  // lib/pos/receipt escapes every text of the bill.
  const html = useMemo(() => (b ? billBody(fromServer(b, logo), paper) : ""), [b, logo, paper]);
  return (
    <PrintLayout title={b ? `Bill ${b.bill_no}` : "Bill"} paper={paper} backTo="/sales/pos?tab=bills" loading={loading} error={error}
      actions={<SegmentedControl ariaLabel="Paper" size="sm" fullWidth={false} value={paper} onChange={setPaper} options={[{ value: "A5", label: "A5" }, { value: "A4", label: "A4" }]} />}>
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </PrintLayout>
  );
}
