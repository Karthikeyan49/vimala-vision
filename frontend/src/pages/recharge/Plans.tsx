import { useState } from "react";
import { Plus } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { FieldGroup, MoneyInput, NumberStepper, SegmentedControl, SwitchRow } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { inr } from "@/lib/format";
import { serviceOptions, useService, type ServiceName } from "@/lib/service";
import type { Plan } from "@/types/vv";

const fetchPlans = listFetcher<Plan>("/admin/plans");

export default function Plans() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchPlans, { defaultSort: "service", filterKeys: ["status"], defaultFilters: { status: "active" } });
  const [open, setOpen] = useState<Plan | "new" | null>(null);
  const edit = canEdit("plans");
  return (
    <Screen code="RC-04" title="Plans" description="The plans of each service with their price and length. A new price is used from the next recharge; what customers already owe or paid stays the same."
      actions={<>{edit && <Button onClick={() => setOpen("new")}><Plus className="h-4 w-4" /> Add plan</Button>}<ListExport list={list} spec={{ key: "plans", title: "Plans", columns: [["service", "Service", (p) => p.service], ["name", "Plan", (p) => p.name], ["amount", "Price", (p) => p.amount], ["months", "Months", (p) => p.months], ["customers", "Customers", (p) => p.customers]] }} /></>}>
      <ListShell list={list} searchPlaceholder="Plan name…" itemLabel="plans" empty="No plans yet. Add the plans of each service with their price." onRowClick={edit ? (p) => setOpen(p) : undefined}
        mainFilter={<NativeSelect aria-label="Status" value={list.filters.status} onChange={(v) => list.setFilter("status", v)} options={[{ value: "active", label: "In use" }, { value: "inactive", label: "Not in use" }, { value: "all", label: "All" }]} />}
        columns={[
          { key: "name", label: "Plan", sortKey: "name", render: (p) => <span className="font-medium text-foreground">{p.name}</span> }, { key: "service", label: "Service", sortKey: "service", render: (p) => p.service },
          { key: "amount", label: "Price", sortKey: "amount", align: "right", render: (p) => inr(p.amount) }, { key: "months", label: "Length", sortKey: "months", render: (p) => `${p.months} month${p.months === 1 ? "" : "s"}` },
          { key: "customers", label: "Customers", align: "right", render: (p) => p.customers }, { key: "status", label: "Status", render: (p) => <StatusBadge value={p.is_active ? "active" : "inactive"} label={p.is_active ? "In use" : "Not in use"} /> },
        ]} />
      {open && <PlanDialog plan={open === "new" ? undefined : open} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); list.reload(); }} />}
    </Screen>
  );
}

export function PlanDialog({ plan, name = "", service: given, onClose, onSaved }: { plan?: Plan; name?: string; service?: ServiceName | ""; onClose: () => void; onSaved: (p: Plan) => void }) {
  const chosen = useService();
  const [form, setForm] = useState({ service: (plan?.service ?? given ?? chosen) as ServiceName | "", name: plan?.name ?? name, amount: plan ? String(plan.amount) : "", months: String(plan?.months ?? 1), is_active: plan?.is_active ?? true });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={plan ? "Edit plan" : "New plan"} submitLabel="Save plan" size="md" onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = plan ? await api.put<Plan>(`/admin/plans/${plan.id}`, form, { idempotencyKey }) : await api.post<Plan>("/admin/plans", form, { idempotencyKey }); onSaved(r.data); return r; }}>
      <FieldGroup>
        <Field label="Service" required error={errors.service} className="sm:col-span-2"><SegmentedControl ariaLabel="Service" value={form.service || null} onChange={(service) => set({ service })} options={serviceOptions} /></Field>
        <Field label="Name" required error={errors.name} className="sm:col-span-2"><Input value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Price" required error={errors.amount} hint="What the customer pays"><MoneyInput value={form.amount} onChange={(amount) => set({ amount })} /></Field>
        <Field label="Length" required error={errors.months}><NumberStepper value={form.months} onChange={(months) => set({ months })} uom="months" min={1} max={36} /></Field>
        {plan && <SwitchRow label="In use" checked={form.is_active} onChange={(is_active) => set({ is_active })} />}
      </FieldGroup>
    </FormDialog>
  );
}
