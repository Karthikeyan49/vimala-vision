import { useState } from "react";
import { CalendarPlus } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { DateInput, FieldGroup, NumberStepper, SegmentedControl } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { BigButton, Block, Pill, Row, type Tone } from "@/components/mobile/Mobile";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { confirmAction } from "@/lib/confirm";
import { days, formatDate, todayIso } from "@/lib/format";
import { usePhoneData } from "./phoneData";

export interface Leave { id: number; employee_id: number; staff: string | null; kind: "full" | "half" | "permission"; from_date: string; to_date: string; days: number | null; hours: number; reason: string; status: "pending" | "approved" | "rejected" | "cancelled"; decider: string | null; decided_note: string; created_at: string; mine?: boolean }
export const LEAVE_KINDS = [{ value: "full", label: "Full day" }, { value: "half", label: "Half day" }, { value: "permission", label: "Few hours" }] as const;
export const leaveWord = (l: Leave) => (l.kind === "full" ? days(l.days ?? 1) : l.kind === "half" ? "Half day" : `${l.hours} hour${l.hours === 1 ? "" : "s"}`);
export const leaveDates = (l: Leave) => (l.from_date === l.to_date ? formatDate(l.from_date) : `${formatDate(l.from_date)} to ${formatDate(l.to_date)}`);
export const LEAVE_STATUS: Record<Leave["status"], { word: string; tone: Tone }> = { pending: { word: "Waiting", tone: "warning" }, approved: { word: "Approved", tone: "success" }, rejected: { word: "Refused", tone: "danger" }, cancelled: { word: "Taken back", tone: "muted" } };

/** The dates, the kind and the reason. The office writes it for somebody with `staff`. */
export function LeaveFields({ form, set, errors }: { form: { kind: string; from_date: string; to_date: string; hours: string; reason: string }; set: (p: Partial<{ kind: string; from_date: string; to_date: string; hours: string; reason: string }>) => void; errors: Record<string, string> }) {
  return (
    <FieldGroup>
      <Field label="Kind" required error={errors.kind} className="sm:col-span-2"><SegmentedControl ariaLabel="Kind" value={form.kind} onChange={(kind) => set({ kind })} options={[...LEAVE_KINDS]} /></Field>
      <Field label={form.kind === "full" ? "First day" : "Day"} required error={errors.from_date}><DateInput value={form.from_date} onChange={(from_date) => set({ from_date })} presets={["today", "tomorrow"]} /></Field>
      {form.kind === "full" && <Field label="Last day" error={errors.to_date} hint="Empty for one day"><DateInput value={form.to_date} min={form.from_date || undefined} onChange={(to_date) => set({ to_date })} /></Field>}
      {form.kind === "permission" && <Field label="Hours" required error={errors.hours}><NumberStepper value={form.hours} onChange={(hours) => set({ hours })} uom="hours" min={0.5} max={4} step={0.5} allowDecimal /></Field>}
      <Field label="Reason" required error={errors.reason} className="sm:col-span-2"><Input value={form.reason} maxLength={255} onChange={(e) => set({ reason: e.target.value })} /></Field>
    </FieldGroup>
  );
}
export const emptyLeave = () => ({ kind: "full", from_date: todayIso(), to_date: "", hours: "1", reason: "" });

/** My own leave, under Attendance: ask, see the answer, take it back while it waits. */
export function PhoneLeave({ base = "/admin/tech/leave" }: { base?: string }) {
  const { data, reload } = usePhoneData<Leave[]>(base); const [open, setOpen] = useState(false); const [form, setForm] = useState(emptyLeave); const [errors, setErrors] = useState<Record<string, string>>({});
  const back = async (l: Leave) => { if (!(await confirmAction({ title: "Take this back?", body: `Leave on ${leaveDates(l)}`, confirmLabel: "Take back" }))) return; try { const r = await api.post(`${base}/${l.id}/withdraw`); toast.success(r.message); void reload(); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <Block title="Leave" right={<button type="button" onClick={() => { setForm(emptyLeave()); setErrors({}); setOpen(true); }} className="min-h-11 px-2 text-sm font-medium text-primary">Ask for leave</button>}>
      {data?.length ? <div className="divide-y">{data.slice(0, 5).map((l) => <Row key={l.id} title={leaveDates(l)} meta={leaveWord(l)} sub={[l.reason, l.decided_note].filter(Boolean).join(" · ")} onClick={l.status === "pending" ? () => void back(l) : undefined} end={<Pill tone={LEAVE_STATUS[l.status].tone}>{LEAVE_STATUS[l.status].word}</Pill>} />)}</div>
        : <div className="px-4 pb-4"><BigButton variant="outline" onClick={() => setOpen(true)}><CalendarPlus className="h-5 w-5" /> Ask for leave</BigButton></div>}
      {open && <FormDialog open onOpenChange={(o) => !o && setOpen(false)} title="Ask for leave" submitLabel="Ask" size="md" onFieldErrors={setErrors} onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post(base, form, { idempotencyKey }); setOpen(false); void reload(); return r; }}><LeaveFields form={form} set={(p) => setForm((f) => ({ ...f, ...p }))} errors={errors} /></FormDialog>}
    </Block>
  );
}
