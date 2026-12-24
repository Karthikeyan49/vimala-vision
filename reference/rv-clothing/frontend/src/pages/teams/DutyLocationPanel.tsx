import { MapPin } from "lucide-react";
import { DrawerSection, MiniTable } from "@/components/erp/RecordDrawer";
import { Avatar, List, Row } from "@/components/mobile/Mobile";
import { useFetch } from "@/hooks/useRecord";
import { formatDate, formatTime, todayIso } from "@/lib/format";
import { MapsLink } from "./shared";

export interface DutyLocationPoint {
  id: number;
  recorded_at: string;
  lat: number;
  lng: number;
  accuracy_m: number | null;
}

export interface DutyLocationsResponse {
  date: string;
  interval_minutes: number;
  target?: { staff_id: number | null; user_id: number | null; code: string | null; name: string };
  last_seen?: DutyLocationPoint | null;
  points: DutyLocationPoint[];
}

/** Manager (or self) view on a person's day: last seen + list of times and places with map links. */
export function DutyLocationPanel({ staffId, date }: { staffId: number; date: string }) {
  const { data, loading } = useFetch<DutyLocationsResponse>("/field/locations", { staff_id: staffId, date });
  const points = data?.points ?? [];
  const last = data?.last_seen ?? null;

  return (
    <DrawerSection
      title="Places shared on duty"
      action={
        last ? (
          <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              Last seen <strong className="text-foreground tabular-nums">{formatTime(last.recorded_at)}</strong>
              {last.accuracy_m !== null ? ` (±${Math.round(last.accuracy_m)} m)` : ""}
            </span>
            <MapsLink lat={last.lat} lng={last.lng} label="Map" />
          </span>
        ) : undefined
      }
    >
      {loading && !data ? (
        <p className="py-3 text-xs text-muted-foreground">Loading…</p>
      ) : points.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-4 text-center text-xs text-muted-foreground">
          {data?.interval_minutes
            ? `No duty locations recorded on ${formatDate(date)}.`
            : "Duty location sharing is off (0 min in Settings → Business rules)."}
        </p>
      ) : (
        <MiniTable
          rows={points}
          columns={[
            { label: "Time", render: (p) => <span className="whitespace-nowrap text-xs tabular-nums">{formatTime(p.recorded_at)}</span> },
            {
              label: "Place",
              render: (p) => (
                <span className="font-mono text-xs tabular-nums">
                  {p.lat.toFixed(5)}, {p.lng.toFixed(5)}
                  {p.accuracy_m !== null ? <span className="ml-1.5 font-sans text-muted-foreground">±{Math.round(p.accuracy_m)} m</span> : null}
                </span>
              ),
            },
            { label: "Map", align: "right", render: (p) => <MapsLink lat={p.lat} lng={p.lng} label="Open in Maps" /> },
          ]}
        />
      )}
    </DrawerSection>
  );
}

/** Staff phone app (Me tab): a person sees their own duty points for today. */
export function MyDutyLocations() {
  const today = todayIso();
  const { data } = useFetch<DutyLocationsResponse>("/field/locations", { date: today });
  const points = data?.points ?? [];
  const last = data?.last_seen ?? null;

  if (!data || (!data.interval_minutes && points.length === 0)) return null;

  return (
    <List title={last ? `My places today · last seen ${formatTime(last.recorded_at)}` : "My places today"}>
      {points.length === 0 ? (
        <Row
          avatar={<Avatar icon={MapPin} tone="muted" />}
          title="No places sent today"
          sub="Places are sent only while you are checked in and this app is open."
        />
      ) : (
        points.slice(-10).reverse().map((p) => (
          <Row
            key={p.id}
            avatar={<Avatar icon={MapPin} tone="primary" />}
            title={formatTime(p.recorded_at)}
            sub={`${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}${p.accuracy_m !== null ? ` · ±${Math.round(p.accuracy_m)} m` : ""}`}
            end={<MapsLink lat={p.lat} lng={p.lng} label="Maps" />}
          />
        ))
      )}
    </List>
  );
}
