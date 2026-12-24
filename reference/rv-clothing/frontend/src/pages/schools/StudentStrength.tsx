import { useEffect, useState } from "react";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowUpRight, Download, Eye, FileUp, Loader2, Plus, Save, Trash2, TrendingUp } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FigureRow } from "@/components/erp/FigureRow";
import { Checks, MiniTable } from "@/components/erp/RecordDrawer";
import { CardTable } from "@/components/erp/CardTable";
import { Panel } from "@/components/erp/Panel";
import { SchoolSelect } from "@/components/erp/Pickers";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { NumberStepper } from "@/components/forms";
import { nextClassLabel, normaliseClassLabel, normaliseSeasonLabel } from "@/lib/classLabels";

interface GridRow { class_label: string; class_name: string; boys: number; girls: number; source: string; versions: { boys: number | null; girls: number | null } }
interface Grid { school_id: number; season: string; rows: GridRow[]; totals: { boys: number; girls: number; students: number }; seasons: { season: string; students: number; updated_at: string }[]; pattern_classes: string[] }
interface HistorySeason { school_id: number; school_name: string; season: string; lines_count: number; pieces: number }
interface Row { class_label: string; boys: string; girls: string }

const showClass = (c: string) => ({ PREKG: "Pre-KG", NURSERY: "Nursery" } as Record<string, string>)[c] ?? c;

/**
 * SC-04 Student strength (docs/SCHOOL-PRODUCTION-PLAN.md §3): the students of each class, boys and girls, for a
 * season — what a school production plan's quota is worked out from — and last seasons' sales imported from
 * before this system.
 */
export default function StudentStrength() {
  const { can } = useAuth();
  const edit = can(["schools.manage", "production.plan"]);
  const [params, setParams] = useSearchParams();
  const school = Number(params.get("school_id")) || null;
  const [season, setSeason] = useState(params.get("season") ?? "");
  const { data, loading, error, reload } = useFetch<Grid>(school ? "/school-strength" : null, { school_id: school, season: params.get("season") ?? undefined });
  const [rows, setRows] = useState<Row[]>([]);
  const [newClass, setNewClass] = useState("");
  const [busy, setBusy] = useState(false);
  const [hist, setHist] = useState<HistorySeason[]>([]);
  const [histTick, setHistTick] = useState(0);
  const [remove, setRemove] = useState<string | null>(null);
  const [viewLines, setViewLines] = useState<string | null>(null);
  // The seasons imported for the school ride on the list's summary.
  useEffect(() => {
    if (!school) { setHist([]); return; }
    listFetcher<unknown, { seasons: HistorySeason[] }>("/sales-history")({ school_id: String(school), per_page: "25" })
      .then((r) => setHist((r.summary?.seasons ?? []).filter((h) => h.school_id === school))).catch(() => setHist([]));
  }, [school, histTick]);

  useEffect(() => {
    if (!data) return;
    setSeason(data.season);
    setRows(data.rows.map((r) => ({ class_label: r.class_label, boys: String(r.boys || ""), girls: String(r.girls || "") })));
  }, [data]);

  const choose = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k); }
    setParams(next, { replace: true });
  };
  /** Add the typed class to the grid — the button and the Enter key both come here. Roman numerals and prefixes become the stored label (IX → 9), like the server does. */
  const addClass = () => {
    const c = normaliseClassLabel(newClass);
    if (!c) return;
    if (rows.some((r) => normaliseClassLabel(r.class_label) === c)) { toast.error(`Class ${showClass(c)} is already in the grid`); return; }
    setRows([...rows, { class_label: c, boys: "", girls: "" }]);
    setNewClass("");
  };

  const targetSeason = normaliseSeasonLabel(season) || normaliseSeasonLabel(data?.season ?? "");
  const total = (k: "boys" | "girls") => rows.reduce((s, r) => s + Number(r[k] || 0), 0);
  const dirty = data ? JSON.stringify(rows.map((r) => [r.class_label, Number(r.boys || 0), Number(r.girls || 0)])) !== JSON.stringify(data.rows.map((r) => [r.class_label, r.boys, r.girls])) || targetSeason !== normaliseSeasonLabel(data.season) : false;
  const { markClean } = useUnsavedChanges(dirty || !!newClass, "student-strength");
  const missing = (data?.pattern_classes ?? []).filter((c) => !rows.some((r) => r.class_label === c));
  const fromSeason = async (s: string) => {
    try {
      const r = await api.get<Grid>("/school-strength", { school_id: school, season: s });
      setRows(r.data.rows.map((x) => ({ class_label: x.class_label, boys: String(x.boys || ""), girls: String(x.girls || "") })));
      toast.success(`Started from ${s}. Change what is different and save for ${targetSeason || season}.`);
    } catch (e) { toast.error(errorMessage(e)); }
  };
  // AN-37: Compare against the target season typed in the grid (normalised), not the previously loaded season.
  const prevSeason = [...(data?.seasons ?? [])]
    .map((x) => x.season)
    .filter((x) => normaliseSeasonLabel(x) < targetSeason)
    .sort((a, b) => normaliseSeasonLabel(a).localeCompare(normaliseSeasonLabel(b)))
    .pop() ?? null;
  const prev = useFetch<Grid>(school && prevSeason ? "/school-strength" : null, { school_id: school, season: prevSeason ?? undefined });
  const prevTotal = (label: string) => { const r = prev.data?.rows.find((x) => x.class_label === label); return r ? r.boys + r.girls : null; };
  /** Last season's classes move up one class along the school's class sequence (class 12 leaves). New entrants are typed in. */
  const promote = () => {
    if (!prev.data) return;
    const sequence = [
      ...prev.data.rows.map((r) => r.class_label),
      ...rows.map((r) => r.class_label),
      ...(data?.pattern_classes ?? []),
    ];
    const byTarget = new Map<string, { boys: number; girls: number }>();
    for (const r of prev.data.rows) {
      const next = nextClassLabel(r.class_label, sequence);
      if (!next) continue;
      const cur = byTarget.get(next) ?? { boys: 0, girls: 0 };
      byTarget.set(next, { boys: cur.boys + Number(r.boys || 0), girls: cur.girls + Number(r.girls || 0) });
    }
    const moved: Row[] = Array.from(byTarget.entries()).map(([class_label, c]) => ({
      class_label,
      boys: String(c.boys || ""),
      girls: String(c.girls || ""),
    }));
    setRows(moved);
    toast.success(`Started from ${prevSeason}, every class one up. Add the new first-year children and save for ${targetSeason || season}.`);
  };
  const exportCsv = () => {
    const csv = ["Class,Boys,Girls,Total", ...rows.map((r) => [showClass(r.class_label), Number(r.boys || 0), Number(r.girls || 0), Number(r.boys || 0) + Number(r.girls || 0)].join(","))].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = `student-strength-${targetSeason || season || "season"}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  const save = async () => {
    const saveSeason = normaliseSeasonLabel(season);
    setBusy(true);
    try {
      const versions: Record<string, number> = {};
      if (data && saveSeason === normaliseSeasonLabel(data.season)) for (const r of data.rows) { if (r.versions.boys) versions[`${r.class_label}|boys`] = r.versions.boys; if (r.versions.girls) versions[`${r.class_label}|girls`] = r.versions.girls; }
      const r = await api.put<Grid>("/school-strength", { school_id: school, season: saveSeason, versions, rows: rows.map((x) => ({ class_label: x.class_label, boys: Number(x.boys || 0), girls: Number(x.girls || 0) })) });
      const savedSeason = r.data?.season || saveSeason;
      setSeason(savedSeason);
      toast.success(r.message ?? "Saved");
      markClean();
      choose({ season: savedSeason });
      void reload();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <Screen code="SC-04" title="Student Strength" description="Students in each class, boys and girls, for a season. A School Job Card works out its quantities from this."
      actions={school && <>
        {rows.length > 0 && <Button variant="outline" onClick={exportCsv}><Download className="h-4 w-4" /> Export CSV</Button>}
        {can("production.plan") && !dirty && rows.length > 0 && <Button variant="outline" asChild><Link to={`/production/plans/new?school_id=${school}&season=${encodeURIComponent(season)}`}><ArrowUpRight className="h-4 w-4" /> Create School Job Card</Link></Button>}
        {edit && <Button onClick={save} disabled={busy || !season.trim() || !dirty}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save strength</Button>}
      </>}>
      <div className="grid grid-cols-1 gap-3 rounded-xl border bg-card p-4 shadow-sm sm:grid-cols-[18rem_12rem_1fr]">
        <Field label="School"><SchoolSelect value={school} onChange={(v) => choose({ school_id: v ? String(v) : null, season: null })} placeholder="Choose a school" /></Field>
        <Field label="Season" hint="The academic year planned for"><Input className="max-w-[10rem]" value={season} onChange={(e) => setSeason(e.target.value)} placeholder="2027-28" disabled={!school} /></Field>
        {!!data?.seasons.length && (
          <Field label="Seasons on file">
            <div className="flex flex-wrap gap-1.5">{data.seasons.map((s) => (
              <button key={s.season} type="button" aria-pressed={s.season === data.season} onClick={() => choose({ season: s.season })} className={`cursor-pointer rounded-full border px-3 py-1 text-xs transition-colors ${s.season === data.season ? "border-primary bg-primary font-semibold text-primary-foreground shadow-sm" : "border-input bg-card hover:border-primary/50 hover:bg-muted"}`}>{s.season} · {s.students}</button>
            ))}</div>
          </Field>
        )}
      </div>
      {!school && <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">Choose a school to see or enter its strength.</p>}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {school && data && (
        <FigureRow className="[&>*:last-child:nth-child(odd)]:col-span-2" items={[
          { label: "All students", value: (total("boys") + total("girls")).toLocaleString("en-IN"), sub: `${rows.length} ${rows.length === 1 ? "class" : "classes"}` },
          { label: "Boys in all", value: total("boys").toLocaleString("en-IN") },
          { label: "Girls in all", value: total("girls").toLocaleString("en-IN") },
          ...(prev.data ? [{ label: `Students in ${prevSeason}`, value: prev.data.totals.students.toLocaleString("en-IN") }] : []),
        ]} />
      )}
      {school && data && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <Panel title={`Classes · ${season || "new season"}`} className="lg:col-span-2" action={loading ? <Loader2 className="h-4 w-4 animate-spin" /> : undefined}>
            <CardTable>
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground"><tr><th className="px-3 py-2 text-left">Class</th><th className="w-36 min-w-[9rem] px-3 py-2 text-right">Boys</th><th className="w-36 min-w-[9rem] px-3 py-2 text-right">Girls</th><th className="px-3 py-2 text-right">Total</th>{prevSeason && <th className="px-3 py-2 text-right" title={`Total in ${prevSeason}`}>Last season</th>}<th className="w-10" /></tr></thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.class_label} className="border-t">
                      <td className="px-3 py-1.5 font-medium">{showClass(r.class_label)}</td>
                      {(["boys", "girls"] as const).map((k) => (
                        <td key={k} className="w-36 min-w-[9rem] px-3 py-1.5 text-right"><NumberStepper className="ml-auto" min={0} disabled={!edit} aria-label={`${k} in class ${showClass(r.class_label)}`}
                          value={r[k]} onChange={(v) => setRows(rows.map((x, j) => (j === i ? { ...x, [k]: v } : x)))} /></td>
                      ))}
                      <td className="px-3 py-1.5 text-right tabular-nums">{Number(r.boys || 0) + Number(r.girls || 0)}</td>
                      {prevSeason && (() => { const was = prevTotal(r.class_label); const now = Number(r.boys || 0) + Number(r.girls || 0); return <td className="px-3 py-1.5 text-right text-xs tabular-nums text-muted-foreground">{was === null ? "—" : <>{was}{now !== was && <span className={now > was ? "ml-1 text-success" : "ml-1 text-warning"}>{now > was ? "+" : ""}{now - was}</span>}</>}</td>; })()}
                      <td>{edit && <Button size="icon" variant="outline" aria-label={`Remove class ${showClass(r.class_label)}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>}</td>
                    </tr>
                  ))}
                  {!rows.length && <tr><td colSpan={prevSeason ? 6 : 5} className="px-3 py-6 text-center text-muted-foreground">No classes yet for {season || "this season"}.</td></tr>}
                </tbody>
                <tfoot className="border-t bg-muted/30 font-semibold"><tr><td className="px-3 py-2">Total</td><td className="px-3 py-2 text-right tabular-nums"><span className="mr-2 text-xs font-normal text-muted-foreground sm:hidden">Boys</span>{total("boys")}</td><td className="px-3 py-2 text-right tabular-nums"><span className="mr-2 text-xs font-normal text-muted-foreground sm:hidden">Girls</span>{total("girls")}</td><td className="px-3 py-2 text-right tabular-nums"><span className="mr-2 text-xs font-normal text-muted-foreground sm:hidden">All</span>{total("boys") + total("girls")}</td>{prevSeason && <td />}<td /></tr></tfoot>
              </table>
            </CardTable>
            {edit && (
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <Field label="Add a class" className="w-40"><Input data-own-enter="" value={newClass} onChange={(e) => setNewClass(e.target.value)} placeholder="LKG, 4, Class IX" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addClass(); } }} /></Field>
                <Button variant="outline" disabled={!newClass.trim()} onClick={addClass}><Plus className="h-4 w-4" /> Add</Button>
                {missing.length > 0 && <Button variant="outline" onClick={() => setRows([...rows, ...missing.map((c) => ({ class_label: c, boys: "", girls: "" }))])}><Plus className="h-4 w-4" /> The classes the patterns name ({missing.map(showClass).join(", ")})</Button>}
                {prevSeason && <Button variant="outline" onClick={promote} disabled={!prev.data}><TrendingUp className="h-4 w-4" /> Promote {prevSeason} (+1 class)</Button>}
                {data.seasons.filter((s) => s.season !== season).length > 0 && (
                  <div className="w-fit min-w-[14rem] max-w-full"><NativeSelect value="" onChange={(s) => s && fromSeason(s)} placeholder="Start from another season…" options={data.seasons.filter((s) => s.season !== season).map((s) => ({ value: s.season, label: `${s.season} (${s.students})` }))} /></div>
                )}
              </div>
            )}
            {dirty && <p className="mt-2 text-xs text-warning">Not saved yet.</p>}
          </Panel>
          <div className="space-y-5">
            <Panel title="Last seasons' sales (imported)" action={can("data.import") ? <Button asChild size="sm" variant="outline"><Link to="/settings/data"><FileUp className="h-4 w-4" /> Import</Link></Button> : undefined}>
              <MiniTable rows={hist} empty="Nothing imported. This system's own bills and orders are read as they are." columns={[
                { label: "Season", render: (h) => <button type="button" className="font-medium text-primary hover:underline" onClick={() => setViewLines(h.season)}>{h.season}</button> }, { label: "Sizes", align: "right", render: (h) => h.lines_count }, { label: "Pieces", align: "right", render: (h) => h.pieces },
                { label: "", align: "right", render: (h) => <Button size="icon" variant="outline" aria-label={`View lines of ${h.season}`} onClick={() => setViewLines(h.season)}><Eye className="h-4 w-4" /></Button> },
                { label: "", align: "right", render: (h) => (can("data.import") ? <Button size="icon" variant="outline" aria-label={`Remove ${h.season}`} onClick={() => setRemove(h.season)}><Trash2 className="h-4 w-4" /></Button> : null) },
              ]} />
            </Panel>
            <Checks items={[
              "Class III, Std 3 and 3 are one class; LKG, UKG and Pre-KG sort before class 1.",
              "A plan counts the classes its patterns name: boys, girls or both, as each class group says.",
              "Strength can also come from a spreadsheet: Settings → Data import → Student strength.",
            ]} />
          </div>
        </div>
      )}
      {viewLines && school && <HistoryLinesDialog schoolId={school} season={viewLines} onClose={() => setViewLines(null)} />}
      {remove && school && (
        <ReasonDialog title={`Remove the ${remove} sales`} submit="Remove" label="Why? (for the audit log)" description="The imported sales of this season are taken out, so a corrected file can be imported."
          onClose={() => setRemove(null)} onSubmit={async () => { const r = await api.delete(`/sales-history?school_id=${school}&season=${encodeURIComponent(remove)}`); setHistTick((x) => x + 1); return r; }} />
      )}
    </Screen>
  );
}

/** The imported lines of one past season, so the owner can check what a plan is reading. */
function HistoryLinesDialog({ schoolId, season, onClose }: { schoolId: number; season: string; onClose: () => void }) {
  const lines = useFetch<{ id: number; item_name: string; size: string | null; variant_sku: string; pattern_name: string | null; qty: number }[]>("/sales-history", { school_id: schoolId, season, per_page: 200 });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>Sales of {season} (imported)</DialogTitle></DialogHeader>
        <div className="max-h-[60vh] overflow-auto">
          <MiniTable rows={lines.data ?? []} empty={lines.loading ? "Loading…" : "Nothing imported for this season"} columns={[
            { label: "Item", render: (l) => <span>{l.item_name}{l.pattern_name && <span className="block text-xs text-muted-foreground">Pattern {l.pattern_name}</span>}</span> },
            { label: "Size", render: (l) => l.size ?? "—" }, { label: "SKU", render: (l) => <span className="font-mono text-xs">{l.variant_sku}</span> },
            { label: "Pieces", align: "right", render: (l) => l.qty },
          ]} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
