import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { Ban, CalendarDays, Factory, GraduationCap, Layers, MapPin, Scissors, Tag, Trash2, Undo2, User } from "lucide-react";
import { toast } from "sonner";
import { NewTagsDialog } from "@/pages/catalog/LabelJobs";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { Panel } from "@/components/erp/Panel";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { FilterSelect } from "@/components/FilterSelect";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate } from "@/lib/format";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import { metres, type CutOrderDetail, type CutOrderRow } from "./types";

/** How the cut was planned (cut_orders.plan_mode), in words. */
const PLAN_WORDS: Record<string, string> = { manual: "By hand", single: "One size", packs: "Multi-set pieces", mixed: "A mix of sizes", requirement: "For a size mix" };

interface CutSummary { counts: Record<string, number>; last30: { cuts: number; sets: number; metres_used: number; wastage: number; wastage_pct: number } }

/** PR-03 Cutting & Yield — every cut: rolls in, pieces out, wastage and remnants recorded apart. */
export default function Cutting() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { stockLocations, schools } = useReference();
  const list = useServerList<CutOrderRow, CutSummary>(listFetcher("/cut-orders"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["purpose", "location_id", "school_id", "tab"], tabKeys: ["purpose", "tab"] });
  useOpenRedirect((id) => `/production/cutting/${id}`);
  const s = list.summary?.last30;
  const counts = list.summary?.counts ?? {};
  const tab = list.filters.tab === "cancelled" ? "cancelled" : list.filters.purpose || "";

  // Back from the planner: open the cut just posted.
  useEffect(() => {
    const id = (location.state as { openCut?: number } | null)?.openCut;
    if (id) navigate(`/production/cutting/${id}`, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  const columns: Column<CutOrderRow>[] = [
    { key: "no", label: "Cut", sortKey: "date", render: (r) => <div data-list-cell=""><p><strong>{r.cut_no}</strong><small>{formatDate(r.cut_date)}{r.status !== "posted" ? ` · ${r.status}` : ""}</small></p></div> },
    { key: "for", label: "Cut piece", render: (r) => <><span className="font-medium">{r.output_name}</span><Under>{r.school_name}</Under></> },
    { key: "where", label: "Location", sortKey: "location", render: (r) => <>{r.location_name}<Under>{r.location_type === "stall" ? "at the stall" : r.purpose === "production" ? `for ${r.wo_no ?? "a work card"}` : "for sale"}</Under></> },
    { key: "sets", label: "Sets", align: "right", render: (r) => <><strong className="tabular-nums">{r.pieces_sets}</strong><small className="block max-w-[14rem] truncate text-xs text-muted-foreground" title={r.size_mix ?? undefined}>{r.size_mix}</small></> },
    { key: "used", label: "Fabric used", align: "right", render: (r) => <>{metres(r.metres_used)}<Under>{r.roll_count} roll{r.roll_count === 1 ? "" : "s"} · {r.fabric_name}</Under></> },
    { key: "waste", label: "Wasted", sortKey: "wastage", align: "right", render: (r) => <span className={cn(r.wastage_pct > 3 && "font-semibold text-warning")}>{metres(r.metres_wastage + r.metres_scrapped)}<small className="block text-xs font-normal">{r.wastage_pct}%</small></span> },
    { key: "rem", minor: true, label: "Back to stock", align: "right", render: (r) => metres(r.metres_remnant) },
  ];

  return (
    <Screen code="PR-03" title="Cutting" subtitle="Rolls in, pieces out, and what was wasted" description="Plan how many sets a roll gives with the least waste, then record what was cut."
      actions={can("cutting.view") && <Button asChild><Link to="/production/cutting/new"><Scissors className="h-4 w-4" /> New cut</Link></Button>}>
      <FigureRow items={[
        { label: "Cuts in 30 days", value: s?.cuts ?? 0 },
        { label: "Sets cut", value: s?.sets ?? 0 },
        { label: "Fabric used", value: metres(s?.metres_used ?? 0) },
        { label: "Wasted", value: `${metres(s?.wastage ?? 0)} · ${s?.wastage_pct ?? 0}%`, tone: (s?.wastage_pct ?? 0) > 3 ? "warn" : "good" },
      ]} />
      <div>
        <ListTabs ariaLabel="Cuts" value={tab} onValueChange={(v) => list.setFilters(v === "cancelled" ? { purpose: "", tab: "cancelled" } : { purpose: v, tab: "" })}
          tabs={[{ value: "", label: "All cuts" }, { value: "sale", label: "For sale", count: counts.sale }, { value: "production", label: "For work cards", count: counts.production }, { value: "cancelled", label: "Cancelled" }]} />
        <ListShell list={list} columns={columns} moreSorts={[{ label: "Cut number", sortKey: "cut_no" }]} searchPlaceholder="Cut number, piece, school or roll…" rowHref={(r) => `/production/cutting/${r.id}`} rowLabel={(r) => r.cut_no} itemLabel="cuts" empty="No cuts here"
          mainFilter={<FilterSelect icon={MapPin} value={list.filters.location_id} onChange={(v) => list.setFilter("location_id", v)} allLabel="All locations" options={stockLocations.map((l) => ({ value: String(l.id), label: l.name }))} />}
          moreFilters={<FilterSelect icon={GraduationCap} value={list.filters.school_id} onChange={(v) => list.setFilter("school_id", v)} allLabel="All schools" options={schools.map((x) => ({ value: String(x.id), label: x.name }))} />} />
      </div>
      <Checks items={["Metres per piece come from the school pattern's cutting standard; the rest of the fabric used is waste.", "An end long enough to use stays on its roll; a short one is scrapped.", "A cut can be cancelled while its pieces are still on the shelf."]} />
    </Screen>
  );
}

/** The second fact of a cell, in small grey text under the first. */
const Under = ({ children }: { children?: ReactNode }) => (children ? <small className="block text-xs font-normal text-muted-foreground">{children}</small> : null);

export function CutDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const c = useFetch<CutOrderDetail>(id ? `/cut-orders/${id}` : null);
  const [cancel, setCancel] = useState(false);
  const [bundleTags, setBundleTags] = useState(false);
  const d = c.data;
  const firstLine = d?.lines?.[0];
  return (
    <RecordDrawer open={!!id} onOpenChange={(o) => !o && onClose()} loading={c.loading} error={c.error} wide
      title={d?.cut_no ?? "Cut"} badge={d && <StatusBadge value={d.status === "posted" ? "cut" : d.status} />}
      subtitle={d && [d.output_name, d.school_name].filter(Boolean).join(" · ")}
      eyebrow={d?.created_by_name ? `Recorded by ${d.created_by_name}` : undefined}
      facts={d ? [
        { icon: MapPin, label: "Cut at", value: d.location_name },
        { icon: CalendarDays, label: "Date", value: formatDate(d.cut_date) },
        { icon: Factory, label: "Cut for", value: d.purpose === "production" ? d.wo_no ?? "Work card" : "Sale" },
        { icon: User, label: "Cutter", value: d.cutter_name },
      ] : undefined}
      figures={d ? [
        { label: "Sets cut", icon: Layers, value: qty(d.pieces_sets, "set"), sub: d.size_mix ?? "" },
        { label: "Fabric used", icon: Scissors, value: metres(d.metres_used), sub: `${d.rolls.length} roll${d.rolls.length === 1 ? "" : "s"}` },
        { label: "Wasted", icon: Trash2, value: metres(d.metres_wastage + d.metres_scrapped), sub: `${d.wastage_pct}% of the fabric`, tone: d.wastage_pct > 3 ? "warn" : undefined },
        { label: "Back to stock", icon: Undo2, value: metres(d.metres_remnant), sub: "left on the rolls" },
      ] : undefined}
      side={d && <>
        <Panel title="Details">
          <Facts cols={2} items={[
            ["Fabric", d.fabric_name], ["In the pieces", metres(d.metres_pieces)], ["Cutting waste", metres(d.metres_wastage)], ["Scrapped ends", metres(d.metres_scrapped)],
            ["Planned", PLAN_WORDS[d.plan_mode] ?? d.plan_mode], ["Why over the standard", d.variance_note],
          ]} />
        </Panel>
        {d.notes && <Panel title="Notes"><p className="whitespace-pre-line text-sm">{d.notes}</p></Panel>}
      </>}
      actions={d && d.status === "posted" && <>
        {can(["labels.print", "stock.transfer", "production.manage"]) && (
          <Button size="sm" variant="outline" onClick={() => setBundleTags(true)}>
            <Tag className="h-4 w-4" /> Make bundle tags
          </Button>
        )}
        {can("cutting.manage") && <Button size="sm" variant="destructiveOutline" onClick={() => setCancel(true)}><Ban className="h-4 w-4" /> Cancel cut</Button>}
      </>}>
      {d && <>
        <DrawerSection title="Pieces">
          <MiniTable rows={d.lines} columns={[
            { label: "Size", render: (l) => <strong>{l.size ?? "Free"}</strong> }, { label: "Piece", render: (l) => `${l.pack_sets}-set × ${l.packs}` },
            { label: "Sets", align: "right", render: (l) => l.qty_sets }, { label: "Metres per set", align: "right", render: (l) => l.metres_per_set }, { label: "Metres", align: "right", render: (l) => metres(l.metres) },
            { label: "Barcode", render: (l) => <span className="font-mono text-xs">{l.barcode ?? "—"}</span> },
          ]} />
        </DrawerSection>
        <DrawerSection title="Rolls">
          <MiniTable rows={d.rolls} columns={[
            { label: "Roll", render: (r) => <span>{r.roll_id ? <Link className="font-mono text-primary hover:underline" to={`/inventory/rolls/${r.roll_id}`}>{r.roll_no ?? r.lot_no}</Link> : <span className="font-mono">{r.roll_no ?? (r.lot_no || "Loose")}</span>}{d.components.length > 1 && <span className="block text-xs text-muted-foreground">{r.fabric_label}</span>}</span> }, { label: "Had", align: "right", render: (r) => metres(r.metres_before) },
            { label: "Pieces", align: "right", render: (r) => metres(r.metres_pieces) }, { label: "Wasted", align: "right", render: (r) => metres(r.metres_wastage) },
            { label: "Left", align: "right", render: (r) => <span>{metres(r.metres_left)}<span className="block text-xs text-muted-foreground">{r.remnant_action === "scrap" ? "scrapped" : "kept"}</span></span> },
          ]} />
        </DrawerSection>
        {d.components.length > 1 && (
          <DrawerSection title="Each fabric of the set">
            <MiniTable rows={d.components} columns={[
              { label: "Fabric", render: (c) => <span><strong>{c.component ?? (c.component_no === 1 ? "Main fabric" : `Fabric ${c.component_no}`)}</strong><span className="block text-xs text-muted-foreground">{c.fabric_label}</span></span> },
              { label: "Rolls", align: "right", render: (c) => c.rolls }, { label: "Pieces", align: "right", render: (c) => metres(c.metres_pieces) },
              { label: "Wasted", align: "right", render: (c) => metres(c.metres_wastage) }, { label: "Left on rolls", align: "right", render: (c) => metres(c.metres_left) },
            ]} />
          </DrawerSection>
        )}
      </>}
      {bundleTags && d && (
        <NewTagsDialog
          onClose={() => setBundleTags(false)}
          suppressToast
          prefill={{
            variant_id: firstLine?.variant_id,
            variant_label: firstLine ? `${d.output_name}${firstLine.size ? ` · ${firstLine.size}` : ""}` : undefined,
            qty: firstLine ? Math.max(1, Math.round(firstLine.qty_sets)) : 20,
            lines: (d.lines ?? []).map((l) => ({
              variant_id: l.variant_id,
              label: `${d.output_name}${l.size ? ` · ${l.size}` : ""}`,
              qty: Math.max(1, Math.round(l.qty_sets)),
            })),
            location_id: d.location_id,
            source_type: "cut",
            source_ref: d.cut_no,
          }}
          onDone={(r) => {
            setBundleTags(false);
            toast.success(r?.message || "Bundle tags created", {
              action: { label: "Open bundle tags", onClick: () => navigate(`/inventory/labels?tab=tags&q=${encodeURIComponent(d.cut_no)}`) },
            });
          }}
        />
      )}
      {cancel && d && <ReasonDialog title={`Cancel ${d.cut_no}?`} description="The pieces leave stock and the fabric goes back on the rolls. Only while the pieces are still here." submit="Cancel cut"
        onClose={() => setCancel(false)}
        onSubmit={async (reason, idempotencyKey) => { const r = await api.post(`/cut-orders/${d.id}/cancel`, { reason }, { idempotencyKey }); c.reload(); onChanged(); return r; }} />}
    </RecordDrawer>
  );
}
