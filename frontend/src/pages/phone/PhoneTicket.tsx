import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AlertTriangle, CloudOff, MapPin, Phone } from "lucide-react";
import { toast } from "sonner";
import { BigButton, Block, BlockFacts, Loading, Pill, TopBar } from "@/components/mobile/Mobile";
import { PhotoTile } from "@/components/erp/PhotoTile";
import { mapsLink } from "@/components/forms";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { userRefLabel } from "@/lib/service";
import { statusLabel } from "@/lib/status";
import type { TicketDetail } from "@/types/vv";
import { usePhoneData, useWaiting } from "./phoneData";

export type PhoneTicketData = TicketDetail;
const PHOTO = { issue: "Issue", power: "Power level", other: "Other" } as const;

/** Call and Map, as wide as the thumb needs. */
export function ContactButtons({ phone, phone2, place }: { phone: string | null; phone2?: string | null; place: { latitude: number | null; longitude: number | null } }) {
  const key = "flex min-h-14 flex-1 items-center justify-center gap-2 rounded-2xl border-2 border-primary/30 bg-primary/5 text-base font-semibold text-primary active:bg-primary/15";
  return (
    <div className="flex flex-wrap gap-3">
      {phone && <a href={`tel:${phone}`} className={key}><Phone className="h-5 w-5" /> Call</a>}
      {place.latitude !== null && <a href={mapsLink(place)} target="_blank" rel="noreferrer" className={key}><MapPin className="h-5 w-5" /> Map</a>}
      {phone2 && <a href={`tel:${phone2}`} className="flex min-h-11 w-full items-center justify-center gap-2 text-sm font-semibold text-primary"><Phone className="h-4 w-4" /> Second mobile {phone2}</a>}
    </div>
  );
}

export default function PhoneTicket({ onChange }: { onChange: () => Promise<void> }) {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { data: t, setData, error, loading, old } = usePhoneData<PhoneTicketData>(`/admin/tech/tickets/${id}`);
  const waiting = useWaiting().find((p) => p.ticketId === id);
  const [busy, setBusy] = useState(false);
  const accept = async () => { setBusy(true); try { const r = await api.post<PhoneTicketData>(`/admin/tech/tickets/${id}/accept`); setData(r.data); toast.success("Accepted"); void onChange(); } catch (e) { toast.error(errorMessage(e)); } setBusy(false); };
  const open = !!t && ["assigned", "accepted"].includes(t.status);
  return (
    <>
      <TopBar back="/tech" title={t?.ticket_number ?? "Job"} sub={t ? statusLabel(t.kind) : undefined} />
      {loading ? <Loading /> : !t ? <p className="py-10 text-center text-sm text-destructive">{error}</p> : (
        <div className="space-y-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">{t.temp_fix && <Pill tone="warning" icon={AlertTriangle}>Temporary fix, {formatDate(t.temp_date)}</Pill>}{t.urgent && !t.temp_fix && <Pill tone="danger">Urgent</Pill>}{!open && <Pill tone="success">{statusLabel(t.status)}</Pill>}{waiting && <Pill icon={CloudOff}>Waiting to be sent</Pill>}{old && <Pill icon={CloudOff}>No internet</Pill>}</div>
            <h2 className="mt-2 text-2xl font-bold">{t.title}</h2>
            {t.temp_fix && <p className="mt-1 text-warning">{t.temp_reason}</p>}{t.note && <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{t.note}</p>}
          </div>
          {t.customer_id && <><Block title="Customer"><div className="px-4 pb-3"><p className="text-lg font-semibold">{t.customer_name}</p><p className="text-sm text-muted-foreground">{[t.address, t.hub_name].filter(Boolean).join(", ") || "No address saved"}</p></div></Block>
            <ContactButtons phone={t.customer_phone} phone2={t.customer_phone2} place={t} />
            <Block title="Connection"><BlockFacts items={[[userRefLabel(t.service), `${t.service} ${t.user_ref ?? ""}`], ["Plan", t.plan_name], ["Plan ends", formatDate(t.plan_end)], ["Make", t.make], ["MAC", t.mac], ["Last power level", t.power_level]]} /></Block></>}
          {t.staff.length > 1 && <p className="px-1 text-sm text-muted-foreground">Together: {t.staff.map((s) => s.name).join(" and ")}</p>}
          {t.photos.length > 0 && <Block title="Photos"><div className="flex flex-wrap gap-3 px-4 pb-4">{t.photos.map((p) => <PhotoTile key={p.id} className="w-[calc(50%-0.4rem)]" path={`/admin/tech/tickets/${id}/photos/${p.id}`} label={PHOTO[p.type]} removed={p.removed} note={formatDateTime(p.taken_at)} />)}</div></Block>}
          {!open && t.found && <Block title="What was done"><BlockFacts items={[["What was wrong", t.found], ["Power reading", t.power_reading]]} /></Block>}
          {open && !waiting && <div className="space-y-3 pb-4 pt-1">
            {t.status === "assigned" && t.kind !== "recovery" && <BigButton busy={busy} onClick={() => void accept()}>Accept</BigButton>}
            {(t.status === "accepted" || t.kind === "recovery") && <BigButton onClick={() => navigate(`/tech/tickets/${id}/finish`)}>{t.kind === "recovery" ? "Tick the items" : t.kind === "office" ? "Work done" : "Finish job"}</BigButton>}
            {t.kind === "issue" && t.status === "accepted" && <BigButton variant="outline" onClick={() => navigate(`/tech/materials/ask?ticket=${id}`)}>Ask the store for items</BigButton>}
          </div>}
        </div>
      )}
    </>
  );
}
