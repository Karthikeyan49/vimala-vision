import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ArrowLeft, BarChart3, Boxes, Download, FileText, IndianRupee, LifeBuoy,
  Play, Radio, SlidersHorizontal, Users, Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ExportDialog } from "@/components/ExportDialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/components/PageHeader";
import { PaginationBar } from "@/components/PaginationBar";
import { SearchInput } from "@/components/SearchInput";
import { SectionCard } from "@/components/SectionCard";
import {
  definitionForDataset, normaliseDefinition, ReportDefinitionBuilder,
} from "@/components/reports/ReportDefinitionBuilder";
import { ReportResultTable } from "@/components/reports/ReportResultTable";
import { reportBuilderApi } from "@/lib/api/reporting";
import { exportCell } from "@/lib/reportFormat";
import { cn } from "@/lib/utils";
import { loadColumnChoice, type ExportColumn } from "@/lib/exportCsv";
import type {
  CatalogResponse, PresetDetail, PresetSummary, ReportColumn, ReportDefinition,
  ReportResult, ReportRow,
} from "@/types/reporting";

/**
 * Reports — a library you browse, and one report at a time.
 *
 * The page used to stack the library, the builder and the results on one
 * scrolling column, which meant the builder was always on screen whether or not
 * anybody wanted it, and running a report scrolled you past two panels you were
 * no longer looking at. It is two views now: pick a report, then work on that
 * report.
 *
 * ## Customising is one popup, and it is the same popup that downloads
 *
 * Changing a report used to mean opening a panel, editing a definition, pressing
 * Apply, then finding Export in a ⋮ menu and choosing its columns all over
 * again — two ideas of what the report is, kept in two places, and the one you
 * could see was not the one you got. There is one now: Customise and Download
 * open the same dialog, the ticks in it narrow the table behind it as you go,
 * and the file it writes is a copy of what you were looking at. A set of columns
 * can be named and kept there, which is what "save this report" now means.
 *
 * Nothing about the reporting engine changed — same catalogue, same presets,
 * same definitions. This is where they are shown.
 */
type View = "library" | "report";

/** The window a report was opened with, so "Clear" has something to go back to. */
type BaseWindow = Pick<ReportDefinition, "range" | "from" | "to">;

const EMPTY_CATALOG: CatalogResponse = {
  datasets: [], categories: {}, ranges: [], page_sizes: [], max_rows: 5000, issues: [],
};

/**
 * A glyph per category, so a card is recognisable before it is read.
 *
 * Keys match ReportCatalog::CATEGORIES. An unknown category falls back to the
 * chart icon rather than rendering nothing — a card with a hole where every
 * other card has an icon reads as broken.
 */
const CATEGORY_ICONS: Record<string, typeof BarChart3> = {
  service:   LifeBuoy,
  field:     Wrench,
  billing:   IndianRupee,
  base:      Users,
  network:   Radio,
  inventory: Boxes,
};

/**
 * Reports mirror the working module pages, not a second dashboard.
 * Keep one useful report per listed page and use the page's own name on the
 * card and detail screen. Overview/dashboard pages deliberately have none.
 */
/**
 * The library's cards, named the way the sidebar names them.
 *
 * This map is also the filter: a preset not listed here does not appear in the
 * library. It holds one entry per page in the system so the library reads as a
 * map of it — every module a person can open, they can also report on.
 *
 * Two things are deliberately absent. Dashboards, because a dashboard is a
 * reading of the data rather than a set of rows, and there is nothing to put in
 * a spreadsheet. And the System section — User Management and Settings — which
 * is configuration, not a subject anybody reports on.
 */
const MODULE_REPORT_NAMES: Record<string, string> = {
  // CRM
  "module-operators": "Operators",
  "module-customers": "Customers",
  "module-trunk-links": "Trunk Links",
  // Operations
  "module-tickets": "Tickets",
  "module-hubs": "Hubs",
  "module-patrols": "Patrol Days",
  // Inventory
  "module-inventory": "Items",
  "module-vendors": "Vendors",
  "module-purchases": "Purchases",
  "module-stock-issues": "Stock Issues",
  "module-assets": "Assets",
  "module-vehicles": "Vehicles",
  "module-movements": "Movements",
  "module-asset-purchases": "Asset Purchases",
  // Sales & Billing
  "module-sales": "Sales",
  "module-operator-dues": "Operator Dues",
  "module-box-adjustments": "Box Adjustments",
  "module-recharge": "Recharge",
  // People
  "module-employees": "Employees",
  "module-attendance": "Attendance",
  "module-leave": "Leave Register",
  "module-job-visits": "Job Visits",
};

const displayReportName = (key: string, name: string) => MODULE_REPORT_NAMES[key] ?? name;

export default function Reports() {
  const [searchParams] = useSearchParams();
  const requestedPreset = searchParams.get("preset");
  const autoRan = useRef(false);

  const [view, setView] = useState<View>("library");
  const [catalog, setCatalog] = useState<CatalogResponse>(EMPTY_CATALOG);
  const [presets, setPresets] = useState<PresetSummary[]>([]);
  const [loadingHome, setLoadingHome] = useState(true);
  const [librarySearch, setLibrarySearch] = useState("");

  const [definition, setDefinition] = useState<ReportDefinition>({ dataset: "", filters: [] });
  const [originPreset, setOriginPreset] = useState<PresetDetail | null>(null);
  const [result, setResult] = useState<ReportResult | null>(null);
  const [lastDefinition, setLastDefinition] = useState<ReportDefinition | null>(null);
  const [resultTitle, setResultTitle] = useState("Report results");
  const [resultWhy, setResultWhy] = useState("");
  const [running, setRunning] = useState(false);

  // Curated reports are the only entry point. This remains false so the old
  // builder cannot be reached from the library.
  const isBuild = false;

  /**
   * A report built from nothing rather than opened from the library.
   *
   * The only place the full definition builder still appears. A curated report
   * already knows its subject, its filters and its grouping — those are what
   * make it that report — so customising one is a matter of which of its columns
   * you want, and that lives in the dialog. Building one from scratch has to
   * start somewhere, and this is it.
   */

  /** The customise-and-download dialog. */
  const [customiseOpen, setCustomiseOpen] = useState(false);

  /**
   * The columns on screen, in order, or null before a report has been opened.
   *
   * Set from the remembered choice each time a report runs, and kept in step
   * with the dialog while it is open.
   */
  const [visibleKeys, setVisibleKeys] = useState<string[] | null>(null);

  /**
   * The date strip.
   *
   * "Give me the 3rd to the 17th" — or a whole month, or a single day — is the
   * single most common thing anybody asks a report, and it used to cost four
   * interactions: open Customise, change the window to Custom dates, type a start
   * date, type an end date. Two date boxes do the same thing inline; leave one
   * blank and that single day stands for the whole window.
   *
   * It rewrites nothing else about the definition: it sets range/from/to and
   * re-runs, so a report that is grouped by month simply regroups over the range
   * asked for. `baseWindow` is the window the report was opened with, kept so
   * Clear puts back what the preset said rather than guessing at "all time".
   */
  const [baseWindow, setBaseWindow] = useState<BaseWindow>({ range: "this_month", from: undefined, to: undefined });
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const loadHome = async () => {
    setLoadingHome(true);
    try {
      const [catalogRes, presetRes] = await Promise.all([
        reportBuilderApi.catalog(), reportBuilderApi.presets(),
      ]);
      setCatalog(catalogRes.data);
      setPresets(presetRes.data.presets ?? []);
      if (!definition.dataset && catalogRes.data.datasets[0]) {
        setDefinition(definitionForDataset(catalogRes.data.datasets[0]));
      }
    } catch (error) {
      toast.error("Could not load reporting: " + errorMessage(error));
    } finally {
      setLoadingHome(false);
    }
  };

  useEffect(() => { void loadHome(); }, []);

  /**
   * The id a report's column choice is remembered under.
   *
   * Keyed on the preset rather than on the dataset, because two reports over the
   * same table are two different questions with two different right answers —
   * sharing one choice between them meant customising one silently rearranged
   * the other.
   */
  const columnStoreKey = (next: ReportResult, preset: PresetDetail | null) =>
    `report-${preset?.key ?? `${next.dataset}-${next.mode}`}`;

  /** A new report opens focused; every remaining column is available in Customise. */
  const defaultReportColumns = (next: ReportResult, preset: PresetDetail | null) => {
    const slaColumns = ["ticket_number", "customer_area", "hub_name", "sla_state"];
    if (preset?.key === "sla-breaches") {
      return slaColumns.filter((key) => next.columns.some((column) => column.key === key));
    }
    return next.columns.slice(0, 4).map((column) => column.key);
  };

  /** ReportColumns as the export dialog wants them: key, label, and a value getter. */
  const asExportColumns = (columns: ReportColumn[]): Array<ExportColumn<ReportRow>> =>
    columns.map((column) => ({
      key: column.key,
      label: column.label,
      value: (row: ReportRow) => exportCell(row[column.key], column.type, column.key),
    }));

  const showResult = (
    next: ReportResult,
    usedDefinition: ReportDefinition,
    title: string,
    why = "",
    preset = originPreset,
    /*
     * A choice the reader has JUST made, which must survive this run.
     *
     * Without it, ticking a new column re-ran the report — correctly, the
     * column came back in the result — and then this function immediately
     * replaced the reader's selection with the preset's default, filtering the
     * new column straight back out. The tick worked, the fetch worked, and the
     * table did not move, which looks exactly like nothing happened.
     */
    keepColumns?: string[],
  ) => {
    setResult(next);
    setLastDefinition(usedDefinition);
    setResultTitle(title);
    setResultWhy(why);
    if (keepColumns?.length) {
      setVisibleKeys(keepColumns.filter((key) => next.columns.some((column) => column.key === key)));
      setView("report");
      return;
    }
    const reportKey = columnStoreKey(next, preset);
    const saved = loadColumnChoice(reportKey)?.filter((key) => next.columns.some((column) => column.key === key));
    setVisibleKeys(
      saved?.length
        ? saved
        : defaultReportColumns(next, preset),
    );
    setView("report");
  };

  /**
   * Remember the window a report arrived with and empty the date boxes.
   *
   * Called when a report is OPENED, never on a re-run — otherwise choosing a
   * date would immediately become the thing Clear goes back to.
   */
  const armWindowStrip = (definition: ReportDefinition) => {
    setBaseWindow({ range: definition.range, from: definition.from, to: definition.to });
    setDateFrom("");
    setDateTo("");
  };

  /**
   * Open a curated report: load its definition AND run it in one go.
   *
   * These used to be two buttons — "Run now" and "Customise" — which asked the
   * reader to decide before seeing anything. Opening a report now shows the
   * answer, and the customise dialog is there if the answer was not quite the
   * question.
   */
  const openPreset = async (key: string) => {
    setRunning(true);
    setCustomiseOpen(false);
    try {
      const [runRes, detailRes] = await Promise.all([
        reportBuilderApi.runPreset(key), reportBuilderApi.preset(key),
      ]);
      const next = { ...detailRes.data.definition, page: 1, per_page: detailRes.data.definition.per_page ?? 50 };
      setDefinition(next);
      setOriginPreset(detailRes.data);
      armWindowStrip(next);
      showResult(runRes.data, next, displayReportName(detailRes.data.key, detailRes.data.name), detailRes.data.why ?? "", detailRes.data);
    } catch (error) {
      toast.error("Could not open report: " + errorMessage(error));
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    if (!loadingHome && requestedPreset && !autoRan.current && presets.some((preset) => preset.key === requestedPreset)) {
      autoRan.current = true;
      void openPreset(requestedPreset);
    }
  }, [loadingHome, requestedPreset, presets]);

  const runBuilder = async (overrides?: Partial<ReportDefinition>, keepColumns?: string[]) => {
    const next = normaliseDefinition({ ...definition, ...overrides });
    if ((next.group_by?.length ?? 0) === 0 && (next.columns?.length ?? 0) === 0) {
      toast.error("Pick at least one column");
      return;
    }
    if ((next.group_by?.length ?? 0) > 0 && (next.measures?.length ?? 0) === 0) {
      toast.error("Pick at least one measure for a summary report");
      return;
    }
    setRunning(true);
    try {
      const response = await reportBuilderApi.run(next);
      setDefinition(next);
      showResult(response.data, next, originPreset?.name ?? "Custom report", resultWhy, originPreset, keepColumns);
    } catch (error) {
      toast.error("Could not run report: " + errorMessage(error));
    } finally {
      setRunning(false);
    }
  };

  /** Start a report from nothing — the "Build a report" button. */
  const needle = librarySearch.trim().toLowerCase();

  const visiblePresets = useMemo(() => {
    const modulePresets = presets.filter((preset) => MODULE_REPORT_NAMES[preset.key]);
    if (!needle) return modulePresets;
    const words = needle.split(/\s+/).filter((word) => word.length > 2);
    return modulePresets.filter((preset) => {
      const haystack = `${displayReportName(preset.key, preset.name)} ${preset.why} ${preset.category_label} ${preset.dataset_label}`.toLowerCase();
      return words.length ? words.some((word) => haystack.includes(word)) : haystack.includes(needle);
    });
  }, [needle, presets]);

  /**
   * Every column this dataset HAS, not the ones the last run happened to return.
   *
   * This was `asExportColumns(result.columns)`, which made the Customise dialog
   * unable to do the one thing it exists for. A preset arrives with eight
   * columns; the dialog was then built from those eight, so a column could be
   * unticked and reordered but never ADDED — the Operators report offered Code,
   * Operator, Area, Taluk, Hub, Status, STBs and Internet lines, and there was
   * no route from there to any of the other forty-eight fields the dataset
   * defines. "Every report can be customised" was true only downwards.
   *
   * The catalogue is the honest source: it is the same list the report engine
   * will accept, so anything shown here can actually be run.
   *
   * A summary report is left alone. Its columns are the group-bys and the
   * measures it was RUN with, and picking a stray field for one of those is a
   * different question with a different answer — the definition builder asks it
   * properly.
   */
  const exportColumns = useMemo<Array<ExportColumn<ReportRow>>>(() => {
    if (!result) return [];
    if (result.mode === "summary") return asExportColumns(result.columns);

    const dataset = catalog.datasets.find((entry) => entry.key === result.dataset);
    if (!dataset) return asExportColumns(result.columns);

    // Result columns first and in their own order, so the dialog opens showing
    // what is on screen where it is on screen; the rest of the dataset follows.
    const shown = new Map(result.columns.map((column) => [column.key, column]));
    const rest: ReportColumn[] = dataset.fields
      .filter((field) => !shown.has(field.key))
      .map((field) => ({ key: field.key, label: field.label, type: field.type, role: "field" }));

    return asExportColumns([...result.columns, ...rest]);
  }, [result, catalog]);

  /**
   * A tick on a column the report was not run with has to re-run it.
   *
   * The rows in hand only carry the columns the engine was asked for, so
   * showing a newly ticked one without going back would draw a column of blanks
   * — which reads as "there is no data" rather than "nobody asked for it yet".
   *
   * Unticking and reordering never re-run: those are answered by the rows
   * already here.
   */
  const applyColumnChoice = (keys: string[] | null) => {
    setVisibleKeys(keys);
    if (!result || result.mode === "summary" || !keys?.length) return;

    const have = new Set(result.columns.map((column) => column.key));
    if (keys.every((key) => have.has(key))) return;

    void runBuilder({ columns: keys, page: 1 }, keys);
  };

  /**
   * The columns the table draws, in the order the dialog put them.
   *
   * An empty choice falls back to everything rather than an empty table: it is
   * reachable by clearing every tick, and a report with no columns is a bug the
   * reader would have to guess their way out of.
   */
  const visibleColumns = useMemo<ReportColumn[]>(() => {
    if (!result) return [];
    if (!visibleKeys || visibleKeys.length === 0) return result.columns;
    const rank = new Map(visibleKeys.map((key, index) => [key, index]));
    return result.columns
      .filter((column) => rank.has(column.key))
      .sort((a, b) => rank.get(a.key)! - rank.get(b.key)!);
  }, [result, visibleKeys]);

  const hiddenCount = result ? result.columns.length - visibleColumns.length : 0;

  /**
   * A from/to date box changed. Empty on both sides puts the report's own window
   * back; one box filled is a single day, which is what typing into only the
   * first box means. The dates go to the engine as-is — a `custom` range already
   * means "between exactly these two dates", so there is nothing to convert.
   */
  const applyDates = (from: string, to: string) => {
    setDateFrom(from);
    setDateTo(to);
    if (!from && !to) {
      void runBuilder({ ...baseWindow, page: 1 });
      return;
    }
    const first = from || to;
    const last = to || from;
    if (first > last) {
      toast.error("The from date cannot come after the to date");
      return;
    }
    void runBuilder({ range: "custom", from: first, to: last, page: 1 });
  };

  const fetchExportRows = async () => {
    if (!lastDefinition) return [];
    const response = await reportBuilderApi.export(normaliseDefinition(lastDefinition));
    if (response.data.truncated) toast.warning(`Export limited to ${catalog.max_rows.toLocaleString("en-IN")} rows`);
    return response.data.rows;
  };

  // ── The report view ──────────────────────────────────────────────────────
  if (view === "report") {
    return (
      <div className="space-y-6">
        <PageHeader
          title={resultTitle}
          subtitle={result
            ? `${result.pagination.total.toLocaleString("en-IN")} rows · ${result.window.label}: ${windowLabel(result)}`
            : "Choose the subject, fields and time window, then run it."}
          action={(
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => setView("library")}>
                <ArrowLeft className="h-4 w-4" /> All reports
              </Button>
              {/* Two buttons, one dialog. They are the same choice — which
                  columns this report is — and somebody who wants the file and
                  somebody who wants to change the table both arrive at it
                  without having to know that. Download is spelled out because
                  it was previously a ⋮ menu that people did not find. */}
              <Button variant="outline" disabled={!result} onClick={() => setCustomiseOpen(true)}>
                <SlidersHorizontal className="h-4 w-4" /> Customise
              </Button>
              <Button disabled={!result} onClick={() => setCustomiseOpen(true)}>
                <Download className="h-4 w-4" /> Download
              </Button>
            </div>
          )}
        />

        {resultWhy && <p className="rounded-xl border bg-muted/20 px-4 py-3 text-sm text-muted-foreground">{resultWhy}</p>}

        {result && (
          /* One row, one baseline. The boxes, the Clear button and the line
             that says what is on screen all sit on the bottom of the fields —
             the explanation used to be a right-aligned paragraph two lines deep,
             which made the strip tall and left the two date boxes floating in
             the middle of it. */
          <div className="rounded-xl border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-40 space-y-1.5">
                <Label htmlFor="report-date-from" className="text-xs">From date</Label>
                <Input id="report-date-from" type="date" value={dateFrom}
                       max={dateTo || undefined}
                       onChange={(e) => applyDates(e.target.value, dateTo)} />
              </div>
              <div className="w-40 space-y-1.5">
                <Label htmlFor="report-date-to" className="text-xs">To date</Label>
                <Input id="report-date-to" type="date" value={dateTo}
                       min={dateFrom || undefined}
                       onChange={(e) => applyDates(dateFrom, e.target.value)} />
              </div>
              {(dateFrom || dateTo) && (
                <Button variant="ghost" disabled={running} onClick={() => applyDates("", "")}>
                  Clear dates
                </Button>
              )}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              Showing {result.window.label.toLowerCase()} {windowLabel(result).toLowerCase()}.
              Leave both blank for the window this report was built with.
              {hiddenCount > 0 && ` ${hiddenCount} column${hiddenCount === 1 ? "" : "s"} hidden by Customise.`}
            </p>
          </div>
        )}

        {/* Only a from-scratch report shows the definition builder. A curated
            one is already defined; customising it is the dialog. */}
        {isBuild && (
          <SectionCard
            title="Build this report"
            subtitle="Pick the subject, the fields and the time window."
            headerAction={(
              <Button onClick={() => void runBuilder({ page: 1 })} disabled={running || !definition.dataset}>
                <Play className="h-4 w-4" /> {running ? "Running…" : "Run report"}
              </Button>
            )}
          >
            {loadingHome ? <Skeleton className="h-96 w-full" /> : (
              <ReportDefinitionBuilder
                datasets={catalog.datasets}
                ranges={catalog.ranges}
                pageSizes={catalog.page_sizes}
                definition={definition}
                onChange={setDefinition}
              />
            )}
          </SectionCard>
        )}

        <SectionCard title="Results" bodyPadding="p-0">
          {running && !result ? (
            <div className="p-4"><ReportResultTable columns={[]} rows={[]} loading /></div>
          ) : result ? (
            <>
              <ReportResultTable columns={visibleColumns} rows={result.rows} totals={result.totals} loading={running} />
              <div className="p-4">
                <PaginationBar
                  page={result.pagination.page}
                  totalPages={result.pagination.total_pages}
                  total={result.pagination.total}
                  perPage={result.pagination.per_page}
                  onPage={(page) => void runBuilder({ ...lastDefinition, page })}
                  onPerPage={(perPage) => void runBuilder({ ...lastDefinition, page: 1, per_page: perPage })}
                  loading={running}
                />
              </div>
            </>
          ) : (
            <div className="px-6 py-12 text-center">
              <FileText className="mx-auto h-8 w-8 text-muted-foreground" />
              <p className="mt-3 text-sm text-muted-foreground">
                Pick your fields above and press Run report.
              </p>
            </div>
          )}
        </SectionCard>

        {result && (
          <ExportDialog
            open={customiseOpen}
            onOpenChange={setCustomiseOpen}
            reportKey={columnStoreKey(result, originPreset)}
            heading={`Customise ${resultTitle}`}
            description="Tick the columns you want and drag them into order — the table behind this changes as you go, and the file is a copy of it. Name a set to have it waiting next time."
            closeLabel="Save"
            onColumnsChange={applyColumnChoice}
            title={resultTitle}
            filename={`mptv-${result.dataset}-${result.window.from ?? "all"}-to-${result.window.to ?? "all"}`}
            columns={exportColumns}
            rows={result.rows}
            fetchAll={fetchExportRows}
            totalRows={result.pagination.total}
          />
        )}
      </div>
    );
  }

  // ── The library ──────────────────────────────────────────────────────────
  return (
    <div className="space-y-8">
      <PageHeader
        title="Reports"
        subtitle="Pick a question. Every report can be customised and downloaded."
        action={(
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              value={librarySearch}
              onChange={(event) => setLibrarySearch(event.target.value)}
              placeholder="Find a report…"
              containerClassName="w-56"
            />
          </div>
        )}
      />

      {loadingHome ? (
        <div className="space-y-8">
          {Array.from({ length: 2 }).map((_, section) => (
            <div key={section} className="space-y-4">
              <Skeleton className="h-5 w-40" />
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {Array.from({ length: 3 }).map((_, card) => <Skeleton key={card} className="h-36 w-full rounded-xl" />)}
              </div>
            </div>
          ))}
        </div>
      ) : needle && visiblePresets.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted-foreground">
          Nothing matches “{librarySearch.trim()}”. Try a shorter word, or build a report from scratch.
        </p>
      ) : (
        <div className="space-y-8">
          {Object.entries(catalog.categories).map(([category, label]) => {
            const rows = visiblePresets.filter((preset) => preset.category === category);
            if (rows.length === 0) return null;
            const Icon = CATEGORY_ICONS[category] ?? BarChart3;
            return (
              <section key={category} className="space-y-4">
                <SectionHeading label={label} count={rows.length} />
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {rows.map((preset) => (
                    <ReportCard
                      key={preset.key}
                      icon={Icon}
                      name={displayReportName(preset.key, preset.name)}
                      lede={preset.lede || preset.why}
                      badge={preset.dataset_label}
                      disabled={running}
                      onOpen={() => void openPreset(preset.key)}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {catalog.issues.length > 0 && (
        <SectionCard title="Catalogue checks" subtitle="Visible only in development.">
          <ul className="list-disc space-y-1 pl-5 text-sm text-destructive">
            {catalog.issues.map((issue) => <li key={issue}>{issue}</li>)}
          </ul>
        </SectionCard>
      )}
    </div>
  );
}

function SectionHeading({ label, count }: { label: string; count: number }) {
  return (
    <div className="flex items-center gap-2">
      <h2 className="text-xl font-semibold text-foreground">{label}</h2>
      <Badge className="border bg-muted text-muted-foreground font-normal">{count}</Badge>
    </div>
  );
}

/**
 * A card is one button.
 *
 * The whole tile opens the report rather than a "Run" button inside it: a card
 * that looks clickable everywhere but only works in one 80px corner is the kind
 * of thing people quietly learn to distrust.
 *
 * The line under the name is the report's lede, held to two lines. It used to be
 * the full `why` — several sentences on some reports, three hundred characters
 * on one — printed into a tile in a grid of forty-four, which turned a library
 * you scan into a wall of prose you read. The whole of `why` is still there when
 * the report is open, where there is room for it.
 */
function ReportCard({ icon: Icon, name, lede, badge, disabled, onOpen }: {
  icon: typeof BarChart3;
  name: string;
  lede: string;
  badge?: string;
  disabled?: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={disabled}
      title={lede}
      className={cn(
        "flex h-full flex-col rounded-xl border bg-card p-5 text-left shadow-sm transition-colors",
        "hover:border-primary/40 hover:bg-muted/30",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        disabled && "pointer-events-none opacity-60",
      )}
    >
      <span className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
        <Icon className="h-5 w-5 text-primary" />
      </span>
      <span className="text-base font-semibold text-card-foreground">{name}</span>
      <span className="mt-2 line-clamp-2 text-sm text-muted-foreground">{lede}</span>
      {badge && (
        <span className="mt-4 inline-flex w-fit rounded-md border bg-muted px-2 py-0.5 text-xs text-muted-foreground">
          {badge}
        </span>
      )}
    </button>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

function windowLabel(result: ReportResult): string {
  if (!result.window.from || !result.window.to) return "All time";
  return `${result.window.from} to ${result.window.to}`;
}
