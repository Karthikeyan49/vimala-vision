import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, CloudOff, MapPin, PartyPopper, Phone, Wrench } from "lucide-react";
import { Block, Empty, greeting, HeroAvatar, HeroBar, HeroStats, Loading, Pill, Row, TopBar } from "@/components/mobile/Mobile";
import { mapsLink } from "@/components/forms";
import { useAuth } from "@/contexts/AuthContext";
import { formatDate, formatTime, inr } from "@/lib/format";
import { outbox, type Parcel } from "@/lib/outbox";
import { statusLabel } from "@/lib/status";
import { cn } from "@/lib/utils";
import { stepWord, type JobDetail } from "@/pages/jobs/jobTypes";
import type { TicketRow } from "@/types/vv";
import { usePhoneData, type Today, type usePhoneData as UsePhoneData } from "./phoneData";

type Load<T> = ReturnType<typeof UsePhoneData<T>>;

/** Name, area, problem, and Call and Map under the thumb. */
export function WorkCard({ to, name, area, what, phone, place, mark, tone, end }: { to: string; name: string; area?: string | null; what: ReactNode; phone?: string | null; place?: { latitude: number | null; longitude: number | null }; mark?: ReactNode; tone?: "amber" | "red"; end?: ReactNode }) {
  const key = "flex min-h-12 flex-1 items-center justify-center gap-2 text-sm font-semibold text-primary active:bg-muted";
  return (
    <article className={cn("overflow-hidden rounded-2xl border bg-card", tone === "amber" && "border-amber-300", tone === "red" && "border-red-300")}>
      <Link to={to} className={cn("block p-4 active:bg-muted/60", tone === "amber" && "bg-amber-50", tone === "red" && "bg-red-50/60")}>
        <span className="flex items-start justify-between gap-2"><span className="min-w-0 text-base font-semibold text-foreground">{name}</span>{mark}</span>
        <span className="mt-0.5 block text-sm">{what}</span>
        {area && <span className="mt-1 flex items-center gap-1 text-sm text-muted-foreground"><MapPin className="h-3.5 w-3.5 shrink-0" />{area}</span>}
        {end}
      </Link>
      {(phone || place?.latitude) && <div className="flex divide-x border-t">
        {phone && <a href={`tel:${phone}`} className={key}><Phone className="h-4 w-4" /> Call</a>}
        {place?.latitude ? <a href={mapsLink(place)} target="_blank" rel="noreferrer" className={key}><MapPin className="h-4 w-4" /> Map</a> : null}
      </div>}
    </article>
  );
}

const ticketCard = (t: TicketRow, waiting: Parcel[]) => {
  const held = waiting.some((p) => p.ticketId === t.id);
  return <WorkCard key={t.id} to={t.kind === "collection" ? `/tech/collect/${t.id}` : `/tech/tickets/${t.id}`} name={t.customer_name ?? t.title} area={[t.hub_name, t.address].filter(Boolean).join(", ")} what={t.customer_name ? t.title : t.note} phone={t.customer_phone} place={t} tone={t.temp_fix ? "amber" : t.urgent ? "red" : undefined}
    mark={held ? <Pill tone="muted" icon={CloudOff}>Waiting to be sent</Pill> : t.temp_fix ? <Pill tone="warning" icon={AlertTriangle}>Temporary fix</Pill> : t.urgent ? <Pill tone="danger">Urgent</Pill> : t.status === "assigned" ? <Pill tone="primary">New</Pill> : <Pill>{statusLabel(t.kind)}</Pill>}
    end={t.temp_fix ? <span className="mt-1 block text-sm text-warning">{t.temp_reason}. Finish on {formatDate(t.temp_date)}</span> : t.due_on ? <span className="mt-1 block text-xs text-muted-foreground">For {formatDate(t.due_on)}</span> : undefined} />;
};
const jobCard = (j: JobDetail) => <WorkCard key={j.id} to={`/tech/jobs/${j.id}`} name={j.customer_name} area={[j.hub_name, j.address].filter(Boolean).join(", ")} what={`${j.kind === "new" ? "New connection" : "Shifting"}, ${j.service}`} phone={j.customer_phone} place={j} mark={<Pill tone="violet">{stepWord(j.kind, j.status)}</Pill>} end={j.visit_on ? <span className="mt-1 block text-xs text-muted-foreground">Visit on {formatDate(j.visit_on)}</span> : undefined} />;

export default function PhoneToday({ today, waiting }: { today: Load<Today>; waiting: Parcel[] }) {
  const { userName } = useAuth();
  const t = today.data;
  const tickets = t?.tickets.filter((x) => x.kind !== "collection") ?? [];
  const now = tickets.filter((x) => t!.temporary.includes(x.id)); const urgent = tickets.filter((x) => x.urgent && !now.includes(x)); const rest = tickets.filter((x) => !now.includes(x) && !urgent.includes(x));
  const collect = (t?.tickets.length ?? 0) - tickets.length;
  const group = (title: string, items: ReactNode[]) => items.length > 0 && <section key={title}><h2 className="px-1 pb-2 text-sm font-semibold text-muted-foreground">{title}</h2><div className="space-y-3">{items}</div></section>;
  return (
    <>
      <HeroBar eyebrow={greeting()} title={userName || "Today"} right={<HeroAvatar name={userName} to="/tech/me" />}>
        <HeroStats items={[{ label: "To do", value: tickets.length + (t?.jobs.length ?? 0) }, { label: "Done today", value: t?.done_today ?? 0 }, { label: "Cash with me", value: inr(t?.cash ?? 0, 0) }]} />
      </HeroBar>
      <div className="space-y-5 pt-4">
        {today.old && <p role="status" className="flex items-center gap-2 rounded-xl border bg-muted px-3 py-2 text-sm"><CloudOff className="h-4 w-4 shrink-0" /> No internet. This is what the phone saw last.</p>}
        {waiting.map((p) => p.problem ? (
          <div key={p.id} role="alert" className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm"><p className="font-semibold text-red-700">{p.title} was not saved</p><p>{p.problem}</p><button type="button" className="mt-2 min-h-11 font-semibold text-primary" onClick={() => void outbox.drop(p.id)}>I have read it</button></div>
        ) : <p key={p.id} role="status" className="flex items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm"><CloudOff className="h-4 w-4 shrink-0 text-muted-foreground" /> {p.title} is kept on this phone and sent when the internet returns.</p>)}
        {t && !t.punches.in && <Link to="/tech/attendance" className="flex min-h-14 items-center justify-between rounded-2xl border border-primary/30 bg-primary/5 px-4 font-semibold text-primary">Morning punch is not done <span aria-hidden>›</span></Link>}
        {t?.punches.in && <p className="px-1 text-sm text-muted-foreground">In since {formatTime(t.punches.in)}{t.punches.out ? `, out at ${formatTime(t.punches.out)}` : ""}</p>}
        {today.loading && <Loading />}
        {today.error && !t && <p className="py-10 text-center text-sm text-destructive">{today.error}</p>}
        {t && <>
          {group("Finish today", now.map((x) => ticketCard(x, waiting)))}
          {group("Urgent", urgent.map((x) => ticketCard(x, waiting)))}
          {group("Jobs", rest.map((x) => ticketCard(x, waiting)))}
          {group("New connections and shifting", t.jobs.map(jobCard))}
          {collect > 0 && <Link to="/tech/collect" className="flex min-h-14 items-center justify-between rounded-2xl border bg-card px-4 font-medium">{collect} payment{collect === 1 ? "" : "s"} to collect <span aria-hidden>›</span></Link>}
          {!t.tickets.length && !t.jobs.length && <Empty icon={PartyPopper} text="Nothing to do now" />}
          <Link to="/tech/done" className="flex min-h-12 items-center justify-center gap-2 text-sm font-semibold text-primary"><CheckCircle2 className="h-4 w-4" /> Finished jobs</Link>
        </>}
      </div>
    </>
  );
}

export function PhoneDone() {
  const { data, loading, error } = usePhoneData<TicketRow[]>("/admin/tech/done");
  return (
    <>
      <TopBar title="Finished jobs" back="/tech" />
      {loading ? <Loading /> : error && !data ? <p className="py-10 text-center text-sm text-destructive">{error}</p> : !data?.length ? <Empty icon={Wrench} text="No finished jobs yet" /> : (
        <Block>{data.map((t) => <Row key={t.id} to={`/tech/tickets/${t.id}`} title={t.customer_name ?? t.title} meta={formatDate(t.fixed_at)} sub={[t.ticket_number, t.title].join(" · ")} end={<Pill tone="success">{statusLabel(t.status)}</Pill>} />)}</Block>
      )}
    </>
  );
}
