import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordPicker } from "@/components/erp/Pickers";
import { FieldGroup, SegmentedControl } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { SERVICES, useService } from "@/lib/service";
import { Notice } from "@/pages/accounts/shared";
import type { AreaMessage } from "./SentMessages";

interface Count { numbers: number; customers: number; no_mobile: number; first: string[] }
const MAX = 1000;

/** One message to the customers of an area. How many will get it is shown before it is sent. */
export default function SendToArea() {
  const navigate = useNavigate(); const { canEdit } = useAuth(); const chosen = useService();
  const [form, setForm] = useState({ hub_id: "", area: "", service: chosen as string, body: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const { data: setup } = useFetch<{ sender: { name: string; channel: string } | null }>("/admin/messages/setup");
  const { data: count, loading } = useFetch<Count>("/admin/messages/count", { hub_id: form.hub_id, service: form.service });
  const n = loading ? null : count?.numbers ?? 0; const none = !!setup && !setup.sender; const where = form.area || "All areas";
  return (
    <div className="space-y-4">
      {none && <Notice title="No SMS or WhatsApp account is set">Nothing can be sent yet. You can see how many customers would get a message. The account must be registered in the company's name first.</Notice>}
      {setup?.sender?.channel === "test" && <Notice title={setup.sender.name}>Messages are only marked as sent. This is for trying the page.</Notice>}
      <FormPage title="Send to area" code="MS-01" icon={MessageSquare} description="For a cable cut, planned work or a holiday. Every customer with a running connection there gets it once, also with two connections. Customers who are disconnected or inactive do not get it."
        backTo="/sent-messages" backLabel="Sent messages" submitLabel="Send message" dirty={!!form.body} disabled={none || !setup || !n || !form.body.trim() || !canEdit("messages")} onCancel={() => navigate("/sent-messages")} onFieldErrors={setErrors}
        confirmSubmit={() => ({ title: `Send to ${n} customer${n === 1 ? "" : "s"}?`, body: `${where}, ${form.service || "all services"}. A sent message cannot be taken back.`, confirmLabel: "Send now" })}
        onSubmit={async ({ idempotencyKey, confirmed }) => {
          setErrors({});
          let m = (await api.post<AreaMessage>("/admin/messages", { hub_id: form.hub_id, service: form.service, body: form.body, expected: n, confirm: confirmed }, { idempotencyKey })).data;
          // A long list goes in parts; every part answers with how many still wait.
          for (let last = Infinity; m.waiting > 0 && m.waiting < last;) { last = m.waiting; m = (await api.post<AreaMessage>(`/admin/messages/${m.id}/send`)).data; }
          toast[m.failed ? "warning" : "success"](m.failed ? `${m.sent} sent, ${m.failed} failed` : `Sent to ${m.sent}`);
          setTimeout(() => navigate(`/sent-messages/${m.id}`, { replace: true }), 0);
          return null;
        }}
        summary={<FormSummary title="Who gets it" rows={[{ label: "Area", value: where }, { label: "Service", value: form.service || "All" }, { label: "Customers", value: count?.customers ?? "…" }, { label: "No mobile number", value: count?.no_mobile ?? "…" }, { label: "Will get it", value: n ?? "…", strong: true }]}>
          {!!count?.first.length && <p className="pt-2 text-xs text-muted-foreground">{count.first.join(", ")}{count.numbers > count.first.length ? ` and ${count.numbers - count.first.length} more` : ""}</p>}
        </FormSummary>}>
        <FieldGroup title="Area and service">
          <Field label="Area" error={errors.hub_id} className="sm:col-span-2"><RecordPicker kind="area" create={false} value={form.hub_id} clearLabel="All areas" aria-label="Area" onChange={(o) => set({ hub_id: o?.value ?? "", area: o?.label ?? "" })} /></Field>
          <Field label="Service" error={errors.service} className="sm:col-span-2"><SegmentedControl ariaLabel="Service" value={form.service || "all"} onChange={(s) => set({ service: s === "all" ? "" : s })} options={[{ value: "all", label: "All" }, ...SERVICES.map((s) => ({ value: s as string, label: s }))]} /></Field>
        </FieldGroup>
        <FieldGroup title="Message" cols={1}>
          <Field label="Message" required error={errors.body} hint={`${form.body.length} of ${MAX} letters`}><Textarea rows={5} maxLength={MAX} value={form.body} onChange={(e) => set({ body: e.target.value })} placeholder="Cable work in your street today from 2 to 4. Sorry for the trouble. Vimala Vision" /></Field>
        </FieldGroup>
      </FormPage>
    </div>
  );
}
