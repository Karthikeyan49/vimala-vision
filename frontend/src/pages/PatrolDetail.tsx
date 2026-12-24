import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AlertTriangle, ArrowLeft, Cable, CalendarCheck, CalendarDays, CheckCircle2, ChevronRight, Loader2, MapPin, Pencil, Phone, Search, TriangleAlert, UserRound, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { ProfileWaves } from "@/components/ProfileWaves";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { StatusPill } from "@/components/StatusPill";
import { DetailTimeline, type TimelineItem } from "@/components/DetailTimeline";
import { InlineField } from "@/components/InlineField";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { StatCard } from "@/components/StatCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { patrolApi } from "@/lib/api/mptv/patrol";
import { dash, formatDate, formatDateTime, humanise, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type {
  PatrolDayDetail as PatrolDayDetailType,
  PatrolTrunkVisit,
  PatrolVisit,
} from "@/types/mptv/patrol";
import "./PatrolDetail.css";

/** Patrol has a distinct operational header; it uses the same data/actions as
 * the shared profile header but preserves the compact reference hierarchy. */
function PatrolHero({
  backTo, backLabel, icon: Icon, status, title, subtitle, actions,
}: {
  backTo: string;
  backLabel: string;
  icon: LucideIcon;
  status: ReactNode;
  title: string;
  subtitle: ReactNode;
  actions: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    /* `data-profile` is what the record-detail skin looks for: it isolates the
       stacking context so the wave can sit behind the identity, and drops the
       card chrome this hero never had anyway. A patrol is a record like any
       other and opens the same way. */
    <section data-profile="" className="patrol-hero">
      <ProfileWaves />
      <div className="patrol-hero-top">
        <button type="button" className="patrol-back" onClick={() => navigate(backTo)}><ArrowLeft /> Back to {backLabel}</button>
        <div>{actions}</div>
      </div>
      <div className="patrol-hero-body">
        <span className="patrol-hero-icon"><Icon /></span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><h1>{title}</h1>{status}</div>
          <div className="patrol-hero-subtitle">{subtitle}</div>
        </div>
      </div>
    </section>
  );
}

/**
 * Patrol day detail — req.md v2 §9.5.
 *
 * The hub checklist used to live in a pane beside the patrol list, which meant
 * the record you were reading vanished the moment you clicked another patrol to
 * compare. It is a record in its own right, so it gets its own address: the
 * checklist, who walked it, and what they found, all on one page you can link
 * somebody to.
 */
export default function PatrolDetail() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [patrol, setPatrol]  = useState<PatrolDayDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving]   = useState(false);

  const [editingVisit, setEditing] = useState<PatrolVisit | null>(null);
  const [findings, setFindings]    = useState("");
  const [condition, setCondition]  = useState("ok");
  const [hubSearch, setHubSearch]  = useState("");
  const [visitFilter, setVisitFilter] = useState("all");

  const [editingTrunk, setEditingTrunk] = useState<PatrolTrunkVisit | null>(null);
  const [trunkDefect, setTrunkDefect]   = useState(false);
  const [trunkDefectDetails, setTrunkDefectDetails] = useState("");
  const [trunkWorkDone, setTrunkWorkDone]           = useState("");
  const [trunkSearch, setTrunkSearch]   = useState("");

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const res = await patrolApi.get(id);
      setPatrol(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Patrol not found");
      navigate("/patrols");
    } finally {
      setLoading(false);
    }
  }, [id, navigate]);

  useEffect(() => { setLoading(true); void load(); }, [load]);

  const saveVisit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patrol || !editingVisit) return;
    setSaving(true);
    try {
      await patrolApi.updateVisit(patrol.id, editingVisit.id, {
        findings: findings.trim(),
        condition,
        visited: true,
      });
      toast.success(`${editingVisit.hub_name} recorded`);
      setEditing(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  const openTrunk = (t: PatrolTrunkVisit) => {
    setEditingTrunk(t);
    setTrunkDefect(Boolean(t.has_defect));
    setTrunkDefectDetails(t.defect_details ?? "");
    setTrunkWorkDone(t.work_done ?? "");
  };

  const saveTrunk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patrol || !editingTrunk) return;
    if (trunkDefect && !trunkDefectDetails.trim()) {
      toast.error("Describe the defect on this trunk line");
      return;
    }
    setSaving(true);
    try {
      await patrolApi.updateTrunkVisit(patrol.id, editingTrunk.trunk_link_id, {
        checked: true,
        has_defect: trunkDefect,
        defect_details: trunkDefectDetails.trim(),
        work_done: trunkWorkDone.trim(),
      });
      toast.success(`${editingTrunk.trunk_name} recorded`);
      setEditingTrunk(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <PageLoadingSkeleton />;
  if (!patrol) return null;

  const visits  = patrol.visits ?? [];
  const seen    = visits.filter((v) => v.visited_at).length;
  const flagged = visits.filter((v) => v.hub_condition !== "ok").length;
  const checklistVisits = visits.filter((visit) => {
    if (visitFilter === "seen" && !visit.visited_at) return false;
    if (visitFilter === "pending" && visit.visited_at) return false;
    if (visitFilter === "flagged" && visit.hub_condition === "ok") return false;
    const search = hubSearch.trim().toLowerCase();
    return !search || [visit.hub_name, visit.hub_area, visit.hub_code].some((value) => value?.toLowerCase().includes(search));
  });

  const trunks = patrol.trunk_visits ?? [];
  const trunksChecked = trunks.filter((t) => t.checked_at).length;
  const trunkDefects  = trunks.filter((t) => t.checked_at && t.has_defect).length;
  const checklistTrunks = trunks.filter((t) => {
    const search = trunkSearch.trim().toLowerCase();
    return !search || [t.trunk_name, t.link_code, t.from_hub_name, t.to_hub_name]
      .some((value) => value?.toLowerCase().includes(search));
  });

  // Ordered by when each hub was actually seen, so the page reads as the route
  // the team walked rather than as the order hubs happen to sit in the table.
  const timeline: TimelineItem[] = [...visits]
    .sort((a, b) => {
      if (!a.visited_at) return 1;
      if (!b.visited_at) return -1;
      return a.visited_at.localeCompare(b.visited_at);
    })
    .map((v) => ({
      label: v.hub_name,
      at: v.visited_at,
      by: [v.hub_code, v.hub_area].filter(Boolean).join(" · ") || null,
      tone: !v.visited_at ? "pending" : v.hub_condition === "ok" ? "done" : "warn",
      description: (
        <>
          <Badge className={cn("border capitalize", statusClass(v.hub_condition))}>
            {humanise(v.hub_condition)}
          </Badge>
          {v.findings && <span className="block mt-1">{v.findings}</span>}
        </>
      ),
    }));

  return (
    <RecordDetailPage className="patrol-detail space-y-5">
      {/* A patrol is a day's work, so the facts are about progress, not identity:
          how far round the team got, and whether anything needs following up.
          Both were previously only countable by reading the checklist below. */}
      <PatrolHero
        backTo="/patrols"
        backLabel="Patrol Days"
        icon={CalendarCheck}
        status={<StatusPill status={patrol.status} />}
        title={`Patrol ${patrol.id}`}
        subtitle={
          <>
            {/*
                The date is not the fallback for a missing title — it is the
                one fact a patrol day is identified by.

                It used to be `title || date`, so naming a round ("mp tv owenr
                and karthi party") pushed its date off the page entirely and the
                header read "… · 13:45": a time with no day attached, on the very
                page you open to find out which day it was. The list outside has
                always led with the date. Now so does this, with the title kept
                in front of it where it was and the time after it, so the line
                reads as one planned moment.
            */}
            <span>
              {patrol.title && `${patrol.title} · `}
              {formatDate(patrol.patrol_date)}
              {patrol.patrol_time && ` · ${patrol.patrol_time}`}
            </span>
            <UserRound className="h-3.5 w-3.5" aria-hidden />
            <span>Led by {dash(patrol.led_by_name)}</span>
            <span aria-hidden>·</span>
            <span>{patrol.staff?.length ?? 0} on the round</span>
          </>
        }
        actions={
          <Button size="sm" onClick={() => navigate(`/patrols/${patrol.id}/edit`)}>
            <Pencil className="h-4 w-4" /> Edit Patrol
          </Button>
        }
      />

      <div className="patrol-summary-grid grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard surface="tint" accent="sky" title="Hubs on the round" value={String(visits.length)} subtitle="seeded from active hubs" icon={MapPin} />
        <StatCard
          surface="tint" accent="violet"
          title="Hubs seen"
          value={`${seen} of ${visits.length}`}
          subtitle={seen === visits.length && visits.length > 0 ? "Round complete" : "Still walking"}
          icon={CheckCircle2}
          subtitleColor={seen === visits.length && visits.length > 0 ? "muted" : "primary"}
        />
        <StatCard
          surface="tint" accent="emerald"
          title="Hubs flagged"
          value={String(flagged)}
          subtitle="needing attention"
          icon={AlertTriangle}
          subtitleColor={flagged > 0 ? "primary" : "muted"}
        />
        <StatCard surface="tint" accent="amber" title="Planned for" value={formatDate(patrol.patrol_date)} subtitle={patrol.patrol_time ? `Starts ${patrol.patrol_time}` : "No set time"} icon={CalendarDays} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <SectionCard title={<span className="patrol-section-title"><CalendarCheck /> Patrol Information</span>} className="patrol-information-card">
            <DetailFieldGrid>
              <InlineField label="Date"     display={formatDate(patrol.patrol_date)} />
              <InlineField label="Title"    value={patrol.title} />
              <InlineField label="Led by"   value={patrol.led_by_name} />
              <InlineField label="Status"   display={<StatusPill status={patrol.status} />} />
              <InlineField label="Staff on the round" value={patrol.staff?.length ?? 0} />
              {/* Same fix, same reason: a bare "13:45" does not say which day
                  it is 13:45 on. The date leads and the time follows it. */}
              <InlineField
                label="Planned for"
                display={`${formatDate(patrol.patrol_date)}${patrol.patrol_time ? ` · ${patrol.patrol_time}` : " · no set time"}`}
              />
              <InlineField label="Last updated" display={formatDateTime(patrol.updated_at)} />
              <InlineField label="Notes" display={patrol.notes || "—"} />
            </DetailFieldGrid>
          </SectionCard>

          <SectionCard
            title={<span className="patrol-section-title"><MapPin /> Hub Checklist</span>}
            subtitle="Record what was found at each hub. Edit the patrol to change which hubs are on it."
            className="patrol-checklist-card"
            headerAction={
              <div className="flex items-center gap-2">
                <div className="relative hidden sm:block">
                  <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input className="h-8 w-40 pl-8 text-xs" value={hubSearch} onChange={(event) => setHubSearch(event.target.value)} placeholder="Search hubs..." />
                </div>
                <Select value={visitFilter} onValueChange={setVisitFilter}>
                  <SelectTrigger className="h-8 w-28 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All status</SelectItem>
                    <SelectItem value="seen">Seen</SelectItem>
                    <SelectItem value="pending">Not visited</SelectItem>
                    <SelectItem value="flagged">Flagged</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            }
          >
            <div className="space-y-2">
              {checklistVisits.length === 0 && (
                <p className="text-sm text-muted-foreground py-8 text-center">No hubs on this patrol</p>
              )}
              {checklistVisits.map((v) => {
                const order = visits.findIndex((visit) => visit.id === v.id) + 1;
                const tone = !v.visited_at ? "pending" : v.hub_condition === "critical" ? "critical" : v.hub_condition === "attention" ? "attention" : "ok";
                const recorded = Boolean(v.visited_at);
                /*
                 * A recorded hub is a result. An unrecorded one is a job.
                 *
                 * Every hub on the round used to draw the same outlined button,
                 * so a finished patrol read as five things still to do — the
                 * opposite of what each row says one line to the left, where
                 * there is a tick, a "seen" time and a condition. Renaming the
                 * label to "Recorded" fixed the word and left the chrome, and
                 * the chrome is what gets read first.
                 *
                 * So the two states are now different KINDS of thing, not one
                 * control with two labels. A hub still to be recorded is a
                 * button: it is asking for something, the whole row is the
                 * target, and the chevron on the right finally means what it has
                 * always implied. A hub already recorded is a plain row — no
                 * button, no chevron, nothing to click and nothing that invites
                 * a click. It reports; it does not ask.
                 */
                const inner = (<>
                  <span className="patrol-checklist-order">{String(order).padStart(2, "0")}</span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-card-foreground">
                      {v.hub_name}
                      {v.visited_at && <CheckCircle2 className="inline h-3.5 w-3.5 ml-1.5 text-success" />}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {dash(v.hub_area)}
                      {v.visited_at ? ` · seen ${formatDateTime(v.visited_at)}` : " · not yet visited"}
                    </p>
                    {v.findings && <p className="text-sm text-card-foreground mt-1.5">{v.findings}</p>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Badge className={cn("border capitalize", statusClass(v.hub_condition))}>
                      {humanise(v.hub_condition)}
                    </Badge>
                    {recorded ? (
                      <span className="patrol-checklist-state">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Recorded
                      </span>
                    ) : (
                      <>
                        <span className="patrol-checklist-cta">Record</span>
                        <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
                      </>
                    )}
                  </div>
                </>);
                const className = cn("patrol-checklist-row", `patrol-checklist-row--${tone}`,
                                     recorded && "patrol-checklist-row--recorded");
                return recorded
                  ? <div key={v.id} className={className}>{inner}</div>
                  : (
                    <button
                      key={v.id}
                      type="button"
                      title="Record what was found here"
                      onClick={() => { setEditing(v); setFindings(v.findings ?? ""); setCondition(v.hub_condition); }}
                      className={className}
                    >
                      {inner}
                    </button>
                  );
              })}
            </div>
          </SectionCard>

          {/* §9.5 addendum — the fibre trunks between hubs. Same checklist shape
              as the hubs above: every active trunk is a row, marked with a
              defect and the work done. A recorded trunk can be reopened because
              a stretch checked in the morning may be worked on by evening. */}
          <SectionCard
            title={<span className="patrol-section-title"><Cable /> Truck Line</span>}
            subtitle="Check each fibre trunk between the hubs. Mark any defect found and the work done on it."
            className="patrol-checklist-card"
            headerAction={
              <div className="flex items-center gap-2">
                <span className="hidden text-xs text-muted-foreground sm:inline">
                  {trunksChecked} of {trunks.length} checked
                  {trunkDefects > 0 && ` · ${trunkDefects} with defects`}
                </span>
                <div className="relative hidden sm:block">
                  <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input className="h-8 w-40 pl-8 text-xs" value={trunkSearch} onChange={(event) => setTrunkSearch(event.target.value)} placeholder="Search trunks..." />
                </div>
              </div>
            }
          >
            <div className="space-y-2">
              {checklistTrunks.length === 0 && (
                <p className="text-sm text-muted-foreground py-8 text-center">
                  {trunks.length === 0 ? "No active trunk lines defined" : "No trunks match your search"}
                </p>
              )}
              {checklistTrunks.map((t) => {
                const order = trunks.findIndex((x) => x.trunk_link_id === t.trunk_link_id) + 1;
                const recorded = Boolean(t.checked_at);
                const tone = !t.checked_at ? "pending" : t.has_defect ? "critical" : "ok";
                const inner = (<>
                  <span className="patrol-checklist-order">{String(order).padStart(2, "0")}</span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-card-foreground">
                      {t.trunk_name}
                      {recorded && <CheckCircle2 className="inline h-3.5 w-3.5 ml-1.5 text-success" />}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {[t.from_hub_name, t.to_hub_name].filter(Boolean).join(" → ") || dash(t.link_code)}
                      {recorded ? ` · checked ${formatDateTime(t.checked_at)}` : " · not yet checked"}
                    </p>
                    {t.defect_details && <p className="text-sm text-card-foreground mt-1.5">Defect: {t.defect_details}</p>}
                    {t.work_done && <p className="text-sm text-muted-foreground mt-0.5">Work done: {t.work_done}</p>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {recorded && (
                      <Badge className={cn("border capitalize", statusClass(t.has_defect ? "critical" : "ok"))}>
                        {t.has_defect ? "Defect" : "Clear"}
                      </Badge>
                    )}
                    {recorded ? (
                      <span className="patrol-checklist-cta">Update</span>
                    ) : (
                      <>
                        <span className="patrol-checklist-cta">Record</span>
                        <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
                      </>
                    )}
                  </div>
                </>);
                return (
                  <button
                    key={t.trunk_link_id}
                    type="button"
                    title={recorded ? "Update this trunk-line check" : "Record this trunk-line check"}
                    onClick={() => openTrunk(t)}
                    className={cn("patrol-checklist-row", `patrol-checklist-row--${tone}`)}
                  >
                    {inner}
                  </button>
                );
              })}
            </div>
          </SectionCard>
        </div>

        <div className="space-y-6">
          <SectionCard title={<span className="patrol-section-title"><UserRound /> Who walked it</span>} subtitle={`${patrol.staff?.length ?? 0} on the round`} className="patrol-team-card">
            <div className="space-y-2">
              {(patrol.staff ?? []).length === 0 && (
                <p className="text-sm text-muted-foreground py-4 text-center">No staff assigned</p>
              )}
              {(patrol.staff ?? []).map((s) => (
                <div key={s.employee_id} className="patrol-team-member">
                  <span className="patrol-team-avatar">{s.name.split(/\s+/).map((part) => part[0]).slice(0, 2).join("")}</span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-card-foreground truncate">{s.name}</p>
                    <p className="text-xs text-muted-foreground">{humanise(s.staff_role)}</p>
                  </div>
                  <a className="patrol-team-phone" aria-label={`Call ${s.name}`} href={s.phone ? `tel:${s.phone}` : undefined}><Phone /></a>
                </div>
              ))}
            </div>
          </SectionCard>

          <SectionCard title={<span className="patrol-section-title"><CalendarDays /> The round, in order</span>} subtitle="Hubs as they were actually seen">
            <DetailTimeline items={timeline} empty="Nothing has been recorded on this patrol yet" />
          </SectionCard>
        </div>
      </div>

      <Dialog open={!!editingVisit} onOpenChange={(v) => { if (!saving && !v) setEditing(null); }}>
        <DialogContent className="max-w-lg" onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{editingVisit?.hub_name}</DialogTitle>
          </DialogHeader>
          <form onSubmit={saveVisit} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="v-condition">Condition</Label>
              <Select value={condition} onValueChange={setCondition}>
                <SelectTrigger id="v-condition"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ok">OK</SelectItem>
                  <SelectItem value="attention">Needs attention</SelectItem>
                  <SelectItem value="critical">Critical</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="v-findings">Findings</Label>
              <Textarea
                id="v-findings"
                rows={4}
                value={findings}
                onChange={(e) => setFindings(e.target.value)}
                placeholder="What did the round find at this hub?"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditing(null)} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editingTrunk} onOpenChange={(v) => { if (!saving && !v) setEditingTrunk(null); }}>
        <DialogContent className="max-w-lg" onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{editingTrunk?.trunk_name}</DialogTitle>
          </DialogHeader>
          <form onSubmit={saveTrunk} className="space-y-4 py-2">
            {editingTrunk && (
              <p className="text-sm text-muted-foreground">
                {[editingTrunk.from_hub_name, editingTrunk.to_hub_name].filter(Boolean).join(" → ") || dash(editingTrunk.link_code)}
              </p>
            )}
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="min-w-0 pr-3">
                <p className="text-sm font-medium text-card-foreground">Defect found on this trunk</p>
                <p className="text-xs text-muted-foreground">Turn on to describe a fault on the fibre run.</p>
              </div>
              <Switch checked={trunkDefect} onCheckedChange={setTrunkDefect} />
            </div>
            {trunkDefect && (
              <div className="space-y-1.5">
                <Label htmlFor="t-defect">Defect details</Label>
                <Textarea
                  id="t-defect"
                  rows={3}
                  value={trunkDefectDetails}
                  onChange={(e) => setTrunkDefectDetails(e.target.value)}
                  placeholder="What is wrong on this stretch?"
                />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="t-work">Work done</Label>
              <Textarea
                id="t-work"
                rows={3}
                value={trunkWorkDone}
                onChange={(e) => setTrunkWorkDone(e.target.value)}
                placeholder="What did the round do on this trunk?"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditingTrunk(null)} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

    </RecordDetailPage>
  );
}
