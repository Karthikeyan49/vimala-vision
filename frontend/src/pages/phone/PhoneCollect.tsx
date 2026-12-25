import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CheckCircle2, IndianRupee, Share2 } from "lucide-react";
import { toast } from "sonner";
import { BigButton, Block, BlockFacts, Empty, HeroBar, HeroStats, Loading, Pill, Row, TopBar } from "@/components/mobile/Mobile";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, inr } from "@/lib/format";
import { payWord } from "@/lib/money";
import { userRefLabel } from "@/lib/service";
import { PaymentFields, usePayment, type Bill, type OpenMonths } from "@/pages/recharge/payment";
import type { TicketRow } from "@/types/vv";
import { WorkCard } from "./PhoneToday";
import { ContactButtons } from "./PhoneTicket";
import { usePhoneData } from "./phoneData";

interface Collect { tickets: (TicketRow & { due: number; months: number; later: number })[]; to_collect: number; cash: number; bills: { id: number; receipt_no: string; amount: number; method: string; collected_on: string; with_staff: boolean; customer_name: string }[] }

export default function PhoneCollect() {
  const { data: d, loading, error } = usePhoneData<Collect>("/admin/tech/collect", 120_000);
  return (
    <>
      <HeroBar title="Collect"><HeroStats items={[{ label: "To visit", value: d?.tickets.length ?? 0 }, { label: "To collect", value: inr(d?.to_collect ?? 0, 0) }, { label: "Cash with me", value: inr(d?.cash ?? 0, 0) }]} /></HeroBar>
      <div className="space-y-4 pt-4">
        {loading ? <Loading /> : !d ? <p className="py-10 text-center text-sm text-destructive">{error}</p> : <>
          {d.tickets.length ? <div className="space-y-3">{d.tickets.map((t) => <WorkCard key={t.id} to={`/tech/collect/${t.id}`} name={t.customer_name ?? ""} area={[t.hub_name, t.address].filter(Boolean).join(", ")} what={`${t.service} ${t.user_ref ?? ""}`} phone={t.customer_phone} place={t} mark={<span className="shrink-0 text-lg font-bold tabular-nums">{inr(t.due, 0)}</span>} end={<span className="mt-1 block text-xs text-muted-foreground">{t.months} month{t.months === 1 ? "" : "s"}{t.later > 0 ? ` · ${t.later} pay later` : ""}{t.note ? ` · ${t.note}` : ""}</span>} />)}</div> : <Empty icon={IndianRupee} text="No payments to collect" />}
          {d.bills.length > 0 && <Block title="My bills"><div className="divide-y">{d.bills.map((b) => <Row key={b.id} to={`/tech/bills/${b.id}`} title={b.customer_name} meta={inr(b.amount, 0)} sub={`${b.receipt_no} · ${formatDate(b.collected_on)}`} end={b.with_staff ? <Pill tone="warning">With me</Pill> : <Pill>{payWord(b.method)}</Pill>} />)}</div></Block>}
        </>}
      </div>
    </>
  );
}

/** Every unpaid month, the amount, how it is paid, and the bill. */
export function PhonePayment({ onChange }: { onChange: () => Promise<void> }) {
  const id = Number(useParams().id); const navigate = useNavigate();
  const { data, loading, error } = usePhoneData<OpenMonths & { ticket: TicketRow }>(`/admin/tech/collect/${id}`);
  const pay = usePayment(data); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); try { const r = await api.post<Bill>(`/admin/tech/collect/${id}`, pay.body); toast.success(`Bill ${r.data.receipt_no} saved`); await onChange(); navigate(`/tech/bills/${r.data.id}`, { replace: true }); } catch (e) { toast.error(errorMessage(e)); } setBusy(false); };
  return (
    <>
      <TopBar back="/tech/collect" title="Collect payment" sub={data?.connection.customer_name} />
      {loading ? <Loading /> : !data ? <p className="py-10 text-center text-sm text-destructive">{error}</p> : (
        <div className="space-y-4 pb-4">
          <div><h2 className="text-xl font-bold">{data.connection.customer_name}</h2><p className="text-sm text-muted-foreground">{[data.connection.address, data.connection.hub_name].filter(Boolean).join(", ")}</p><p className="text-sm">{userRefLabel(data.connection.service)} {data.connection.user_ref}</p>{data.ticket.note && <p className="mt-1 text-sm">{data.ticket.note}</p>}</div>
          <ContactButtons phone={data.connection.customer_phone} place={data.connection} />
          <PaymentFields open={data} pay={pay} big />
          <BigButton busy={busy} disabled={!pay.ready} title={pay.ready ? undefined : "Tick a month and enter the amount"} onClick={() => void save()}>Save and make the bill</BigButton>
        </div>
      )}
    </>
  );
}

export function PhoneBill() {
  const id = Number(useParams().id);
  const { data: b, loading, error } = usePhoneData<Bill>(`/admin/tech/bills/${id}`);
  // Opens the phone's own share sheet: the technician picks the app and the person, nothing is sent by itself.
  const share = async () => { if (!b) return; const text = [`Vimala Vision, bill ${b.receipt_no}`, `${b.customer_name}, ${b.service ?? ""} ${b.user_ref ?? ""}`, ...b.lines.map((l) => `${l.description}: ${inr(l.amount)}`), `Paid ${inr(b.amount)} by ${payWord(b.method)} on ${formatDate(b.collected_on)}`, b.left > 0 ? `Still open: ${inr(b.left)}` : ""].filter(Boolean).join("\n"); try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); toast.success("Bill copied"); } } catch { /* closed without sharing */ } };
  return (
    <>
      <TopBar back="/tech/collect" title={b?.receipt_no ?? "Bill"} />
      {loading ? <Loading /> : !b ? <p className="py-10 text-center text-sm text-destructive">{error}</p> : (
        <div className="space-y-4 pb-4">
          <div className="rounded-2xl border bg-card p-5 text-center">{b.status === "cancelled" ? <Pill tone="danger">Cancelled</Pill> : <CheckCircle2 className="mx-auto h-10 w-10 text-success" />}<p className="mt-2 text-3xl font-bold tabular-nums">{inr(b.amount)}</p><p className="text-muted-foreground">{payWord(b.method)}, {formatDate(b.collected_on)}</p></div>
          <Block title="Bill"><BlockFacts items={[["Customer", b.customer_name], [userRefLabel(b.service), `${b.service ?? ""} ${b.user_ref ?? ""}`], ...b.lines.map((l) => [l.period_start ? `${formatDate(l.period_start)} to ${formatDate(l.period_end)}` : l.description, inr(l.amount)] as [string, string]), ["Still open", b.left > 0 ? inr(b.left) : "Nothing"]]} /></Block>
          {b.with_staff && <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm">This cash is in your name until the office receives it.</p>}
          <BigButton variant="outline" onClick={() => void share()}><Share2 className="h-5 w-5" /> Give the bill</BigButton>
        </div>
      )}
    </>
  );
}
