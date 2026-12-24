import { BRAND } from "@/brand";
import type { ReactNode } from "react";
import { INVOICE_COPY_LABELS, useBusinessProfile } from "@/hooks/useBusinessProfile";
import { amountInWords } from "@/lib/amountInWords";
import { formatDate, inr } from "@/lib/format";
import { qty } from "@/lib/units";

/** The blocks every GST document prints (tax invoice, credit note, order confirmation / proforma, delivery challan). */

export interface DocBusiness {
  name: string | null; trade_name: string | null; address: string | null; phone: string | null; email: string | null; website: string | null; gstin: string | null; pan: string | null;
  state_code: string; state_label: string; bank: { name: string | null; account: string | null; ifsc: string | null; branch: string | null }; upi_id: string | null;
  terms: string | null; declaration: string | null; signatory: string | null; footer: string | null; copies: number; paper: string;
}
export interface DocBuyer {
  id: number | null; name: string; address: string | null; shipping_address: string | null; gstin: string | null; pan: string | null; gst_registration: string;
  state_code: string; state_label: string; state_known: boolean; mobile: string | null; email: string | null; contact_person: string | null;
}
export interface DocLine {
  sr: number; description: string; size: string | null; sku: string; printed_name: string | null; hsn: string | null; uom: string; qty: number; rate: number; discount_pct: number;
  gross: number; discount: number; order_discount?: number; taxable: number; tax_rate: number; tax: number; total: number;
  cgst_rate: number; cgst: number; sgst_rate: number; sgst: number; igst_rate: number; igst: number; received_qty?: number | null;
}
export interface DocHsn { hsn: string | null; tax_rate: number; cgst_rate: number; sgst_rate: number; igst_rate: number; qty: number; taxable: number; cgst: number; sgst: number; igst: number; tax: number }
export interface DocTotals { gross: number; discount: number; taxable: number; cgst: number; sgst: number; igst: number; tax: number; total: number; qty: number }
export interface DocTransport {
  dispatch_no: string; dispatch_date: string | null; transporter: string | null; transporter_id_no: string | null; transporter_phone: string | null;
  vehicle_no: string | null; lr_no: string | null; lr_date: string | null; distance_km: number | null; ewb_no: string | null; ewb_date: string | null; tracking_no: string | null;
}

/** Prints the document once per copy, each with its label, a page apart (invoice labels unless told otherwise). */
export function Copies({ count, labels = INVOICE_COPY_LABELS, children }: { count: number; labels?: readonly string[]; children: (label: string | null) => ReactNode }) {
  const n = Math.max(1, Math.min(labels.length, count || 1));
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} style={i < n - 1 ? { breakAfter: "page", pageBreakAfter: "always" } : undefined} className={i < n - 1 ? "mb-10 border-b border-dashed pb-10 print:mb-0 print:border-0 print:pb-0" : undefined}>
          {children(n > 1 ? labels[i] : null)}
        </div>
      ))}
    </>
  );
}

export function Letterhead({ business, title, copyLabel, children }: { business: DocBusiness; title: string; copyLabel?: string | null; children?: ReactNode }) {
  const profile = useBusinessProfile();
  const logo = profile && (profile.logo || BRAND.markSrc);
  return (
    <div className="flex items-start justify-between gap-4 border-b-2 border-foreground pb-3">
      <div className="flex min-w-0 items-start gap-3">
      {logo && <img src={logo} alt="" className="h-14 w-14 shrink-0 object-contain" />}
      <div className="min-w-0">
        <p className="text-xl font-bold leading-tight">{business.name}</p>
        {business.trade_name && business.trade_name !== business.name && <p className="text-xs">Trade name: {business.trade_name}</p>}
        <p className="whitespace-pre-line text-xs">{business.address}</p>
        <p className="text-xs">{[business.phone, business.email, business.website].filter(Boolean).join(" · ")}</p>
        <p className="text-xs">{business.gstin ? <>GSTIN <strong className="font-mono">{business.gstin}</strong> · </> : null}{business.pan ? `PAN ${business.pan} · ` : ""}State {business.state_label}</p>
      </div>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-lg font-bold uppercase tracking-wide">{title}</p>
        {copyLabel && <p className="text-[11px] font-semibold uppercase text-muted-foreground">{copyLabel}</p>}
        <div className="mt-1 space-y-0.5 text-xs">{children}</div>
      </div>
    </div>
  );
}

export function PartyBlocks({ buyer, billLabel = "Bill to", shipLabel = "Ship to", extra }: { buyer: DocBuyer; billLabel?: string; shipLabel?: string; extra?: ReactNode }) {
  const ship = buyer.shipping_address && buyer.shipping_address !== buyer.address ? buyer.shipping_address : null;
  return (
    <div className="grid grid-cols-2 gap-4 border-b pb-3 text-xs">
      <div>
        <p className="font-semibold uppercase text-muted-foreground">{billLabel}</p>
        <p className="text-sm font-semibold">{buyer.name}</p>
        {buyer.address && <p className="whitespace-pre-line">{buyer.address}</p>}
        <p>{[buyer.mobile, buyer.email].filter(Boolean).join(" · ")}</p>
        <p>{buyer.gstin ? <>GSTIN <strong className="font-mono">{buyer.gstin}</strong></> : "Unregistered"}{buyer.pan && !buyer.gstin ? ` · PAN ${buyer.pan}` : ""}</p>
        <p>State {buyer.state_label} ({buyer.state_code})</p>
      </div>
      <div>
        <p className="font-semibold uppercase text-muted-foreground">{shipLabel}</p>
        <p className="whitespace-pre-line">{ship ?? buyer.address ?? buyer.name}</p>
        {extra}
      </div>
    </div>
  );
}

/** Line table: HSN, quantity, rate, discount, taxable value and the tax columns of the place of supply. */
export function LinesTable({ lines, intra, valueColumns = true, receivedColumn = false }: { lines: DocLine[]; intra: boolean; valueColumns?: boolean; receivedColumn?: boolean }) {
  const anyDisc = lines.some((l) => l.discount > 0 || (l.order_discount ?? 0) > 0);
  const th = "border px-1.5 py-1 font-semibold";
  const td = "border px-1.5 py-1 align-top";
  return (
    <table className="w-full border-collapse text-[11px]">
      <thead className="bg-muted/60">
        <tr>
          <th className={`${th} w-6 text-left`}>#</th><th className={`${th} text-left`}>Description</th><th className={`${th} text-left`}>HSN</th>
          <th className={`${th} text-right`}>Qty</th>
          {receivedColumn && <th className={`${th} text-right`}>Received</th>}
          {valueColumns && <>
            <th className={`${th} text-right`}>Rate</th>
            {anyDisc && <th className={`${th} text-right`}>Discount</th>}
            <th className={`${th} text-right`}>Taxable</th>
            {intra ? <><th className={`${th} text-right`}>CGST</th><th className={`${th} text-right`}>SGST</th></> : <th className={`${th} text-right`}>IGST</th>}
            <th className={`${th} text-right`}>Amount</th>
          </>}
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.sr}>
            <td className={td}>{l.sr}</td>
            <td className={td}>{l.description}{l.size ? ` · ${l.size}` : ""}{l.printed_name ? ` — “${l.printed_name}”` : ""}<span className="block font-mono text-[10px] text-muted-foreground">{l.sku}</span></td>
            <td className={`${td} font-mono`}>{l.hsn ?? ""}</td>
            <td className={`${td} text-right tabular-nums`}>{qty(l.qty, l.uom)}</td>
            {receivedColumn && <td className={`${td} text-right tabular-nums`}>{l.received_qty !== null && l.received_qty !== undefined ? qty(l.received_qty, l.uom) : ""}</td>}
            {valueColumns && <>
              <td className={`${td} text-right tabular-nums`}>{inr(l.rate)}</td>
              {anyDisc && <td className={`${td} text-right tabular-nums`}>{l.discount + (l.order_discount ?? 0) > 0 ? inr(l.discount + (l.order_discount ?? 0)) : ""}{l.discount_pct ? <span className="block text-[10px] text-muted-foreground">{l.discount_pct}%</span> : null}</td>}
              <td className={`${td} text-right tabular-nums`}>{inr(l.taxable)}</td>
              {intra
                ? <><td className={`${td} text-right tabular-nums`}>{inr(l.cgst)}<span className="block text-[10px] text-muted-foreground">{l.cgst_rate}%</span></td><td className={`${td} text-right tabular-nums`}>{inr(l.sgst)}<span className="block text-[10px] text-muted-foreground">{l.sgst_rate}%</span></td></>
                : <td className={`${td} text-right tabular-nums`}>{inr(l.igst)}<span className="block text-[10px] text-muted-foreground">{l.igst_rate}%</span></td>}
              <td className={`${td} text-right font-medium tabular-nums`}>{inr(l.total)}</td>
            </>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function HsnSummary({ rows, intra }: { rows: DocHsn[]; intra: boolean }) {
  if (!rows.length) return null;
  const th = "border px-1.5 py-0.5 font-semibold";
  const td = "border px-1.5 py-0.5 text-right tabular-nums";
  return (
    <table className="w-full border-collapse text-[10px]">
      <thead className="bg-muted/60"><tr>
        <th className={`${th} text-left`}>HSN</th><th className={`${th} text-right`}>Qty</th><th className={`${th} text-right`}>Taxable value</th>
        {intra ? <><th className={`${th} text-right`}>CGST</th><th className={`${th} text-right`}>SGST</th></> : <th className={`${th} text-right`}>IGST</th>}
        <th className={`${th} text-right`}>Total tax</th>
      </tr></thead>
      <tbody>{rows.map((h) => (
        <tr key={`${h.hsn}|${h.tax_rate}`}>
          <td className="border px-1.5 py-0.5 font-mono">{h.hsn ?? "—"}</td><td className={td}>{qty(h.qty)}</td><td className={td}>{inr(h.taxable)}</td>
          {intra ? <><td className={td}>{inr(h.cgst)} @ {h.cgst_rate}%</td><td className={td}>{inr(h.sgst)} @ {h.sgst_rate}%</td></> : <td className={td}>{inr(h.igst)} @ {h.igst_rate}%</td>}
          <td className={td}>{inr(h.tax)}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

/** The right-hand money block: label / amount rows, the last one bold. */
export function TotalsBlock({ rows }: { rows: [string, number | null | undefined, ("bold" | "muted")?][] }) {
  return (
    <div className="ml-auto w-full max-w-xs space-y-0.5 text-xs">
      {rows.filter(([, v]) => v !== null && v !== undefined).map(([label, v, style]) => (
        <div key={label} className={`flex justify-between gap-4 ${style === "bold" ? "border-t pt-1 text-sm font-bold" : style === "muted" ? "text-muted-foreground" : ""}`}>
          <span>{label}</span><span className="tabular-nums">{inr(v as number)}</span>
        </div>
      ))}
    </div>
  );
}

export function InWords({ amount, label = "Amount in words" }: { amount: number; label?: string }) {
  return <p className="text-xs"><span className="text-muted-foreground">{label}: </span><strong>{amountInWords(amount)}</strong></p>;
}

export function TransportBlock({ t }: { t: DocTransport | null }) {
  if (!t) return null;
  const facts: [string, ReactNode][] = [
    ["Dispatch", `${t.dispatch_no}${t.dispatch_date ? ` · ${formatDate(t.dispatch_date)}` : ""}`],
    ["Transporter", [t.transporter, t.transporter_id_no].filter(Boolean).join(" · ") || null],
    ["Vehicle", t.vehicle_no], ["LR / docket", t.lr_no ? `${t.lr_no}${t.lr_date ? ` · ${formatDate(t.lr_date)}` : ""}` : t.tracking_no],
    ["Distance", t.distance_km ? `${t.distance_km} km` : null],
    ["E-way bill", t.ewb_no ? <strong key="e" className="font-mono">{t.ewb_no}{t.ewb_date ? ` · ${formatDate(t.ewb_date)}` : ""}</strong> : null],
  ];
  const shown = facts.filter(([, v]) => v);
  if (shown.length <= 1) return null;
  return (
    <div className="grid grid-cols-3 gap-x-4 gap-y-0.5 rounded border px-3 py-2 text-[11px]">
      {shown.map(([k, v]) => <p key={k}><span className="text-muted-foreground">{k}: </span>{v}</p>)}
    </div>
  );
}

/** Bank and UPI details, terms, declaration and the signature box. */
export function DocFooter({ business, showBank = true, declaration }: { business: DocBusiness; showBank?: boolean; declaration?: string | null }) {
  const bank = business.bank;
  const hasBank = showBank && (bank.account || business.upi_id);
  const decl = declaration ?? business.declaration;
  return (
    <div className="space-y-3 text-[11px]">
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1">
          {hasBank && (
            <div>
              <p className="font-semibold uppercase text-muted-foreground">Pay to</p>
              {bank.account && <p>{bank.name ?? "Bank"} · A/c <span className="font-mono">{bank.account}</span>{bank.ifsc ? <> · IFSC <span className="font-mono">{bank.ifsc}</span></> : null}{bank.branch ? ` · ${bank.branch}` : ""}</p>}
              {business.upi_id && <p>UPI <span className="font-mono">{business.upi_id}</span></p>}
            </div>
          )}
          {business.terms && <div><p className="font-semibold uppercase text-muted-foreground">Terms</p><p className="whitespace-pre-line">{business.terms}</p></div>}
          {decl && <div><p className="font-semibold uppercase text-muted-foreground">Declaration</p><p className="whitespace-pre-line">{decl}</p></div>}
        </div>
        <div className="flex flex-col items-end justify-between text-right">
          <p>For <strong>{business.name}</strong></p>
          <div className="pt-12"><p className="border-t px-6 pt-1">{business.signatory ?? "Authorised signatory"}</p></div>
        </div>
      </div>
      {business.footer && <p className="border-t pt-2 text-center text-muted-foreground">{business.footer}</p>}
    </div>
  );
}
