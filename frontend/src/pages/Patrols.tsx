import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, CalendarCheck, ChevronRight, MapPin, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatCard } from "@/components/StatCard";
import { SearchInput } from "@/components/SearchInput";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { RecordListPage } from "@/components/RecordListPage";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { patrolApi } from "@/lib/api/mptv/patrol";
import { dash, formatDate, humanise, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { PatrolDay } from "@/types/mptv/patrol";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * Patrol Day — req.md v2 §9.5.
 *
 * "A designated day on which the Admin, along with a few staff, patrols all hubs
 * to monitor what is currently happening."
 *
 * Creating a patrol seeds one row per active hub, so the list is a checklist
 * from the moment it exists. That is deliberate: a hub with no row would read as
 * nothing-to-do rather than as not-yet-visited, and the whole point is knowing
 * which hubs have not been looked at.
 *
 * The checklist itself lives on the patrol's own page. It used to sit in a pane
 * beside this list, where clicking a second patrol to compare threw away the
 * first — and where there was no address to send anybody.
 *
 * Planning one lives on its own page too, for the same reason and one more: the
 * round is now a choice of hubs rather than "every active hub", and picking from
 * a list of hubs inside a popup over a list of patrols is two lists too many.
 */
export default function Patrols() {
  const navigate = useNavigate();

  const [items, setItems]     = useState<PatrolDay[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [loading, setLoading] = useState(true);

  const [search, setSearch]   = useState("");
  const [status, setStatus]   = useState("all");
  /** all · flagged (something needs attention) · clean */
  const [flagged, setFlagged] = useState("all");
  const [from, setFrom]       = useState("");
  const [to, setTo]           = useState("");

  const load = async () => {
    setLoading(true);
    try {
      // Deliberately unpaged. This is a card list, not a table: there are no
      // column headings to sort and the stat cards above count every patrol, so
      // a page of 25 would make them wrong for no gain. The endpoint pages by
      // default, hence the explicit "all".
      const res = await patrolApi.list({ per_page: "all" });
      setItems(res.data ?? []);
    } catch (err) {
      toast.error("Failed to load patrols: " + (err instanceof Error ? err.message : "Unknown error"));
    } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  // Straight to the form page. This used to fetch the patrol and hand it to a
  // dialog, which meant the record was loaded twice — once here, once by the
  // form — and the edit had no address of its own.
  const openEdit = (id: number) => navigate(`/patrols/${id}/edit`);

  const planned = items.filter((p) => p.status === "planned" || p.status === "in_progress").length;
  const issues  = items.reduce((s, p) => s + (p.issue_count ?? 0), 0);

  /*
   * Search and filters, over the rows already in hand.
   *
   * The list is deliberately unpaged (see load()), so everything is here and
   * narrowing it needs no round trip. Filtering here also keeps the stat cards
   * above honest: they count every patrol, and they should go on doing that
   * while the list below is narrowed — the cards answer "how are we doing", the
   * list answers "where is the one I am looking for".
   */
  const term = search.trim().toLowerCase();
  const exportColumns: Array<ExportColumn<PatrolDay>> = [
    { key: "patrol_date",   label: "Date",         value: (r) => r.patrol_date },
    { key: "title",         label: "Patrol",       value: (r) => r.title },
    { key: "status",        label: "Status",       value: (r) => r.status },
    { key: "led_by_name",   label: "Led by",       value: (r) => r.led_by_name ?? "" },
    { key: "hub_count",     label: "Hubs planned", value: (r) => Number(r.hub_count ?? 0) },
    { key: "visited_count", label: "Hubs seen",    value: (r) => Number(r.visited_count ?? 0) },
    { key: "issue_count",   label: "Flagged",      value: (r) => Number(r.issue_count ?? 0) },
    { key: "staff_count",   label: "Staff",        value: (r) => Number(r.staff_count ?? 0) },

    /*
     * The Patrol report is one row per HUB VISIT — which hub, what condition
     * it was found in, what was written down. This page is one row per patrol
     * day, so the findings cannot come across without repeating the day once
     * per hub. That report stays where a row means a visit.
     *
     * The day's own fields do belong here, and were missing.
     */
    { key: "patrol_time", label: "Start time", value: (r) => r.patrol_time ?? "", offByDefault: true },
    // The number the round is actually judged on, worked out here rather than
    // left to whoever opens the file to divide two columns.
    { key: "coverage",    label: "Coverage",
      value: (r) => (r.hub_count
        ? `${Math.round(((r.visited_count ?? 0) / r.hub_count) * 100)}%`
        : ""),
      offByDefault: true },
    { key: "notes",       label: "Notes",      value: (r) => r.notes ?? "", offByDefault: true },
    { key: "created_at",  label: "Planned on", value: (r) => r.created_at ?? "", offByDefault: true },
    { key: "updated_at",  label: "Last changed", value: (r) => r.updated_at ?? "", offByDefault: true },
  ];

  const filtered = items.filter((p) => {
    if (status !== "all" && p.status !== status) return false;
    if (flagged === "flagged" && (p.issue_count ?? 0) === 0) return false;
    if (flagged === "clean" && (p.issue_count ?? 0) > 0) return false;
    if (from && p.patrol_date < from) return false;
    if (to && p.patrol_date > to) return false;
    if (!term) return true;
    return [p.title, p.led_by_name, p.patrol_date, humanise(p.status)]
      .some((v) => v?.toLowerCase().includes(term));
  });
  const narrowed = filtered.length !== items.length;

  return (
    <RecordListPage>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Patrol Days</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Walking every hub to see what is actually happening
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => navigate("/patrols/new")}>
            <Plus className="h-4 w-4" /> Plan a patrol
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard title="Patrols" value={String(items.length)} subtitle="all time" icon={CalendarCheck} />
        <StatCard title="Upcoming" value={String(planned)} subtitle="planned or under way" icon={MapPin}
                  subtitleColor={planned > 0 ? "primary" : "muted"} />
        <StatCard title="Hubs flagged" value={String(issues)} subtitle="needing attention" icon={AlertTriangle}
                  subtitleColor={issues > 0 ? "primary" : "muted"} />
      </div>

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-card-foreground">Patrols</h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                Open a patrol to see its hub checklist and record findings
              </p>
            </div>
            <SearchInput
              placeholder="Search title, leader or date…"
              containerClassName="w-full sm:w-72"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="w-40"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="planned">Planned</SelectItem>
                <SelectItem value="in_progress">In progress</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>

            {/* The question this list is usually opened to answer. */}
            <Select value={flagged} onValueChange={setFlagged}>
              <SelectTrigger className="w-44"><SelectValue placeholder="Findings" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Flagged or not</SelectItem>
                <SelectItem value="flagged">With hubs flagged</SelectItem>
                <SelectItem value="clean">Nothing flagged</SelectItem>
              </SelectContent>
            </Select>

            <DateRangeFilter from={from} to={to} onFromChange={setFrom} onToChange={setTo} />

            {(search || status !== "all" || flagged !== "all" || from || to) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => { setSearch(""); setStatus("all"); setFlagged("all"); setFrom(""); setTo(""); }}
              >
                Clear
              </Button>
            )}

            {narrowed && (
              <span className="ml-auto text-xs text-muted-foreground">
                {filtered.length} of {items.length} patrols
              </span>
            )}
          </div>
        </div>
        <div className="p-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {loading && Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-24 w-full" />)}
          {!loading && filtered.length === 0 && (
            <p className="md:col-span-2 xl:col-span-3 text-sm text-muted-foreground py-8 text-center">
              {items.length === 0 ? "No patrols planned yet" : "No patrol matches those filters"}
            </p>
          )}
          {!loading && filtered.map((p) => (
            <article
              key={p.id}
              onClick={() => navigate(`/patrols/${p.id}`)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  navigate(`/patrols/${p.id}`);
                }
              }}
              role="button"
              tabIndex={0}
              aria-label={`Open ${p.title || "patrol day"}`}
              className="w-full cursor-pointer text-left rounded-lg border p-3 hover:bg-muted/30 hover:border-primary/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-card-foreground">{formatDate(p.patrol_date)}</span>
                <div className="flex items-center gap-1">
                  <Badge className={cn("border capitalize", statusClass(p.status))}>{humanise(p.status)}</Badge>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    aria-label={`Edit ${p.title || "patrol day"}`}
                    onClick={(event) => { event.stopPropagation(); void openEdit(p.id); }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
              <p className="text-sm text-card-foreground mt-1 truncate">{p.title}</p>
              <p className="text-xs text-muted-foreground mt-1">
                {p.visited_count ?? 0} of {p.hub_count ?? 0} hubs seen
                {(p.issue_count ?? 0) > 0 && (
                  <span className="text-destructive"> · {p.issue_count} flagged</span>
                )}
              </p>
              <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                Led by {dash(p.led_by_name)}
                <ChevronRight className="h-3 w-3" />
              </p>
            </article>
          ))}
        </div>
      </div>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-patrols"
        title="Patrol Days"
        filename={`mptv-patrol-days-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={filtered}
        totalRows={filtered.length}
        dateRange={{ label: "Date", value: (r) => r.patrol_date }}
      />
    </RecordListPage>
  );
}
