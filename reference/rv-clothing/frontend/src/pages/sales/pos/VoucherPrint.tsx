import { useParams } from "react-router-dom";
import { PrintLayout } from "@/components/PrintLayout";
import { useBusinessProfile } from "@/hooks/useBusinessProfile";
import { useLoad } from "@/hooks/useLoad";
import { api } from "@/lib/api/admin";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { canEncode, code128Svg } from "@/lib/barcode/code128";

interface Voucher {
  code: string; amount: number; balance: number; status: string; issued_at: string; expires_on: string | null; customer_name: string | null; customer_phone: string | null;
  location_name: string; return_no: string | null; source_bill_no: string | null; business: { name: string | null; address: string | null; phone: string | null; gstin: string | null };
}

/** The credit voucher slip handed to the customer, at receipt width. */
export default function VoucherPrint() {
  const { id } = useParams();
  const { data: v, loading, error } = useLoad(() => api.get<Voucher>(`/vouchers/${id}`), [id]);
  const logo = useBusinessProfile()?.logo;
  return (
    <PrintLayout title={v ? `Voucher ${v.code}` : "Voucher"} paper="A5" backTo="/sales/shifts?view=vouchers" loading={loading} error={error}>
      {v && (
        <div className="mx-auto max-w-[19rem] space-y-2 text-center font-mono text-xs">
          {logo && <img src={logo} alt="" className="mx-auto max-h-14 max-w-[60%] object-contain grayscale" />}
          <p className="text-base font-bold">{v.business.name}</p><p>{v.business.address}</p>{v.business.phone && <p>{v.business.phone}</p>}
          <div className="border-y-2 border-dashed py-3">
            <p className="text-sm font-bold">CREDIT VOUCHER</p>
            <p className="my-2 text-3xl font-bold tracking-widest">{v.code}</p>
            {canEncode(v.code) && (
              <div className="mx-auto my-2 max-w-[16rem]" dangerouslySetInnerHTML={{ __html: code128Svg(v.code, { height: "12mm" }) }} />
            )}
            <p className="text-lg font-bold">{inr(v.status === "active" ? v.balance : v.amount)}</p>
            {v.balance < v.amount && v.status === "active" && <p>(balance of {inr(v.amount)})</p>}
            {v.status !== "active" && <p className="font-bold uppercase">{v.status}</p>}
          </div>
          {v.customer_name && <p>For {v.customer_name}{v.customer_phone ? ` · ${v.customer_phone}` : ""}</p>}
          <p>Issued {formatDateTime(v.issued_at)} at {v.location_name}</p>
          {(v.return_no || v.source_bill_no) && <p>Against {v.return_no ? `return ${v.return_no}` : `bill ${v.source_bill_no}`}</p>}
          <p className="font-bold">{v.expires_on ? `Valid till ${formatDate(v.expires_on)}` : "No expiry"}</p>
          <p className="border-t border-dashed pt-1">Use it at any of our counters. Part of it may be used; the rest stays on the voucher. Not exchangeable for cash.</p>
        </div>
      )}
    </PrintLayout>
  );
}
