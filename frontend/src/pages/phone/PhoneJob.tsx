import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { BigButton, Block, BlockFacts, Loading, Pill, TopBar } from "@/components/mobile/Mobile";
import { HeldLines, usedBody, usedOnt, type Used } from "@/components/erp/ItemLines";
import { LocationInput, SegmentedControl } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api/admin";
import { errorMessage, fieldErrorsOf } from "@/lib/api/errors";
import { formatDate } from "@/lib/format";
import { stepWord, type JobDetail } from "@/pages/jobs/jobTypes";
import { PhoneItems, type Extra } from "./PhoneMaterials";
import { ContactButtons } from "./PhoneTicket";
import { usePhoneData, type MyItems } from "./phoneData";

/** A new connection or a shifting: where, what, and the installation record. */
export default function PhoneJob({ onChange }: { onChange: () => Promise<void> }) {
  const id = Number(useParams().id);
  const { data: j, loading, error } = usePhoneData<JobDetail>(`/admin/tech/jobs/${id}`);
  const [record, setRecord] = useState(false);
  return (
    <>
      <TopBar back="/tech" title={j?.job_no ?? "Job"} sub={j ? (j.kind === "new" ? "New connection" : "Shifting") : undefined} />
      {loading ? <Loading /> : !j ? <p className="py-10 text-center text-sm text-destructive">{error}</p> : (
        <div className="space-y-4 pb-4">
          <div><Pill tone="violet">{stepWord(j.kind, j.status)}</Pill><h2 className="mt-2 text-2xl font-bold">{j.customer_name}</h2><p className="text-muted-foreground">{[j.address, j.hub_name].filter(Boolean).join(", ")}</p>{j.note && <p className="mt-1">{j.note}</p>}</div>
          <ContactButtons phone={j.customer_phone} phone2={j.customer_phone2} place={j} />
          <Block title="Job"><BlockFacts items={[["Service", `${j.service} ${j.user_ref ?? ""}`], ["Plan", j.plan_name], ["Offer", j.offer], ["Visit date", formatDate(j.visit_on)], ...(j.kind === "shifting" ? [["Old address", j.old_address], ["Used again", j.reused.join(", ")]] as [string, string | null][] : [])]} /></Block>
          {j.status === "allotted" && <p className="rounded-xl border bg-muted px-3 py-2 text-sm">{j.indents.length ? "Waiting for the store to give the items." : "The office asks the store for the items first."}</p>}
          {j.status === "materials" && (record ? <Record j={j} onChange={onChange} /> : <BigButton onClick={() => setRecord(true)}>{j.kind === "new" ? "Installation record" : "Finish shifting"}</BigButton>)}
          {["installed", "active", "moved"].includes(j.status) && <Block title="Record"><BlockFacts items={[["Power level", j.power_level], ["Make", j.make], ["MAC", j.mac]]} /></Block>}
        </div>
      )}
    </>
  );
}

function Record({ j, onChange }: { j: JobDetail; onChange: () => Promise<void> }) {
  const navigate = useNavigate();
  const items = usePhoneData<MyItems>("/admin/tech/materials").data?.held ?? [];
  const [form, setForm] = useState({ latitude: null as number | null, longitude: null as number | null, power_level: "", make: j.kind === "shifting" ? j.current_make : "", mac: j.kind === "shifting" ? j.current_mac : "", technology: j.technology });
  const [used, setUsed] = useState<Used>({}); const [extra, setExtra] = useState<Extra[]>([]); const [busy, setBusy] = useState(false); const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p })); const ont = usedOnt(items, used);
  useEffect(() => { if (ont) setForm((f) => ({ ...f, make: ont.make, mac: ont.mac })); }, [ont]);
  const missing = form.latitude === null ? "Save the map location" : !form.power_level.trim() ? "Type the power level" : !form.make.trim() || !form.mac.trim() ? "Make and MAC are needed" : "";
  const save = async () => { setBusy(true); setErrors({}); try { const r = await api.post(`/admin/tech/jobs/${j.id}/install`, { ...form, items: [...usedBody(items, used), ...extra.map((x) => ({ product_id: x.id, qty: Number(x.qty) || 0 }))] }); toast.success(j.kind === "new" ? "Installation saved" : r.message); await onChange(); navigate("/tech", { replace: true }); } catch (e) { setErrors(fieldErrorsOf(e)); toast.error(errorMessage(e)); } setBusy(false); };
  return (
    <div className="space-y-4">
      <Block title="Items used"><div className="space-y-3 px-4 pb-4"><HeldLines held={items} used={used} onChange={setUsed} /><PhoneItems counted value={extra} onChange={setExtra} label="Something else" /></div></Block>
      <div className="space-y-4 rounded-2xl border bg-card p-4">
        <Field label="Map location" required error={errors.latitude}><LocationInput value={form} onChange={set} /></Field>
        <Field label="Power level" required error={errors.power_level}><Input className="h-12 max-w-[10rem] text-lg" value={form.power_level} onChange={(e) => set({ power_level: e.target.value })} placeholder="-21" /></Field>
        <Field label="Make" required error={errors.make}><Input className="h-12" value={form.make} disabled={!!ont?.make} onChange={(e) => set({ make: e.target.value })} /></Field>
        <Field label="MAC" required error={errors.mac}><Input className="h-12" value={form.mac} disabled={!!ont} onChange={(e) => set({ mac: e.target.value.toUpperCase() })} placeholder="A0:B1:C2:D3:E4:F5" autoComplete="off" /></Field>
        <Field label="EPON or GPON"><SegmentedControl fullWidth ariaLabel="EPON or GPON" value={form.technology || null} onChange={(technology) => set({ technology })} options={[{ value: "EPON", label: "EPON" }, { value: "GPON", label: "GPON" }]} /></Field>
      </div>
      <BigButton busy={busy} disabled={!!missing} title={missing || undefined} onClick={() => void save()}>Save</BigButton>{missing && <p className="text-center text-sm text-muted-foreground">{missing}</p>}
    </div>
  );
}
