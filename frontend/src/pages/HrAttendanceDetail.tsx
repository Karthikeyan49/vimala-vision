import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Building2, CalendarCheck, ExternalLink, LogIn, LogOut, MapPin, Timer } from "lucide-react";
import { toast } from "sonner";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { InlineField } from "@/components/InlineField";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { hrAttendanceApi } from "@/lib/api/mptv/hrAttendance";
import { dash, formatDate, formatDateTime, humanise, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { HrAttendance } from "@/types/mptv/hrAttendance";

/**
 * One day of the attendance register — §3.3 / §3.4.
 *
 * The register is a grid of statuses. Everything that decides a status —
 * the two clock times, the coordinates each was marked from, and whether those
 * fell inside the allowed area — is captured per row and shown nowhere. A day
 * marked present from outside the boundary looks identical to one marked from
 * the hub, which is precisely the case somebody needs to be able to see.
 */
export default function HrAttendanceDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [day, setDay]         = useState<HrAttendance | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    hrAttendanceApi.get(id)
      .then((res) => setDay(res.data))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Attendance row not found");
        navigate("/hr/attendance");
      })
      .finally(() => setLoading(false));
  }, [id, navigate]);

  if (loading) return <PageLoadingSkeleton />;
  if (!day) return null;

  const coords = (lat: number | null, lng: number | null) =>
    lat != null && lng != null ? `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}` : "—";

  const mapsUrl = (lat: number | null, lng: number | null) =>
    lat != null && lng != null ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` : null;

  /* Named for what it actually is — a technician's hub, everybody else's
     allowed area. "Outside boundary" was the same word for both. */
  const outsideBoundary = day.check_in_within === false || day.check_out_within === false;
  const outsideLabel = day.staff_role === "field_technician"
    ? "Outside the area"
    : "Outside the allowed area";

  return (
    <RecordDetailPage>
      {/* One person, one day. The strip answers the questions a supervisor asks
          of an attendance row: where, in when, out when, and how long. */}
      <RecordProfileHeader
        backTo="/hr/attendance"
        backLabel="Attendance"
        crumb={formatDate(day.date)}
        icon={CalendarCheck}
        eyebrow={formatDate(day.date)}
        status={
          <>
            <Badge className={cn("border capitalize", statusClass(day.status))}>
              {humanise(day.status)}
            </Badge>
            {outsideBoundary && (
              <Badge className={cn("border", statusClass("outside_boundary"))}>
                {outsideLabel}
              </Badge>
            )}
          </>
        }
        title={dash(day.employee_name)}
        subtitle={
          <>
            <Building2 className="h-3.5 w-3.5" aria-hidden />
            <span>{humanise(day.staff_role ?? "")}</span>
            <span aria-hidden>·</span>
            <span>{dash(day.hub_name)}</span>
          </>
        }
        facts={[
          { icon: Building2, label: "Area", value: day.hub_name ?? "" },
          {
            icon: LogIn, label: "Checked in",
            value: day.check_in ? formatDateTime(day.check_in) : "",
          },
          {
            icon: LogOut, label: "Checked out",
            value: day.check_out ? formatDateTime(day.check_out) : "",
          },
          {
            icon: Timer, label: "Hours worked",
            value: day.hours_worked != null ? `${day.hours_worked} h` : "",
          },
        ]}
        actions={
          <Button size="sm" variant="outline" onClick={() => navigate(`/employees/${day.employee_id}`)}>
            <ExternalLink className="h-4 w-4" /> Open employee
          </Button>
        }
      />

      {/*
        * One column.
        *
        * The right rail held an "In and out" timeline that restated, in a
        * second shape, the four facts already in the header strip and the two
        * points below — the same two punches told three times on one screen.
        * With it gone there is no second column to balance, so the grid goes
        * too rather than leaving the cards stranded at two thirds width.
        */}
      <div className="space-y-6">
        <div className="space-y-6">
          <SectionCard title="The day">
            {/* Three across, now that the card is the full width of the page.
                Two columns on a 1700px card left each label stranded a long way
                from its own value; three fills the row and puts the pair back
                together. */}
            <DetailFieldGrid cols={3}>
              <InlineField label="Employee"     value={day.employee_name} />
              <InlineField label="Date"         display={formatDate(day.date)} />
              <InlineField label="Status"       display={humanise(day.status)} />
              <InlineField label="Area"         value={day.hub_name} />
              <InlineField label="Marked by"    display={humanise(day.source)} />
              <InlineField label="Hours worked" display={day.hours_worked != null ? `${day.hours_worked} h` : "—"} />
              <InlineField label="Checked in"   display={day.check_in ? formatDateTime(day.check_in) : "—"} />
              <InlineField label="Checked out"  display={day.check_out ? formatDateTime(day.check_out) : "—"} />
              <InlineField
                label="Late by"
                display={day.late_minutes > 0 ? `${day.late_minutes} min` : "On time"}
              />
            </DetailFieldGrid>
          </SectionCard>

          {/*
            * The two points, and nothing else.
            *
            * The inside/outside verdicts used to sit here as their own fields.
            * They are gone at the client's request — and the judgement is not
            * lost with them: the register lists both punches as inside or
            * outside the allowed area under each. This page answers the
            * narrower question of WHERE, which the coordinates and the two map
            * links say completely.
            */}
          <SectionCard title="Where it was marked from">
            <DetailFieldGrid cols={3}>
              <InlineField label="Measured against" value={day.boundary_name} />
              <InlineField label="Check-in point"   display={coords(day.check_in_lat, day.check_in_lng)} />
              <InlineField label="Check-out point"  display={coords(day.check_out_lat, day.check_out_lng)} />
            </DetailFieldGrid>

            <div className="flex flex-wrap gap-4 mt-4 pt-4 border-t">
              {mapsUrl(day.check_in_lat, day.check_in_lng) && (
                <a
                  href={mapsUrl(day.check_in_lat, day.check_in_lng)!}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
                >
                  <MapPin className="h-4 w-4" /> Check-in on the map
                </a>
              )}
              {mapsUrl(day.check_out_lat, day.check_out_lng) && (
                <a
                  href={mapsUrl(day.check_out_lat, day.check_out_lng)!}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
                >
                  <MapPin className="h-4 w-4" /> Check-out on the map
                </a>
              )}
            </div>
          </SectionCard>

          {day.note && (
            <SectionCard title="Note">
              <p className="text-sm text-card-foreground whitespace-pre-line">{day.note}</p>
            </SectionCard>
          )}
        </div>
      </div>
    </RecordDetailPage>
  );
}
