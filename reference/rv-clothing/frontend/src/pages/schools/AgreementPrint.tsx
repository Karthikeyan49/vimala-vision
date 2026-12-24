import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader } from "@/components/PrintLayout";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useBusinessProfile } from "@/hooks/useBusinessProfile";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { qty, UOM_LONG } from "@/lib/units";
import { BRAND } from "@/brand";
import type { AgreementDetail } from "./Agreements";

export default function AgreementPrint() {
  const { id } = useParams<{ id: string }>();
  const { business } = useReference();
  const profile = useBusinessProfile();
  const [data, setData] = useState<AgreementDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    setError(null);
    api
      .get<AgreementDetail>(`/school-agreements/${id}`)
      .then((r) => setData(r.data))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, [id]);

  const ourName = profile?.print_name || business?.name || BRAND.name;
  const planned = data ? Math.ceil(data.expected_strength * (1 + data.buffer_pct / 100)) : 0;

  return (
    <PrintLayout
      title={data ? `School Agreement · ${data.agreement_no}` : "School Agreement"}
      paper="A4"
      backTo={data ? `/schools/agreements/${data.id}` : "/schools/agreements"}
      loading={loading}
      error={error}
    >
      {data && (
        <div className="space-y-5 text-xs text-foreground">
          <PrintShopHeader heading="School Uniform Agreement">
            <p>
              <span className="text-muted-foreground">Agreement no.: </span>
              <span className="font-mono font-bold">{data.agreement_no}</span>
            </p>
            <p>
              <span className="text-muted-foreground">Status: </span>
              <span className="font-semibold uppercase">{data.state}</span>
            </p>
            <p>
              <span className="text-muted-foreground">Period: </span>
              {formatDate(data.start_date)} to {formatDate(data.end_date)}
            </p>
          </PrintShopHeader>

          {data.state === "cancelled" && (
            <p className="rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive">
              <strong>Cancelled</strong>
              {data.cancelled_by_name ? ` by ${data.cancelled_by_name}` : ""}
              {data.cancelled_at ? ` on ${formatDateTime(data.cancelled_at)}` : ""}
              {data.cancel_reason ? `: ${data.cancel_reason}` : ""}
            </p>
          )}

          <div className="grid grid-cols-2 gap-6 border-b border-border pb-4">
            <div className="space-y-1">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">School</p>
              <p className="text-sm font-bold">{data.school_name}</p>
              <p className="font-mono text-[11px] text-muted-foreground">Code: {data.school_code}</p>
              {data.party_name && (
                <p>
                  <span className="text-muted-foreground">Billing contact: </span>
                  <span className="font-medium">{data.party_name}</span>
                </p>
              )}
            </div>
            <div className="space-y-1 text-right">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Renewal</p>
              <p>
                <span className="text-muted-foreground">Renewed from: </span>
                <span className="font-mono">{data.renewed_from_no ?? "—"}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Renewed as: </span>
                <span className="font-mono">{data.renewed_to_no ?? "—"}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Price rules: </span>
                {data.rates_applied_at ? `Applied ${formatDateTime(data.rates_applied_at)}` : "Not applied"}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-3 rounded border border-border bg-muted/20 p-3">
            <div>
              <p className="text-[10px] uppercase text-muted-foreground">Period</p>
              <p className="font-semibold">
                {formatDate(data.start_date)} – {formatDate(data.end_date)}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase text-muted-foreground">Students expected</p>
              <p className="text-sm font-bold tabular-nums">{data.expected_strength.toLocaleString("en-IN")}</p>
              <p className="text-[10px] text-muted-foreground">
                +{data.buffer_pct}% buffer ({planned.toLocaleString("en-IN")} planned)
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase text-muted-foreground">Sets per student</p>
              <p className="text-sm font-bold tabular-nums">{data.sets_per_student}</p>
            </div>
            <div className="text-right">
              <p className="text-[10px] uppercase text-muted-foreground">Estimated value</p>
              <p className="text-sm font-bold tabular-nums">{data.est_value ? inr(data.est_value) : "—"}</p>
              {!!data.lines_without_estimate && (
                <p className="text-[10px] text-muted-foreground">
                  {data.lines_without_estimate} item{data.lines_without_estimate === 1 ? "" : "s"} without estimate
                </p>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Agreed items and rates (including rates per size)
            </h2>
            <table className="w-full border-collapse text-[11px]">
              <thead>
                <tr className="border-y border-border bg-muted/40 text-left">
                  <th className="w-8 px-2 py-1.5">#</th>
                  <th className="px-2 py-1.5">Item</th>
                  <th className="px-2 py-1.5">Size</th>
                  <th className="px-2 py-1.5">Unit</th>
                  <th className="px-2 py-1.5 text-right">Agreed rate</th>
                  <th className="px-2 py-1.5 text-right">Est. qty</th>
                  <th className="px-2 py-1.5 text-right">Est. value</th>
                </tr>
              </thead>
              <tbody>
                {data.lines.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="border-b border-border px-2 py-4 text-center text-muted-foreground">
                      No items listed on this agreement.
                    </td>
                  </tr>
                ) : (
                  data.lines.map((l, idx) => (
                    <tr key={l.id} className="border-b border-border">
                      <td className="px-2 py-1.5 font-mono text-muted-foreground">{idx + 1}</td>
                      <td className="px-2 py-1.5">
                        <span className="font-medium">{l.item_name}</span>
                        <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">{l.sku}</span>
                      </td>
                      <td className="px-2 py-1.5 font-medium">
                        {l.size ? `Size ${l.size}` : "All sizes"}
                      </td>
                      <td className="px-2 py-1.5 text-muted-foreground">{UOM_LONG[l.uom] ?? l.uom}</td>
                      <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{inr(l.rate)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">
                        {l.est_qty !== null ? qty(l.est_qty, l.uom) : "—"}
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">
                        {l.est_qty !== null ? inr(l.rate * l.est_qty) : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {!!data.est_value && (
                <tfoot>
                  <tr className="border-b border-foreground/30 bg-muted/30 font-bold">
                    <td colSpan={6} className="px-2 py-1.5 text-right">Total estimated value</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{inr(data.est_value)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          <div className="space-y-3">
            <div className="rounded border border-border p-3">
              <h2 className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Terms and conditions
              </h2>
              <p className="whitespace-pre-wrap leading-relaxed">{data.terms || "—"}</p>
            </div>
            <div className="rounded border border-border p-3">
              <h2 className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Notes
              </h2>
              <p className="whitespace-pre-wrap leading-relaxed">{data.notes || "—"}</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-12 pt-10 text-[11px]">
            <div>
              <p>For <strong>{data.school_name}</strong></p>
              <div className="h-12" />
              <p className="border-t border-foreground/40 pt-1">Authorised signatory (School)</p>
              <p className="mt-1 text-[10px] text-muted-foreground">Name, designation, date &amp; school seal</p>
            </div>
            <div className="text-right">
              <p>For <strong>{ourName}</strong></p>
              <div className="h-12" />
              <p className="border-t border-foreground/40 pt-1">{profile?.authorised_signatory || "Authorised signatory"}</p>
              <p className="mt-1 text-[10px] text-muted-foreground">Name, date &amp; company seal</p>
            </div>
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
