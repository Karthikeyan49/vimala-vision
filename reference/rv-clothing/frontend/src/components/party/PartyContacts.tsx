import { useState } from "react";
import { Mail, Pencil, Phone, Plus, Star, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { PhoneInput, SwitchRow } from "@/components/forms";
import { Field } from "@/components/raymond/Field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { versionOf } from "@/lib/editVersion";

export interface PartyContact { id: number; party_id: number; name: string; designation: string | null; phone: string | null; email: string | null; is_primary: boolean; notes: string | null }

/** The contact people of a party: list, add, edit, delete, one primary. Self-contained (it fetches and saves by itself). */
export function PartyContacts({ partyId, canEdit, onChanged }: { partyId: number; canEdit: boolean; onChanged?: (list: PartyContact[]) => void }) {
  const { data, loading, reload } = useFetch<PartyContact[]>(`/parties/${partyId}/contacts`);
  const [form, setForm] = useState<Partial<PartyContact> | null>(null);
  const list = data ?? [];
  const done = async () => { await reload(); onChanged?.(list); };
  const remove = async (c: PartyContact) => {
    if (!(await confirmAction({ title: `Remove ${c.name}?`, body: "This contact person will be removed from the party.", confirmLabel: "Remove", destructive: true }))) return;
    try { await api.delete(`/party-contacts/${c.id}`); toast.success("Removed"); void done(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const makePrimary = async (c: PartyContact) => {
    try { await api.put(`/party-contacts/${c.id}`, { name: c.name, designation: c.designation, phone: c.phone, email: c.email, notes: c.notes, is_primary: true, version: versionOf(c) }); void done(); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <div className="space-y-3">
      {canEdit && <div className="flex justify-end"><Button size="sm" variant="outline" onClick={() => setForm({ name: "", is_primary: !list.length })}><Plus className="h-4 w-4" /> Add contact person</Button></div>}
      {loading && !data ? <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
        : !list.length ? <p className="rounded border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">No contact people yet.{canEdit ? " Add the people you talk to at this party." : ""}</p>
        : (
          <ul className="divide-y rounded border">
            {list.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">{c.name}{c.is_primary && <Badge variant="outline" className="gap-1 text-[11px]"><Star className="h-3 w-3" /> Primary</Badge>}</p>
                  <p className="text-xs text-muted-foreground">{[c.designation, c.notes].filter(Boolean).join(" · ") || " "}</p>
                </div>
                <div className="flex flex-col text-xs text-muted-foreground">
                  {c.phone && <a className="inline-flex items-center gap-1 hover:text-primary hover:underline" href={`tel:${c.phone}`}><Phone className="h-3 w-3" /> {c.phone}</a>}
                  {c.email && <a className="inline-flex items-center gap-1 hover:text-primary hover:underline" href={`mailto:${c.email}`}><Mail className="h-3 w-3" /> {c.email}</a>}
                </div>
                {canEdit && (
                  <div className="flex gap-1">
                    {!c.is_primary && <Button size="sm" variant="outline" onClick={() => makePrimary(c)}>Make primary</Button>}
                    <Button size="icon" variant="outline" className="h-8 w-8" aria-label={`Edit ${c.name}`} onClick={() => setForm(c)}><Pencil className="h-4 w-4" /></Button>
                    <Button size="icon" variant="outline" className="h-8 w-8" aria-label={`Remove ${c.name}`} onClick={() => remove(c)}><Trash2 className="h-4 w-4" /></Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      {form && <ContactForm partyId={partyId} form={form} onClose={() => setForm(null)} onDone={done} />}
    </div>
  );
}

function ContactForm({ partyId, form, onClose, onDone }: { partyId: number; form: Partial<PartyContact>; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState(form);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={f.id ? `Edit ${form.name}` : "Add contact person"} size="sm" submitLabel="Save" onFieldErrors={setErrors}
      onSubmit={async () => {
        const body = { name: f.name, designation: f.designation || null, phone: f.phone || null, email: f.email || null, notes: f.notes || null, is_primary: !!f.is_primary };
        const r = f.id ? await api.put(`/party-contacts/${f.id}`, { ...body, version: versionOf(form) }) : await api.post(`/parties/${partyId}/contacts`, body);
        onDone();
        return r;
      }}>
      <Field label="Name" required error={errors.name}><Input autoFocus value={f.name ?? ""} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Designation"><Input value={f.designation ?? ""} onChange={(e) => setF({ ...f, designation: e.target.value })} placeholder="Sales manager" /></Field>
        <Field label="Mobile" error={errors.phone}><PhoneInput value={f.phone ?? ""} onChange={(v) => setF({ ...f, phone: v })} /></Field>
      </div>
      <Field label="Email" error={errors.email}><Input type="email" value={f.email ?? ""} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
      <Field label="Note"><Input value={f.notes ?? ""} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Calls after 5 pm" /></Field>
      <SwitchRow label="Primary contact" hint="The person to call or message first" checked={!!f.is_primary} onChange={(v) => setF({ ...f, is_primary: v })} />
    </FormDialog>
  );
}

export default PartyContacts;
