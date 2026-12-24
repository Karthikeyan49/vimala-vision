import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Activity, ArrowRight, Cable, CalendarDays, MapPin, NotebookPen, Pencil,
  Ruler, TriangleAlert, Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { StatCard } from "@/components/StatCard";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { StatusPill } from "@/components/StatusPill";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { StackedCell } from "@/components/StackedCell";
import { trunkLinkApi } from "@/lib/api/mptv/trunkLinks";
import { dash, formatDate, humanise, statusClass } from "@/lib/mptv";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { cn } from "@/lib/utils";
import type { TrunkLinkDetail as TrunkLinkDetailType } from "@/types/mptv/trunkLinks";

/**
 * One trunk link — what the run is, and how it has behaved.
 *
 * The page is built around the two questions a named run exists to answer.
 * *What is it* is the header: two hubs with an arrow between them, because the
 * route IS the record and reading it as a sentence beats reading it as two
 * labelled fields. *How has it behaved* is everything below: a trunk with nine
 * faults and a trunk with nine faults that all happened last March are
 * different problems, and only the list can tell them apart.
 *
 * Deliberately no tab strip. Operators carry documents, equipment, notes and
 * activity, which is four genuinely separate bodies of content; a trunk link
 * has a handful of facts and one history, and tabs over that would hide half a
 * short page behind a click.
 */
export default function TrunkLinkDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [link, setLink] = useState<TrunkLinkDetailType | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      setLink((await trunkLinkApi.get(id)).data ?? null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load this trunk link");
      setLink(null);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  if (loading) return <LoadingState />;

  if (!link) {
    return (
      <div className="mx-auto max-w-md py-16 text-center space-y-3">
        <h1 className="text-xl font-semibold text-foreground">Trunk link unavailable</h1>
        <p className="text-sm text-muted-foreground">
          The record may have been removed, or it could not be loaded.
        </p>
        <div className="flex items-center justify-center gap-2 pt-2">
          <Button onClick={() => void load()}>Try again</Button>
          <Button variant="outline" onClick={() => navigate("/trunk-links")}>Back to Trunk Links</Button>
        </div>
      </div>
    );
  }

  const stats = link.fault_stats;
  const faults = link.tickets ?? [];

  return (
    <RecordDetailPage>
      {/* Same header as Operators and Customers, so a record page reads the
          same whichever module you reached it from. The route is the subtitle
          because that IS the record — a trunk is two hubs and the direction it
          was named in. */}
      <RecordProfileHeader
        backTo="/trunk-links"
        backLabel="Trunk Links"
        crumb={`Trunk ${link.id}`}
        icon={Cable}
        eyebrow={link.link_code}
        status={<StatusPill status={link.status} />}
        title={link.name}
        subtitle={
          <>
            <MapPin className="h-3.5 w-3.5" aria-hidden />
            <span>{dash(link.from_hub_name)}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            <span>{dash(link.to_hub_name)}</span>
          </>
        }
        facts={[
          { icon: MapPin, label: "Runs from", value: dash(link.from_hub_name) },
          { icon: MapPin, label: "Runs to", value: dash(link.to_hub_name) },
          { icon: Cable, label: "Fibre", value: link.fibre_type || "Not recorded" },
          {
            icon: Ruler, label: "Length",
            value: link.length_km === null ? "Not measured" : `${link.length_km} km`,
          },
        ]}
        actions={
          <Button size="sm" onClick={() => navigate(`/trunk-links/${link.id}/edit`)}>
            <Pencil className="h-4 w-4" /> Edit Trunk Link
          </Button>
        }
      />

      {/* ── The numbers ─────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          surface="tint"
          title="Faults raised"
          value={stats.total.toLocaleString("en-IN")}
          subtitle={stats.total ? `Latest ${formatDate(stats.last_raised)}` : "Nothing has failed here yet"}
          icon={TriangleAlert}
          accent="amber"
          subtitleColor="muted"
        />
        <StatCard
          surface="tint"
          title="Still open"
          value={stats.open.toLocaleString("en-IN")}
          subtitle={stats.open ? "Being worked now" : "Nothing outstanding"}
          icon={Wrench}
          accent="rose"
          subtitleColor="muted"
        />
        <StatCard
          surface="tint"
          title="Resolved"
          value={stats.resolved.toLocaleString("en-IN")}
          subtitle={stats.last_resolved ? `Last fixed ${formatDate(stats.last_resolved)}` : "None closed yet"}
          icon={Activity}
          accent="teal"
          subtitleColor="muted"
        />
        <StatCard
          surface="tint"
          title="On record since"
          value={formatDate(link.created_at)}
          subtitle={link.updated_at ? `Updated ${formatDate(link.updated_at)}` : "Never edited"}
          icon={CalendarDays}
          accent="violet"
          subtitleColor="muted"
        />
      </div>

      {/* ── Details + notes ─────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <section className="rounded-xl border bg-card shadow-sm lg:col-span-2">
          <PanelHeading icon={MapPin} title="Link details" />
          <dl className="grid grid-cols-1 gap-x-6 gap-y-4 p-4 sm:grid-cols-2 md:p-6 md:pt-4">
            <Field label="Link code" value={link.link_code} mono />
            <Field label="Status" value={humanise(link.status)} />
            <Field label="Runs from" value={dash(link.from_hub_name)} />
            <Field label="Runs to" value={dash(link.to_hub_name)} />
            <Field label="Fibre type" value={link.fibre_type || "—"} />
            <Field label="Length" value={link.length_km === null ? "—" : `${link.length_km} km`} />
            <Field label="Added" value={formatDate(link.created_at)} />
            <Field label="Last updated" value={link.updated_at ? formatDate(link.updated_at) : "—"} />
          </dl>
        </section>

        <section className="rounded-xl border bg-card shadow-sm">
          <PanelHeading icon={NotebookPen} title="Notes" />
          <div className="p-4 md:p-6 md:pt-4">
            {link.notes ? (
              <p className="whitespace-pre-wrap text-sm leading-6 text-card-foreground">{link.notes}</p>
            ) : (
              <p className="text-sm text-muted-foreground">
                Nothing recorded. Route, joint locations and access instructions go here — they are what the
                field team reads on the way out.
              </p>
            )}
          </div>
        </section>
      </div>

      {/* ── Fault history ───────────────────────────────────────────────── */}
      <section className="rounded-xl border bg-card shadow-sm">
        <PanelHeading
          icon={TriangleAlert}
          title={`Faults on this trunk (${stats.total.toLocaleString("en-IN")})`}
          action={
            faults.length < stats.total ? (
              <span className="text-xs text-muted-foreground">
                Showing the {faults.length} most recent
              </span>
            ) : undefined
          }
        />
        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {["Ticket", "Raised for", "Priority", "Status", "Raised", "Resolved"].map((h) => (
                  <th
                    key={h}
                    className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {faults.length === 0 && (
                <EmptyTableRow
                  colSpan={6}
                  message="No faults have been raised on this trunk. That is the good outcome."
                />
              )}
              {faults.map((fault) => (
                <tr
                  key={fault.id}
                  className={ROW_OPEN_CLASS}
                  {...rowOpenProps(() => navigate(`/tickets/${fault.id}`))}
                >
                  <td className="py-3 px-4">
                    <StackedCell primary={fault.ticket_number || `#${fault.id}`} secondary={fault.title} />
                  </td>
                  <td className="py-3 px-4 text-muted-foreground">{dash(fault.operator_name)}</td>
                  <td className="py-3 px-4">
                    <Badge className={cn("border capitalize", statusClass(fault.priority))}>
                      {humanise(fault.priority)}
                    </Badge>
                  </td>
                  <td className="py-3 px-4">
                    <Badge className={cn("border capitalize", statusClass(fault.status))}>
                      {humanise(fault.status)}
                    </Badge>
                  </td>
                  <td className="py-3 px-4 text-muted-foreground">{formatDate(fault.created_at)}</td>
                  <td className="py-3 px-4 text-muted-foreground">
                    {fault.resolved_at ? formatDate(fault.resolved_at) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>
      </section>

    </RecordDetailPage>
  );
}

/** One end of the run — the hub name, with its code underneath. */
function Endpoint({ label, name, code }: { label: string; name: string | null; code: string | null }) {
  return (
    <div className="min-w-0">
      <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="truncate font-medium text-card-foreground">{dash(name)}</div>
      {code && <div className="truncate font-mono text-xs text-muted-foreground">{code}</div>}
    </div>
  );
}

function PanelHeading({
  icon: Icon,
  title,
  action,
}: {
  icon: typeof Cable;
  title: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-b p-4 md:px-6">
      <h2 className="flex items-center gap-2 text-base font-semibold text-card-foreground">
        <Icon className="h-4 w-4 text-muted-foreground" aria-hidden /> {title}
      </h2>
      {action}
    </div>
  );
}

function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 text-sm font-medium text-card-foreground", mono && "font-mono")}>{value}</dd>
    </div>
  );
}

function LoadingState() {
  return (
    <div className="space-y-6" aria-label="Loading trunk link">
      <Skeleton className="h-44 w-full rounded-xl" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Skeleton className="h-64 rounded-xl lg:col-span-2" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
      <Skeleton className="h-72 w-full rounded-xl" />
    </div>
  );
}
