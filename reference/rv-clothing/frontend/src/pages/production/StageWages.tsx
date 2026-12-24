import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { IndianRupee, Pencil } from "lucide-react";
import { FormPage } from "@/components/erp/FormPage";
import { Checks } from "@/components/erp/RecordDrawer";
import { FieldGroup, MoneyInput, SwitchRow } from "@/components/forms";
import { Field } from "@/components/raymond/Field";
import { ListExport } from "@/components/raymond/ListExport";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import type { ExportSpec } from "@/lib/exportColumns";
import { inr } from "@/lib/format";
import { STAGES, STAGE_LABEL, type Stage } from "@/pages/jobwork/jobwork";
import { SectionActions } from "./ProductionPanel";

type WageStage = Exclude<Stage, "done">;
interface WageRate { id: number; item_id: number | null; stage: WageStage; rate_per_pc: number; active: boolean }
interface WageRow { id: number; item_id: number | null; item_name: string; item_sku: string; rates: Partial<Record<WageStage, WageRate>> }
interface WageSummary { default_rates: Partial<Record<WageStage, WageRate>> }
const wageStages = STAGES.filter((s): s is WageStage => s !== "done");

const STAGE_WAGE_EXPORT: ExportSpec = {
  key: "stage-wages",
  title: "Stage Wages",
  columns: [
    { key: "item_name", label: "Garment", value: (r: unknown) => (r as WageRow).item_name },
    { key: "item_sku", label: "SKU", value: (r: unknown) => (r as WageRow).item_sku || "Default" },
    ...wageStages.map((stage) => ({
      key: stage,
      label: `${STAGE_LABEL[stage]} / pc`,
      value: (r: unknown) => {
        const own = (r as WageRow).rates?.[stage];
        return own?.active ? Number(own.rate_per_pc) : "";
      },
    })),
  ],
};

export default function StageWages() {
  const { can } = useAuth();
  return can("costing.view") ? <StageWageList canManage={can("costing.manage")} /> : null;
}

function StageWageList({ canManage }: { canManage: boolean }) {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const list = useServerList<WageRow, WageSummary>(listFetcher("/stage-wage-rates"), { defaultSort: "garment", defaultDir: "asc", scope: false });
  const rawItem = params.get("wage_item");
  const editId = rawItem !== null && /^\d+$/.test(rawItem) && Number.isSafeInteger(Number(rawItem)) ? Number(rawItem) : null;
  const edit = (id: number | null) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    next.set("section", "wages");
    if (id === null) next.delete("wage_item"); else next.set("wage_item", String(id));
    return next;
  });
  const columns: Column<WageRow>[] = [
    { key: "garment", label: "Garment", sortKey: "garment", render: (r) => <div data-list-cell=""><p><strong>{r.item_name}</strong><small>{r.item_sku || "Default for every garment"}</small></p></div> },
    ...wageStages.map((stage): Column<WageRow> => ({
      key: stage, label: `${STAGE_LABEL[stage]} / pc`, align: "right",
      render: (r) => {
        const own = r.rates[stage];
        const fallback = list.summary?.default_rates[stage];
        const rate = own?.active ? own : fallback?.active ? fallback : null;
        return <span className="tabular-nums">{rate ? inr(rate.rate_per_pc) : "—"}{r.item_id !== null && rate && rate !== own && <small className="block text-xs text-muted-foreground">Default</small>}{own && !own.active && <small className="block text-xs text-muted-foreground">Own rate inactive</small>}</span>;
      },
    })),
    ...(canManage ? [{ key: "edit", label: "", render: (r: WageRow) => <Button size="sm" variant="outline" aria-label={`Edit stage wages for ${r.item_name}`} onClick={(e) => { e.stopPropagation(); edit(r.id); }}><Pencil className="h-4 w-4" /> Edit</Button> }] : []),
  ];
  if (editId !== null && canManage) return <LoadWageForm key={editId} id={editId} onClose={() => edit(null)} onDone={() => { list.reload(); edit(null); }} />;
  return <div className="space-y-4">
    <SectionActions>
      {can("reports.financial") && <Button variant="outline" asChild><Link to="/reports?report=stage_wages">Wages report</Link></Button>}
      <ListExport spec={STAGE_WAGE_EXPORT} list={list} />
    </SectionActions>
    <ListShell list={list} columns={columns} searchPlaceholder="Garment or SKU…" itemLabel="garments" empty="No garments found" onRowClick={canManage ? (r) => edit(r.id) : undefined} />
    <Checks items={["Wages are for in-house work cards; outside job workers are paid their job rate.", "A garment's own rate comes before the All garments rate.", "Stages already finished keep the rate they were recorded with. A stage that was skipped is not paid."]} />
  </div>;
}

function LoadWageForm({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: () => void }) {
  const result = useFetch<WageRow[]>("/stage-wage-rates", { item_id: id, per_page: 25 });
  const row = result.data?.find((r) => r.id === id);
  if (result.loading || !result.data && !result.error) return <p role="status">Loading stage wages…</p>;
  if (result.error || !row) return <div className="space-y-3"><p role="alert">{result.error || "Garment not found"}</p><Button variant="outline" onClick={onClose}>Back to stage wages</Button></div>;
  return <StageWageForm row={row} onClose={onClose} onDone={onDone} />;
}

function StageWageForm({ row, onClose, onDone }: { row: WageRow; onClose: () => void; onDone: () => void }) {
  const [values, setValues] = useState(() => Object.fromEntries(wageStages.map((stage) => [stage, { rate: row.rates[stage] ? String(row.rates[stage]!.rate_per_pc) : "", active: row.rates[stage]?.active ?? true }])) as Record<WageStage, { rate: string; active: boolean }>);
  return <FormPage title={`Stage wages — ${row.item_name}`} backTo="/production/setup?section=wages" backLabel="Stage wages" code="PR-11" onCancel={onClose} submitLabel="Save stage wages"
    description={row.item_id === null ? "Default wages per piece for garments without their own active stage rate." : "Leave a rate blank, or make it inactive, to use the All garments default for that stage."}
    onSubmit={async ({ idempotencyKey }) => {
      const result = await api.put("/stage-wage-rates", { item_id: row.item_id, rates: wageStages.map((stage) => ({ stage, rate_per_pc: values[stage].rate === "" ? null : values[stage].rate, active: values[stage].active })) }, { idempotencyKey });
      onDone();
      return result;
    }}>
    <FieldGroup title="Rate for each stage" icon={IndianRupee}>{wageStages.map((stage) => <div key={stage} className="space-y-2">
      <Field label={`${STAGE_LABEL[stage]} wage / pc (₹)`}><MoneyInput value={values[stage].rate} min={0} max={99999999.99} onChange={(rate) => setValues({ ...values, [stage]: { ...values[stage], rate } })} /></Field>
      <SwitchRow label={`${STAGE_LABEL[stage]} rate active`} checked={values[stage].active} onChange={(active) => setValues({ ...values, [stage]: { ...values[stage], active } })} />
    </div>)}</FieldGroup>
  </FormPage>;
}
