import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Camera, Check, Loader2, MapPin } from "lucide-react";
import { toast } from "sonner";
import { BigButton, Block, Loading, TopBar } from "@/components/mobile/Mobile";
import { HeldLines, usedBody, usedOnt, type Used } from "@/components/erp/ItemLines";
import { DateInput, FieldGroup, SegmentedControl } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { addDaysIso, todayIso } from "@/lib/format";
import { getPosition } from "@/lib/geo";
import { compressImage } from "@/lib/image";
import { currentUser, outbox } from "@/lib/outbox";
import { cn } from "@/lib/utils";
import { PhoneItems, type Extra } from "./PhoneMaterials";
import { usePhoneData, type MyItems } from "./phoneData";
import type { PhoneTicketData } from "./PhoneTicket";

export default function FinishJob({ onChange }: { onChange: () => Promise<void> }) {
  const id = Number(useParams().id);
  const { data: t, loading, error } = usePhoneData<PhoneTicketData>(`/admin/tech/tickets/${id}`);
  return (
    <>
      <TopBar back={`/tech/tickets/${id}`} title={t?.kind === "recovery" ? "Items to collect" : t?.kind === "office" ? "Work done" : "Finish job"} sub={t?.customer_name ?? t?.ticket_number} />
      {loading ? <Loading /> : !t ? <p className="py-10 text-center text-sm text-destructive">{error}</p> : t.kind === "recovery" ? <Recovery t={t} onChange={onChange} /> : t.kind === "office" ? <OfficeWork t={t} onChange={onChange} /> : <Issue t={t} onChange={onChange} />}
    </>
  );
}
type P = { t: PhoneTicketData; onChange: () => Promise<void> };

/** One of the two required photos: a large button with the camera behind it. */
function PhotoButton({ label, file, already, onPick }: { label: string; file: File | null; already: boolean; onPick: (f: File) => void }) {
  const url = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const [busy, setBusy] = useState(false);
  const done = !!file || already;
  return (
    <label className={cn("relative flex h-40 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-2 overflow-hidden rounded-2xl border-2 border-dashed p-2 text-center font-semibold focus-within:ring-2 focus-within:ring-ring", done ? "border-emerald-400 bg-emerald-50 text-emerald-700" : "border-primary/40 bg-primary/5 text-primary")}>
      {url && <img src={url} alt="" className="absolute inset-0 h-full w-full object-cover" />}
      <span className={cn("relative flex flex-col items-center gap-1.5 rounded-xl px-3 py-2", url && "bg-white/90 text-emerald-700")}>{busy ? <Loader2 className="h-7 w-7 animate-spin" /> : done ? <Check className="h-7 w-7" /> : <Camera className="h-8 w-8" />}{label}{done && <span className="text-xs font-medium">Take again</span>}</span>
      <input type="file" accept="image/*" capture="environment" aria-label={label} className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; setBusy(true); try { onPick(await compressImage(f)); } catch { onPick(f); } setBusy(false); }} />
    </label>
  );
}

/** Issue photo, power photo, power reading, what was wrong, items used, then fixed fully or a temporary fix. */
function Issue({ t, onChange }: P) {
  const navigate = useNavigate();
  const items = usePhoneData<MyItems>("/admin/tech/materials").data?.held ?? [];
  const [photos, setPhotos] = useState<{ issue: File | null; power: File | null }>({ issue: null, power: null });
  const [form, setForm] = useState({ power_reading: "", found: "", result: "" as "" | "full" | "temporary", temp_reason: "", temp_date: addDaysIso(todayIso(), 1) ?? "", items_reason: "replacement" });
  const [used, setUsed] = useState<Used>({}); const [extra, setExtra] = useState<Extra[]>([]);
  const [showItems, setShowItems] = useState(false); const [busy, setBusy] = useState(false); const [problem, setProblem] = useState("");
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  // A photo that already reached the server on this visit counts.
  const has = (k: "issue" | "power") => t.photos.some((p) => p.type === k && p.this_visit && !p.removed);
  const both = (photos.issue || has("issue")) && (photos.power || has("power"));
  const ready = both && form.power_reading.trim() && form.found.trim() && form.result && (form.result === "full" || (form.temp_reason.trim() && form.temp_date));
  const missing = !both ? "Take both photos first" : !form.power_reading.trim() ? "Type the power reading" : !form.found.trim() ? "Say what was wrong" : !form.result ? "Choose fixed fully or temporary fix" : form.result === "temporary" && !form.temp_reason.trim() ? "Give the reason" : "";

  const save = async () => {
    setBusy(true); setProblem("");
    try {
      let at; try { at = await getPosition(); } catch (e) { setProblem(errorMessage(e, "Switch on location, then try again")); setBusy(false); return; }
      const body = { ...form, latitude: at.latitude, longitude: at.longitude, items: [...usedBody(items, used), ...extra.map((x) => ({ product_id: x.id, qty: Number(x.qty) || 0 }))] };
      const list = (["issue", "power"] as const).flatMap((type) => (photos[type] ? [{ type, file: photos[type]! }] : []));
      const parcel = await outbox.add({ who: currentUser(), ticketId: t.id, title: t.customer_name ?? t.ticket_number, photos: list, body });
      const sent = navigator.onLine ? await outbox.send(currentUser()) : [];
      const mine = sent.find((s) => s.id === parcel);
      if (mine) { toast.success(mine.message); await onChange(); navigate("/tech", { replace: true }); return; }
      const left = (await outbox.list(currentUser())).find((p) => p.id === parcel);
      // The server refused it: put it right here, nothing is lost.
      if (left?.problem) { await outbox.drop(parcel); setProblem(left.problem); } else { toast.message("No internet. Kept on this phone and sent when it returns."); navigate("/tech", { replace: true }); }
    } catch (e) { setProblem(errorMessage(e, "This phone could not keep the job. Try again.")); }
    setBusy(false);
  };
  return (
    <div className="space-y-5 pb-4">
      <section aria-label="Photos"><div className="flex gap-3"><PhotoButton label="Issue photo" file={photos.issue} already={has("issue")} onPick={(f) => setPhotos((p) => ({ ...p, issue: f }))} /><PhotoButton label="Power photo" file={photos.power} already={has("power")} onPick={(f) => setPhotos((p) => ({ ...p, power: f }))} /></div><p className="mt-1.5 text-sm text-muted-foreground">Both photos are needed.</p></section>
      <div className="space-y-4 rounded-2xl border bg-card p-4">
        <Field label="Power reading" required><Input value={form.power_reading} onChange={(e) => set({ power_reading: e.target.value })} placeholder="-21" className="h-12 max-w-[10rem] text-lg" /></Field>
        <Field label="What was wrong" required><Textarea rows={2} className="text-base" value={form.found} onChange={(e) => set({ found: e.target.value })} /></Field>
      </div>
      <Block title="Items used" right={!showItems && <button type="button" className="min-h-11 font-semibold text-primary" onClick={() => setShowItems(true)}>Add</button>}>
        <div className="space-y-3 px-4 pb-4">{showItems ? <><HeldLines held={items} used={used} onChange={setUsed} />{usedOnt(items, used) && <SegmentedControl ariaLabel="Why" fullWidth value={form.items_reason} onChange={(items_reason) => set({ items_reason })} options={[{ value: "replacement", label: "Replacement" }, { value: "epon_gpon", label: "EPON to GPON" }]} />}<PhoneItems counted value={extra} onChange={setExtra} label="Something else" /></> : <p className="text-sm text-muted-foreground">None</p>}</div>
      </Block>
      <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="Result">
        {([["full", "Fixed fully"], ["temporary", "Temporary fix"]] as const).map(([v, label]) => (
          <button key={v} type="button" role="radio" aria-checked={form.result === v} onClick={() => set({ result: v })} className={cn("min-h-16 cursor-pointer rounded-2xl border-2 px-2 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", form.result === v ? (v === "full" ? "border-emerald-500 bg-emerald-50 text-emerald-700" : "border-amber-500 bg-amber-50 text-amber-800") : "bg-card")}>{label}</button>))}
      </div>
      {form.result === "temporary" && <div className="space-y-4 rounded-2xl border border-amber-300 bg-amber-50 p-4"><Field label="Why not finished" required><Input className="h-12" value={form.temp_reason} onChange={(e) => set({ temp_reason: e.target.value })} /></Field><Field label="Finish on" required><DateInput value={form.temp_date} min={addDaysIso(todayIso(), 1) ?? undefined} onChange={(temp_date) => set({ temp_date })} presets={["tomorrow"]} /></Field></div>}
      {problem && <p role="alert" className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">{problem}</p>}
      <BigButton busy={busy} disabled={!ready} title={missing || undefined} onClick={() => void save()}>Save</BigButton>
      {missing && <p className="text-center text-sm text-muted-foreground">{missing}</p>}
      <p className="flex items-center justify-center gap-1 text-xs text-muted-foreground"><MapPin className="h-3 w-3" /> The place is saved with the photos</p>
    </div>
  );
}

function OfficeWork({ t, onChange }: P) {
  const navigate = useNavigate(); const [found, setFound] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); try { const r = await api.post(`/admin/tech/tickets/${t.id}/finish`, { found }); toast.success(r.message); await onChange(); navigate("/tech", { replace: true }); } catch (e) { toast.error(errorMessage(e)); } setBusy(false); };
  return <div className="space-y-4"><FieldGroup cols={1}><Field label="What was done" required><Textarea rows={3} className="text-base" value={found} onChange={(e) => setFound(e.target.value)} /></Field></FieldGroup><BigButton busy={busy} disabled={!found.trim()} onClick={() => void save()}>Work done</BigButton></div>;
}

/** Each item is recovered, or has a reason why not. */
function Recovery({ t, onChange }: P) {
  const navigate = useNavigate(); const [busy, setBusy] = useState(false);
  const [say, setSay] = useState<Record<number, { recovered: boolean | null; reason: string; mac: string }>>(() => Object.fromEntries(t.recovery.map((i) => [i.id, { recovered: null, reason: "", mac: i.mac }])));
  const set = (id: number, p: Partial<(typeof say)[number]>) => setSay((s) => ({ ...s, [id]: { ...s[id], ...p } }));
  const ready = t.recovery.every((i) => say[i.id].recovered === true || (say[i.id].recovered === false && say[i.id].reason.trim()));
  const save = async () => { setBusy(true); try { const r = await api.post(`/admin/tech/tickets/${t.id}/finish`, { items: t.recovery.map((i) => ({ id: i.id, ...say[i.id] })) }); toast.success(r.message); await onChange(); navigate("/tech", { replace: true }); } catch (e) { toast.error(errorMessage(e)); } setBusy(false); };
  return (
    <div className="space-y-3 pb-4">
      {t.recovery.map((i) => { const s = say[i.id]; return (
        <section key={i.id} className="space-y-3 rounded-2xl border bg-card p-4" aria-label={i.label}>
          <div><p className="text-base font-semibold">{i.label}</p>{(i.make || i.mac) && <p className="text-sm text-muted-foreground">{[i.make, i.mac].filter(Boolean).join(" ")}</p>}</div>
          <SegmentedControl fullWidth ariaLabel={`${i.label} recovered`} value={s.recovered === null ? null : s.recovered ? "yes" : "no"} onChange={(v) => set(i.id, { recovered: v === "yes" })} options={[{ value: "yes", label: "Recovered" }, { value: "no", label: "Not recovered" }]} />
          {s.recovered === false && <Field label="Reason" required><Input className="h-12" value={s.reason} onChange={(e) => set(i.id, { reason: e.target.value })} /></Field>}
          {s.recovered && !i.mac && /ont|router/i.test(i.label) && <Field label="MAC on it"><Input className="h-12" value={s.mac} onChange={(e) => set(i.id, { mac: e.target.value.toUpperCase() })} placeholder="A0:B1:C2:D3:E4:F5" /></Field>}
        </section>); })}
      <BigButton busy={busy} disabled={!ready} title={ready ? undefined : "Answer every item"} onClick={() => void save()}>Save</BigButton>
      <p className="text-center text-sm text-muted-foreground">Recovered items stay in your name until the store receives them.</p>
    </div>
  );
}
