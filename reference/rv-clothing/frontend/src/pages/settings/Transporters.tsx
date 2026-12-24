import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Trash2, Truck } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { MiniTable } from "@/components/erp/RecordDrawer";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field } from "@/components/raymond/Field";
import { CodeInput, FieldGroup, PhoneInput, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { confirmAction } from "@/lib/confirm";
import { versionOf } from "@/lib/editVersion";

export interface Transporter {
  id: number;
  name: string;
  gstin_or_transin: string | null;
  phone: string | null;
  default_vehicle: string | null;
  is_active: boolean;
  used: number;
  version?: number;
}

interface TransporterForm {
  id?: number;
  version?: number;
  name: string;
  gstin_or_transin: string;
  phone: string;
  default_vehicle: string;
  is_active: boolean;
}

const blankForm = (): TransporterForm => ({
  name: "",
  gstin_or_transin: "",
  phone: "",
  default_vehicle: "",
  is_active: true,
});

const toForm = (t: Transporter): TransporterForm => ({
  id: t.id,
  version: versionOf(t),
  name: t.name,
  gstin_or_transin: t.gstin_or_transin ?? "",
  phone: t.phone ?? "",
  default_vehicle: t.default_vehicle ?? "",
  is_active: Boolean(t.is_active),
});

async function removeTransporter(t: Transporter, onDone: () => void) {
  if (
    !(await confirmAction({
      title: `Delete ${t.name}?`,
      body: "This transporter will be deleted from the transporters list.",
      confirmLabel: "Delete",
      destructive: true,
    }))
  ) {
    return;
  }
  try {
    await api.delete(`/transporters/${t.id}`);
    toast.success("Deleted");
    onDone();
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

function TransporterFormDialog({
  form,
  setForm,
  onSaved,
}: {
  form: TransporterForm;
  setForm: (f: TransporterForm | null) => void;
  onSaved: () => void;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title={form.id ? `Edit ${form.name}` : "Add transporter"}
      size="sm"
      onFieldErrors={setErrors}
      onSubmit={async () => {
        const body = {
          name: form.name,
          gstin_or_transin: form.gstin_or_transin || null,
          phone: form.phone || null,
          default_vehicle: form.default_vehicle || null,
          is_active: !!form.is_active,
        };
        const r = form.id
          ? await api.put(`/transporters/${form.id}`, { ...body, version: versionOf(form) })
          : await api.post("/transporters", body);
        setForm(null);
        onSaved();
        return r;
      }}
    >
      <FieldGroup title="Transporter" icon={Truck}>
        <Field label="Name" required error={errors.name}>
          <Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <Field label="Phone" error={errors.phone}>
          <PhoneInput value={form.phone} onChange={(v) => setForm({ ...form, phone: v })} />
        </Field>
        <Field label="GSTIN or transporter ID" error={errors.gstin_or_transin} hint="15 characters">
          <CodeInput length={15} value={form.gstin_or_transin} onChange={(v) => setForm({ ...form, gstin_or_transin: v })} />
        </Field>
        <Field label="Usual vehicle" error={errors.default_vehicle}>
          <CodeInput
            length={15}
            extra="-"
            value={form.default_vehicle}
            onChange={(v) => setForm({ ...form, default_vehicle: v })}
            placeholder="TN47AB1234"
          />
        </Field>
        {form.id && <SwitchRow label="Active" checked={!!form.is_active} onChange={(v) => setForm({ ...form, is_active: v })} />}
      </FieldGroup>
    </FormDialog>
  );
}

/** ST-11 Transporters master — carriers and GSTIN / TRANSIN numbers used on dispatches and e-way bills. */
export default function Transporters() {
  const { can } = useAuth();
  const manage = can(["sales.dispatch", "sales.manage"]);
  const list = useServerList<Transporter>(listFetcher("/transporters"), {
    defaultSort: "name",
    filterKeys: ["active"],
    tabKeys: ["active"],
  });
  const [form, setForm] = useState<TransporterForm | null>(null);

  const columns: Column<Transporter>[] = [
    { key: "name", label: "Transporter", sortKey: "name", render: (t) => <span className="font-medium">{t.name}</span> },
    { key: "gstin_or_transin", label: "GSTIN or ID", render: (t) => t.gstin_or_transin ?? "—" },
    { key: "phone", label: "Phone", sortKey: "phone", render: (t) => t.phone ?? "—" },
    { key: "default_vehicle", label: "Usual vehicle", render: (t) => t.default_vehicle ?? "—" },
    { key: "used", label: "Dispatches", sortKey: "used", align: "right", render: (t) => t.used },
    { key: "is_active", label: "Status", render: (t) => <StatusBadge value={t.is_active ? "active" : "inactive"} /> },
  ];

  return (
    <Screen
      code="ST-11"
      title="Transporters"
      subtitle="Who carries your goods"
      description="Their names and GSTIN or transporter ID go on dispatches and e-way bills."
      actions={manage ? <Button onClick={() => setForm(blankForm())}><Plus className="h-4 w-4" /> Add transporter</Button> : undefined}
    >
      <div>
        <ListTabs
          ariaLabel="Transporter status"
          value={list.filters.active ?? ""}
          onValueChange={(v) => list.setFilter("active", v)}
          tabs={[{ value: "", label: "All" }, { value: "1", label: "Active" }, { value: "0", label: "Inactive" }]}
        />
        <ListShell
          list={list}
          columns={columns}
          searchPlaceholder="Name, GSTIN, phone or vehicle…"
          itemLabel="transporters"
          empty="No transporters here"
          rowLabel={(t) => t.name}
          onRowClick={manage ? (t) => setForm(toForm(t)) : undefined}
          rowActions={
            manage
              ? (t) => (
                  <>
                    <DropdownMenuItem onSelect={() => setForm(toForm(t))}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>
                    {!t.used && <DropdownMenuItem className="text-destructive" onSelect={() => void removeTransporter(t, list.reload)}><Trash2 className="h-4 w-4" /> Delete</DropdownMenuItem>}
                  </>
                )
              : undefined
          }
        />
      </div>
      {form && <TransporterFormDialog form={form} setForm={setForm} onSaved={list.reload} />}
    </Screen>
  );
}

/** Quick carrier master pop-up opened from Dispatch's ⋯ menu. */
export function TransportersDialog({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<Transporter[]>([]);
  const [form, setForm] = useState<TransporterForm | null>(null);
  const load = useCallback(() => {
    void api
      .get<Transporter[]>("/transporters", { per_page: 200 })
      .then((r) => setRows(r.data ?? []))
      .catch((e) => toast.error(errorMessage(e)));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  if (form) {
    return <TransporterFormDialog form={form} setForm={setForm} onSaved={load} />;
  }

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Transporters" size="lg" submitLabel="Close" successMessage="" onSubmit={async () => null}>
      <div className="flex justify-end">
        <Button data-form-edit="" type="button" size="sm" variant="outline" onClick={() => setForm(blankForm())}>
          <Plus className="h-4 w-4" /> Add transporter
        </Button>
      </div>
      <MiniTable
        rows={rows}
        empty="No transporters yet."
        columns={[
          { label: "Transporter", render: (t) => <span className="font-medium">{t.name}</span> },
          { label: "GSTIN or ID", render: (t) => t.gstin_or_transin ?? "—" },
          { label: "Phone", render: (t) => t.phone ?? "—" },
          { label: "Usual vehicle", render: (t) => t.default_vehicle ?? "—" },
          { label: "Dispatches", align: "right", render: (t) => t.used },
          { label: "Status", render: (t) => <StatusBadge value={t.is_active ? "active" : "inactive"} /> },
          {
            label: "",
            align: "right",
            render: (t) => (
              <span className="flex justify-end gap-1">
                <Button data-form-edit="" type="button" size="sm" variant="outline" onClick={() => setForm(toForm(t))}>Edit</Button>
                {!t.used && <Button type="button" size="sm" variant="destructiveOutline" onClick={() => void removeTransporter(t, load)}>Delete</Button>}
              </span>
            ),
          },
        ]}
      />
    </FormDialog>
  );
}
