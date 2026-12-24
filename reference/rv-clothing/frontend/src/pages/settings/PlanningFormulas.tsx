import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { BookOpen, Calculator, Pencil, Plus, Sigma } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks } from "@/components/erp/RecordDrawer";
import { Panel } from "@/components/erp/Panel";
import { Field } from "@/components/raymond/Field";
import { FieldGroup, NumberStepper, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { versionOf } from "@/lib/editVersion";

const FORMULAS_ROUTE = "/settings/planning-formulas";

export interface Formula { id: number; name: string; expression: string; notes: string | null; is_default: boolean; is_active: boolean; version: number; plans: number; uses: string[] }
export interface Variable { name: string; help: string; sample: number }
interface TestResult { ok: boolean; error: string | null; result: number | null; pieces: number | null }

/** A blank planning formula as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newFormula = (): Record<string, any> => ({
  name: "",
  expression: "",
  notes: "",
  is_default: false,
  was_default: false,
  is_active: true,
});

/** A planning formula mapped for editing in FormulaForm. */
// eslint-disable-next-line react-refresh/only-export-components
export const formulaToForm = (f: Formula): Record<string, any> => ({
  id: f.id,
  title_name: f.name,
  name: f.name ?? "",
  expression: f.expression ?? "",
  notes: f.notes ?? "",
  is_default: Boolean(f.is_default),
  was_default: Boolean(f.is_default),
  is_active: Boolean(f.is_active),
  version: versionOf(f),
});

/**
 * ST-09 Planning formulas (docs/SCHOOL-PRODUCTION-PLAN.md §4.1): the business's own formulas for a school's quota.
 * They are worked out by a small calculator, never run as code; each is tested with sample figures before it is saved.
 */
export default function PlanningFormulas() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const manage = can(["production.approve", "settings.manage"]);
  const { data } = useFetch<{ formulas: Formula[]; variables: Variable[]; functions: string[] }>("/planning-formulas");
  return (
    <Screen code="ST-09" title="Planning Formulas" subtitle="How many garments to make for a school" description="Works out a school's quantity from its strength and last season's sales. A school job card uses one formula, and an approved one keeps it."
      actions={manage && <Button onClick={() => navigate("/settings/planning-formulas/new")}><Plus className="h-4 w-4" /> New formula</Button>}>
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-3">
        <div className="min-w-0 space-y-5 lg:col-span-2">
          {data && !data.formulas.length && <Panel><p className="text-sm text-muted-foreground">No formulas yet.</p></Panel>}
          {(data?.formulas ?? []).map((f) => (
            <Panel key={f.id} icon={Sigma}
              title={<span className="flex flex-wrap items-center gap-2">{f.name}{f.is_default && <StatusBadge value="active" label="Default" />}{!f.is_active && <StatusBadge value="inactive" />}</span>}
              subtitle={`Used by ${f.plans} school job card${f.plans === 1 ? "" : "s"}`}
              action={manage && <Button size="sm" variant="outline" onClick={() => navigate(`${FORMULAS_ROUTE}/${f.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</Button>}>
              <code className="block whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 font-mono text-xs">{f.expression}</code>
              {f.notes && <p className="text-sm">{f.notes}</p>}
              <p className="text-xs text-muted-foreground">Uses {f.uses.join(", ") || "no figures"}</p>
            </Panel>
          ))}
        </div>
        <div className="min-w-0 space-y-5">
          <Panel title="What a formula can use" icon={BookOpen}>
            <dl className="divide-y">
              {(data?.variables ?? []).map((v) => (
                <div key={v.name} className="py-2 first:pt-0">
                  <dt><code className="font-mono text-xs font-semibold">{v.name}</code></dt>
                  <dd className="text-xs text-muted-foreground">{v.help}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-xs text-muted-foreground">With numbers, + − × ÷ and brackets, and {(data?.functions ?? []).map((f) => `${f}( )`).join(", ")}. The result is rounded up to whole garments.</p>
          </Panel>
          <Checks items={["A formula only does sums. Nothing typed here can run as a program.", "Dividing by zero gives 0.", "Changing a formula does not change an approved school job card. Each revision keeps the formula it used."]} />
        </div>
      </div>
    </Screen>
  );
}

/** Add or edit a planning formula: on its own page from ST-09 (PlanningFormulaFormPage); FormDialog draws it as a page there. */
export function FormulaForm({ form, setForm, variables, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; variables: Variable[]; onDone: (id: number) => void }) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(variables.map((v) => [v.name, String(v.sample)])));
  const [test, setTest] = useState<TestResult | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (variables.length === 0) return;
    setValues((prev) => (Object.keys(prev).length > 0 ? prev : Object.fromEntries(variables.map((v) => [v.name, String(v.sample)]))));
  }, [variables]);

  // Test as the formula or the figures change.
  const expression = String(form.expression ?? "");
  useEffect(() => {
    if (!expression.trim()) { setTest(null); return; }
    const t = setTimeout(() => {
      api.post<TestResult>("/planning-formulas/test", { expression, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Number(v || 0)])) }).then((r) => setTest(r.data)).catch(() => setTest(null));
    }, 300);
    return () => clearTimeout(t);
  }, [expression, values]);

  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? `Edit ${form.title_name || form.name}` : "New planning formula"} size="xl" submitLabel="Save formula" onFieldErrors={setErrors}
      disabled={!String(form.name || "").trim() || !expression.trim() || test?.ok === false}
      onSubmit={async ({ idempotencyKey }) => {
        const body = { name: form.name, expression: form.expression, notes: form.notes || null, is_default: Boolean(form.is_default), is_active: Boolean(form.is_active), version: versionOf(form) };
        const r = form.id ? await api.put<{ id?: number }>(`/planning-formulas/${form.id}`, body) : await api.post<{ id?: number }>("/planning-formulas", body, { idempotencyKey });
        onDone(r.data?.id ?? form.id);
        return r;
      }}>
      <FieldGroup title="Formula" icon={Sigma} cols={1}>
      <Field label="Name" required error={errors.name}><Input autoFocus value={form.name ?? ""} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Strength or last year, plus buffer" /></Field>
      <Field label="Formula" required error={errors.expression} hint="e.g. max(students * sets * share, last_year * (1 + growth_pct / 100)) * (1 + buffer_pct / 100) + extra">
        <Textarea rows={3} className="font-mono text-sm" value={expression} onChange={(e) => set("expression", e.target.value)} />
      </Field>
      <div className="flex flex-wrap gap-1.5">{variables.map((v) => (
        <Button key={v.name} type="button" size="sm" variant="outline" title={v.help} onClick={() => set("expression", `${expression}${expression && !expression.endsWith(" ") ? " " : ""}${v.name}`)} className="h-7 px-2 font-mono text-xs">{v.name}</Button>
      ))}</div>
      </FieldGroup>
      <FieldGroup title="Test with figures" icon={Calculator} cols={1}>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {variables.map((v) => <Field key={v.name} label={v.name}><NumberStepper allowDecimal allowNegative value={values[v.name] ?? ""} onChange={(val) => setValues({ ...values, [v.name]: val })} /></Field>)}
        </div>
        {test && (test.ok
          ? <p className="mt-2 text-sm">Gives <strong className="tabular-nums">{test.result}</strong> → <strong>{test.pieces} pieces</strong></p>
          : <p className="mt-2 text-sm text-destructive">{test.error}</p>)}
      </FieldGroup>
      <FieldGroup title="More details" collapsible cols={1} summary={[form.is_default ? "Default" : null, form.is_active ? "Active" : "Inactive", form.notes ? "With notes" : null].filter(Boolean).join(" · ")} forceOpen={!!errors.notes}>
      <Field label="Notes" error={errors.notes}><Textarea rows={2} value={form.notes ?? ""} onChange={(e) => set("notes", e.target.value)} placeholder="e.g. Standard formula when school strength is confirmed" /></Field>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <SwitchRow label="Default for new school job cards" checked={Boolean(form.is_default)} onChange={(v) => set("is_default", v)} />
        <SwitchRow label="Active" hint="An inactive formula cannot be chosen" checked={Boolean(form.is_active)} onChange={(v) => set("is_active", v)} disabled={Boolean(form.was_default)} />
      </div>
      </FieldGroup>
    </FormDialog>
  );
}
