import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { ChoiceChips, NumberStepper } from "@/components/forms";
import { Field } from "@/components/raymond/Field";
import { CameraScanButton } from "@/components/scan/CameraScanner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDateTime, inr } from "@/lib/format";
import type { PosDevice, PosExchange } from "@/lib/pos/store";
import { openPrintPreview } from "@/lib/printPreview";
import { qty } from "@/lib/units";

interface SoldBill { id: number; bill_no: string; billed_at: string; location_name: string; customer_name?: string | null; lines: { id: number; item_name: string; size: string | null; tier?: string | null; uom: string; qty: number; returned_qty: number; return_piece_codes?: string[] }[] }
interface Preview { value: number; offer_clawback: number; lines?: { source_line_id: number; value: number }[] }
type Back = "exchange" | "refund" | "voucher" | "none";
const labelOf = (l: SoldBill["lines"][number]) => [l.item_name, l.size, l.tier].filter(Boolean).join(" · ");

/**
 * Things coming back: the bill they were sold on, the items ticked, and what the customer gets for them. Exchange puts their value
 * on the bill being made; money back, a voucher or nothing is recorded here at once. Either way the pieces wait to be checked.
 */
export function ReturnDialog({ device, billNo = "", current = null, onExchange, onDone, onClose }: {
  device: Pick<PosDevice, "id" | "location_id">; billNo?: string; current?: PosExchange | null; onExchange: (x: PosExchange | null) => void; onDone?: () => void; onClose: () => void;
}) {
  const [no, setNo] = useState(current?.bill_no ?? billNo);
  const [bill, setBill] = useState<SoldBill | null>(null);
  const [finding, setFinding] = useState(false);
  const [back, setBack] = useState<Record<number, string>>(() => Object.fromEntries((current?.lines ?? []).map((l) => [l.source_line_id, String(l.qty)])));
  const [codes, setCodes] = useState<Record<number, string>>(() => Object.fromEntries((current?.lines ?? []).map((l) => [l.source_line_id, l.piece_codes?.join(" ") ?? ""])));
  const [get, setGet] = useState<Back>("exchange");
  const [f, setF] = useState({ reason: current?.reason ?? "size", condition: current?.condition ?? "to_check" as PosExchange["condition"], method: "cash", barcode: current?.barcode_present ?? null as boolean | null, allowed: current?.allowed_by ?? "" });
  const [preview, setPreview] = useState<Preview | null>(null);

  const find = useCallback(async (typed: string) => {
    const want = typed.trim().toUpperCase();
    if (!want) return;
    setFinding(true);
    try {
      const hits = (await api.get<{ id: number; bill_no: string }[]>("/pos/bills", { search: want, tab: "all", per_page: 5, for_return: 1 })).data ?? [];
      const hit = hits.find((b) => b.bill_no.toUpperCase() === want) ?? (hits.length === 1 ? hits[0] : null);
      if (!hit) { toast.error(`No bill ${want} here`); return; }
      setBill((await api.get<SoldBill>(`/pos/bills/${hit.id}`, { for_return: hit.bill_no })).data);
      setNo(hit.bill_no);
    } catch (e) { toast.error(errorMessage(e)); } finally { setFinding(false); }
  }, []);
  // Opened from a bill in the list, or again to change an exchange: the bill is known.
  useEffect(() => { if (no) void find(no); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const picked = useMemo(() => (bill?.lines ?? []).flatMap((l) => {
    const n = Number(back[l.id] || 0);
    return n > 0 ? [{ source_line_id: l.id, qty: n, piece_codes: (codes[l.id] ?? "").trim().toUpperCase().split(/[\s,]+/).filter(Boolean), label: labelOf(l), uom: l.uom }] : [];
  }), [bill, back, codes]);
  // Marked pieces come back one by one: the server wants the code of each before it says what they are worth.
  const missing = picked.reduce((n, p) => n + (bill?.lines.find((l) => l.id === p.source_line_id)?.return_piece_codes?.length ? Math.max(0, p.qty - p.piece_codes.length) : 0), 0);
  const key = JSON.stringify([bill?.id, picked.map((p) => [p.source_line_id, p.qty, p.piece_codes])]);
  useEffect(() => {
    setPreview(null);
    if (!bill || !picked.length || missing) return;
    let live = true;
    const t = window.setTimeout(() => {
      api.post<Preview>(`/pos/bills/${bill.id}/return-preview`, { lines: picked, location_id: device.location_id }).then((r) => { if (live) setPreview(r.data); }).catch((e) => { if (live) toast.error(errorMessage(e), { id: "return-preview" }); });
    }, 200);
    return () => { live = false; window.clearTimeout(t); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const exchange = get === "exchange";
  const title = bill ? `Return / exchange — ${bill.bill_no}` : "Return / exchange";
  return (
    <FormDialog open onOpenChange={(o) => { if (!o) onClose(); }} title={title} size="lg" description="What comes back waits to be checked before it is sold again." successMessage={exchange ? "" : undefined}
      submitLabel={exchange ? "Use on this bill" : "Record return"} disabled={!bill || !picked.length || missing > 0}
      confirmSubmit={exchange ? undefined : { title: `Record this return?`, body: `${get === "refund" ? `${inr(preview?.value ?? 0)} goes back to the customer by ${f.method === "upi" ? "UPI" : "cash"}.` : get === "voucher" ? `The customer gets a credit voucher for ${inr(preview?.value ?? 0)}.` : "The customer gets nothing back."} The pieces wait to be checked.`, confirmLabel: "Record return" }}
      onSubmit={async ({ idempotencyKey }) => {
        if (!bill || !picked.length) throw new Error("Tick what comes back.");
        if (exchange) {
          const { data } = await api.post<Required<Preview>>(`/pos/bills/${bill.id}/return-preview`, { lines: picked, location_id: device.location_id });
          if (data.offer_clawback > 0) toast.info(`Offer adjustment: ${inr(data.offer_clawback)}`);
          onExchange({ bill_id: bill.id, bill_no: bill.bill_no, reason: f.reason, condition: f.condition, credit: data.value, allowed_by: f.allowed, barcode_present: f.barcode,
            lines: picked.map((l) => ({ ...l, value: data.lines.find((x) => x.source_line_id === l.source_line_id)?.value ?? 0 })) });
          return null;
        }
        const r = await api.post<{ voucher?: { id: number } | null }>(`/pos/bills/${bill.id}/return`, { reason: f.reason, condition: f.condition, refund_type: get, refund_method: f.method, barcode_present: f.barcode, allowed_by: f.allowed, device_id: device.id, lines: picked }, { idempotencyKey });
        if (r.data?.voucher) openPrintPreview(`/print/vouchers/${r.data.voucher.id}`, "Credit voucher");
        onDone?.();
        return r;
      }}>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Bill number"><Input autoFocus={!no} data-own-enter="" className="w-56" placeholder="e.g. KS1-000123" value={no} onChange={(e) => setNo(e.target.value.toUpperCase())} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void find(no); } }} /></Field>
        <Button type="button" variant="field" disabled={finding || !no.trim()} onClick={() => void find(no)}>{finding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Find</Button>
        {bill && <p className="pb-2 text-sm text-muted-foreground">{formatDateTime(bill.billed_at)} · {bill.location_name}{bill.customer_name ? ` · ${bill.customer_name}` : ""}</p>}
      </div>
      {bill && <>
        <ul aria-label="Items on that bill" className="divide-y rounded-lg border">
          {bill.lines.map((l) => {
            const left = Math.max(0, +(l.qty - l.returned_qty).toFixed(3)), on = Number(back[l.id] || 0) > 0, name = labelOf(l);
            return (
              <li key={l.id} className="space-y-2 px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 max-sm:min-h-10"><Checkbox aria-label={name} checked={on} disabled={!left} onCheckedChange={(c) => setBack({ ...back, [l.id]: c ? String(left) : "" })} />
                    <span className="min-w-0"><span className="block break-words font-medium">{name}</span><span className="text-xs text-muted-foreground">{qty(l.qty, l.uom)} sold{l.returned_qty ? ` · ${qty(l.returned_qty, l.uom)} back already` : ""}</span></span></label>
                  {on && <NumberStepper aria-label={`How many of ${name}`} uom={l.uom} min={0} max={left} step={l.uom === "m" ? 0.5 : 1} value={back[l.id] ?? ""} onChange={(v) => setBack({ ...back, [l.id]: v })} className="w-32" />}
                </div>
                {on && !!l.return_piece_codes?.length && (
                  <Field label="Piece barcodes" hint={`Sold: ${l.return_piece_codes.join(", ")}`}>
                    <div className="flex min-w-0 items-center gap-2"><Input className="min-w-0 flex-1" value={codes[l.id] ?? ""} onChange={(e) => setCodes((c) => ({ ...c, [l.id]: e.target.value }))} placeholder="Scan or enter piece code(s)" />
                      <CameraScanButton continuous onScan={(code) => setCodes((c) => ({ ...c, [l.id]: [(c[l.id] ?? "").trim(), code].filter(Boolean).join(" ") }))} /></div>
                  </Field>
                )}
              </li>
            );
          })}
        </ul>
        <Field label="The customer gets" required><ChoiceChips value={get} onChange={(v) => setGet(v as Back)} options={[{ value: "exchange", label: "Exchange" }, { value: "refund", label: "Money back" }, { value: "voucher", label: "Credit voucher" }, { value: "none", label: "Nothing" }]} /></Field>
        {get === "refund" && <Field label="Paid back by" hint="What was paid by voucher or advance goes back there"><ChoiceChips value={f.method} onChange={(v) => setF({ ...f, method: String(v) })} options={[{ value: "cash", label: "Cash" }, { value: "upi", label: "UPI" }]} /></Field>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Why" required><ChoiceChips value={f.reason} onChange={(v) => setF({ ...f, reason: String(v) })} options={[{ value: "size", label: "Wrong size" }, { value: "defect", label: "Defect" }, { value: "wrong_item", label: "Wrong item" }, { value: "other", label: "Other" }]} /></Field>
          <Field label="Condition" required><ChoiceChips value={f.condition} onChange={(v) => setF({ ...f, condition: v as PosExchange["condition"] })} options={[{ value: "to_check", label: "To check" }, { value: "resellable", label: "Looks good" }, { value: "damaged", label: "Damaged" }]} /></Field>
          <Field label="Barcode still on it?"><ChoiceChips value={f.barcode === null ? "" : f.barcode ? "yes" : "no"} onChange={(v) => setF({ ...f, barcode: v === "yes" })} options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No, label it again" }]} /></Field>
          <Field label="Allowed by" hint="Empty = you"><Input value={f.allowed} maxLength={120} onChange={(e) => setF({ ...f, allowed: e.target.value })} /></Field>
        </div>
        <p className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm" aria-live="polite">
          <span>{!picked.length ? "Tick what comes back." : missing ? `Scan ${missing === 1 ? "the piece" : `${missing} more pieces`} coming back.` : preview ? <>{exchange ? "Pays for the new items" : "Worth"}: <strong className="tabular-nums">{inr(preview.value)}</strong>{preview.offer_clawback > 0 && <span className="ml-2 text-xs text-amber-800">(after {inr(preview.offer_clawback)} offer adjustment)</span>}</> : "Working it out…"}</span>
          {current && <Button type="button" size="sm" variant="destructiveOutline" onClick={() => { onExchange(null); onClose(); }}>Remove the exchange</Button>}
        </p>
      </>}
    </FormDialog>
  );
}
