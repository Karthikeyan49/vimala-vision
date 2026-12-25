import { useState } from "react";
import { Download, HardDrive, Image, Loader2, Ticket, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { MiniTable } from "@/components/erp/MiniTable";
import { Panel } from "@/components/erp/Panel";
import { Screen } from "@/components/erp/Screen";
import { NumberStepper, SegmentedControl } from "@/components/forms";
import { monthLabel } from "@/components/forms/inputs";
import { StatCard } from "@/components/StatCard";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { BASE_URL, getAuthToken } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { formatBytes, formatDate, formatDateTime } from "@/lib/format";

interface Data { months: number; before: string; photos: number; bytes: number; tickets: number; by_month: { month: string; photos: number; bytes: number }[]; all_photos: number; all_bytes: number; history: { id: number; before: string; photos: number; bytes: number; by: string | null; at: string }[] }
const CHOICES = [["3", "3 months"], ["6", "6 months"], ["12", "12 months"], ["other", "Other"]].map(([value, label]) => ({ value, label }));

/** Settings, Photo clean-up. Only the owner. First the numbers, then a download, then the question. */
export default function PhotoCleanup() {
  const [choice, setChoice] = useState("6"); const [other, setOther] = useState("9");
  const months = choice === "other" ? Math.min(60, Math.max(1, Number(other) || 1)) : Number(choice);
  const { data: d, error, loading, reload } = useFetch<Data>("/admin/photo-cleanup", { months });
  const [busy, setBusy] = useState(""); const [ask, setAsk] = useState(false); const [sure, setSure] = useState(false); const [saved, setSaved] = useState<string[]>([]);
  const ready = d && !loading && d.months === months;
  // The browser cannot send the login with a plain link, so the file is fetched and then saved.
  const download = async (month: string) => {
    setBusy(month);
    try {
      const r = await fetch(`${BASE_URL}/admin/photo-cleanup/download?months=${months}&month=${month}`, { headers: { Authorization: `Bearer ${getAuthToken() ?? ""}` } });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.message ?? "The download did not work");
      const url = URL.createObjectURL(await r.blob()); const a = document.createElement("a"); a.href = url; a.download = `job-photos-${month}.zip`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setSaved((s) => [...s, month]);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(""); }
  };
  return (
    <Screen code="ST-04" title="Photo clean-up" description="Old job photos can be removed to make room. The ticket, its history and the date of each photo stay. Bill photos and staff documents are never touched.">
      {error && <p className="text-sm text-destructive">{error}</p>}
      <section className="flex flex-wrap items-end gap-x-6 gap-y-3 rounded-xl border bg-card p-4 shadow-sm">
        <div className="space-y-1.5"><p className="text-sm text-muted-foreground">Job photos older than</p>
          <div className="flex flex-wrap items-center gap-2"><SegmentedControl ariaLabel="Job photos older than" value={choice} onChange={setChoice} options={CHOICES} />{choice === "other" && <NumberStepper aria-label="Months" value={other} onChange={setOther} uom="months" min={1} max={60} className="w-36" />}</div></div>
        {ready && <p className="pb-1.5 text-sm">Taken before <span className="font-semibold">{formatDate(d.before)}</span></p>}
      </section>
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard title="Photos to remove" value={ready ? d.photos.toLocaleString("en-IN") : "…"} icon={Image} accent="brand" subtitle={ready ? `Of ${d.all_photos.toLocaleString("en-IN")} job photos` : ""} />
        <StatCard title="Space it frees" value={ready ? formatBytes(d.bytes) : "…"} icon={HardDrive} accent="violet" subtitle={ready ? `Of ${formatBytes(d.all_bytes)} used by job photos` : ""} />
        <StatCard title="Tickets" value={ready ? d.tickets.toLocaleString("en-IN") : "…"} icon={Ticket} accent="emerald" subtitle="They stay, with their history" />
      </div>
      {ready && <Panel title="Photos by month" subtitle="Save what you want to keep first. Each month is one .zip file.">
        <MiniTable rows={d.by_month} empty={`No job photo is older than ${months} month${months === 1 ? "" : "s"}. Nothing to remove.`} columns={[
          { label: "Month", render: (m) => <span className="font-medium text-foreground">{monthLabel(m.month)}</span> }, { label: "Photos", align: "right", render: (m) => m.photos.toLocaleString("en-IN") }, { label: "Space", align: "right", render: (m) => formatBytes(m.bytes) },
          { label: "", align: "right", render: (m) => <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void download(m.month)}>{busy === m.month ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} {saved.includes(m.month) ? "Download again" : "Download"}</Button> },
        ]} />
        {d.photos > 0 && <div className="flex justify-end pt-1"><Button variant="destructive" onClick={() => { setSure(false); setAsk(true); }}><Trash2 className="h-4 w-4" /> Remove {d.photos.toLocaleString("en-IN")} photo{d.photos === 1 ? "" : "s"}</Button></div>}
      </Panel>}
      {!!d?.history.length && <Panel title="Earlier clean-ups"><MiniTable rows={d.history} columns={[{ label: "Done on", render: (h) => formatDateTime(h.at) }, { label: "By", render: (h) => h.by ?? "—" }, { label: "Photos before", render: (h) => formatDate(h.before) }, { label: "Photos", align: "right", render: (h) => h.photos.toLocaleString("en-IN") }, { label: "Space", align: "right", render: (h) => formatBytes(h.bytes) }]} /></Panel>}
      {ask && d && <FormDialog open onOpenChange={(o) => !o && setAsk(false)} title={`Remove ${d.photos.toLocaleString("en-IN")} photo${d.photos === 1 ? "" : "s"}?`} submitLabel="Remove photos" destructive disabled={!sure} size="md"
        onSubmit={async ({ idempotencyKey }) => { const r = await api.post<{ photos: number; left: number }>("/admin/photo-cleanup", { months, before: d.before, photos: d.photos, sure }, { idempotencyKey }); void reload(); return r; }}>
        <p className="text-sm">Job photos taken before {formatDate(d.before)}, {formatBytes(d.bytes)}. They cannot be brought back. The {d.tickets.toLocaleString("en-IN")} ticket{d.tickets === 1 ? "" : "s"} and their history stay.</p>
        {d.by_month.some((m) => !saved.includes(m.month)) && <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm">Not downloaded: {d.by_month.filter((m) => !saved.includes(m.month)).map((m) => monthLabel(m.month)).join(", ")}.</p>}
        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium"><Checkbox checked={sure} onCheckedChange={(v) => setSure(v === true)} /> Remove these photos for good</label>
      </FormDialog>}
    </Screen>
  );
}
