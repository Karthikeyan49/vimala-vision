import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AlertCircle, CheckCircle2, Loader2, RotateCcw, Save } from "lucide-react";
import { toast } from "sonner";
import { CardTable } from "@/components/erp/CardTable";
import { SchoolSelect } from "@/components/erp/Pickers";
import { DateInput, SwitchRow } from "@/components/forms";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";

type Fit = "standard" | "alteration" | "custom";

interface MeasureField { code: string; label: string }
interface GarmentOpt { item_id: number; name: string; sku: string; category: string; wearer: string | null }
interface GarmentDetail {
  item_id: number;
  name: string;
  sku: string;
  sizes: { id: number; size: string }[];
  patterns: { id: number; name: string; code: string }[];
  fields: MeasureField[];
}
interface LastRec {
  id: number;
  record_no: string;
  status: string;
  season: string | null;
  pattern_id: number | null;
  trial_variant_id: number | null;
  final_variant_id: number | null;
  trial_size: string | null;
  final_size: string | null;
  fit_type: Fit;
  qty: number;
  measurements: Record<string, number>;
  instructions: string | null;
  measured_on: string;
}
interface ClassStudent {
  id: number;
  student_code: string;
  name: string;
  class_name: string | null;
  class_label: string;
  section: string;
  gender: string | null;
  phone: string | null;
  pattern_id: number | null;
  last: LastRec | null;
}
interface ClassSheetData {
  school: { id: number; name: string; season: string | null } | null;
  season: string;
  classes: string[];
  sections: string[];
  garments: GarmentOpt[];
  garment: GarmentDetail | null;
  students: ClassStudent[];
}
interface RowState {
  pattern_id: number | null;
  trial_variant_id: number | null;
  final_variant_id: number | null;
  fit_type: Fit;
  values: Record<string, string>;
  instructions: string;
  dirty: boolean;
  saved: boolean;
  error: string | null;
}
interface BulkSaveResult {
  saved: { row_index: number; customer_id: number; name: string; id: number; record_no: string; status: string }[];
  failed: { row_index: number; customer_id: number; name: string; message: string }[];
  saved_count: number;
  failed_count: number;
}

const FIT_OPTIONS: { value: Fit; label: string }[] = [
  { value: "standard", label: "Standard" },
  { value: "alteration", label: "Alteration" },
  { value: "custom", label: "Custom" },
];

const GENDER_OPTIONS = [
  { value: "", label: "All students" },
  { value: "boys", label: "Boys" },
  { value: "girls", label: "Girls" },
];

/** Measure a whole class for one garment in a fast keyboard grid (Enter moves to the next box). */
export function ClassMeasurements({ initialSchoolId, initialSeason }: { initialSchoolId?: number | null; initialSeason?: string }) {
  const { can } = useAuth();
  const [schoolId, setSchoolId] = useState<number | null>(initialSchoolId ?? null);
  const [cls, setCls] = useState("");
  const [section, setSection] = useState("");
  const [gender, setGender] = useState("");
  const [itemId, setItemId] = useState<number | null>(null);
  const [season, setSeason] = useState(initialSeason ?? "");
  const [measuredBy, setMeasuredBy] = useState("");
  const [measuredOn, setMeasuredOn] = useState(todayIso());
  const [approve, setApprove] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rows, setRows] = useState<Record<number, RowState>>({});
  const [summaryMsg, setSummaryMsg] = useState<string | null>(null);
  const tableRef = useRef<HTMLDivElement | null>(null);
  /** One key per exact save, so pressing Save again after a lost answer cannot save the class twice. */
  const pendingSave = useRef<{ body: string; key: string } | null>(null);

  const sheet = useFetch<ClassSheetData>(schoolId ? "/measurements/class" : null, {
    school_id: schoolId ?? undefined,
    class: cls || undefined,
    section: section || undefined,
    gender: gender || undefined,
    item_id: itemId ?? undefined,
    season: season || undefined,
  });

  const data = sheet.data;
  const garment = data?.garment ?? null;
  const students = data?.students ?? [];

  const resetRows = () => {
    if (!itemId || !students.length) { setRows({}); return; }
    const next: Record<number, RowState> = {};
    for (const s of students) {
      const last = s.last;
      next[s.id] = {
        pattern_id: last?.pattern_id ?? s.pattern_id ?? null,
        trial_variant_id: last?.trial_variant_id ?? null,
        final_variant_id: last?.final_variant_id ?? null,
        fit_type: last?.fit_type ?? "standard",
        values: Object.fromEntries(Object.entries(last?.measurements ?? {}).map(([k, v]) => [k, String(v)])),
        instructions: last?.instructions ?? "",
        dirty: false,
        saved: false,
        error: null,
      };
    }
    setRows(next);
    setSummaryMsg(null);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(resetRows, [schoolId, cls, section, gender, itemId, data?.students]);

  /** Back to what the server holds, including rows saved a moment ago. */
  const undoEdits = () => { resetRows(); void sheet.reload(); };

  const setSchool = (nextId: number | null) => {
    setSchoolId(nextId);
    setCls("");
    setSection("");
    setItemId(null);
    setRows({});
    setSummaryMsg(null);
  };

  const updateRow = (studentId: number, patch: Partial<RowState>) => {
    setRows((cur) => {
      const existing = cur[studentId];
      if (!existing) return cur;
      return { ...cur, [studentId]: { ...existing, ...patch, dirty: true, saved: false, error: null } };
    });
  };

  const onCellKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const cells = tableRef.current?.querySelectorAll<HTMLInputElement>("input[data-class-cell]");
    if (!cells || !cells.length) return;
    const list = Array.from(cells);
    const idx = list.indexOf(e.currentTarget);
    if (idx >= 0 && idx + 1 < list.length) {
      list[idx + 1].focus();
      list[idx + 1].select();
    }
  };

  const dirtyStudents = students.filter((s) => rows[s.id]?.dirty);
  // Another class, garment or season loads other rows, so the choices wait until the edits are saved or undone.
  const editing = dirtyStudents.length > 0;
  useUnsavedChanges(editing, "class-measurements");

  const saveAll = async () => {
    if (!schoolId || !itemId || !dirtyStudents.length || saving) return;
    setSaving(true);
    setSummaryMsg(null);
    const payload = {
      school_id: schoolId,
      item_id: itemId,
      season: season.trim() || data?.season || null,
      measured_on: measuredOn || todayIso(),
      measured_by: measuredBy.trim() || null,
      approve,
      rows: dirtyStudents.map((s) => {
        const r = rows[s.id];
        const measurements = Object.fromEntries(
          Object.entries(r.values)
            .filter(([, v]) => v.trim() !== "")
            .map(([k, v]) => [k, Number(v)]),
        );
        return {
          customer_id: s.id,
          pattern_id: r.pattern_id,
          trial_variant_id: r.trial_variant_id,
          final_variant_id: r.final_variant_id,
          fit_type: r.fit_type,
          instructions: r.instructions.trim() || null,
          measurements,
        };
      }),
    };
    const body = JSON.stringify(payload);
    if (pendingSave.current?.body !== body) pendingSave.current = { body, key: newIdempotencyKey() };
    try {
      const res = await api.post<BulkSaveResult>("/measurements/class", payload, { idempotencyKey: pendingSave.current.key });
      const out = res.data;
      pendingSave.current = null;
      const savedSet = new Set(out.saved.map((x) => x.customer_id));
      const failMap = new Map(out.failed.map((x) => [x.customer_id, x.message]));
      setRows((cur) => {
        const next = { ...cur };
        for (const s of dirtyStudents) {
          if (!next[s.id]) continue;
          if (savedSet.has(s.id)) next[s.id] = { ...next[s.id], dirty: false, saved: true, error: null };
          else if (failMap.has(s.id)) next[s.id] = { ...next[s.id], dirty: true, saved: false, error: failMap.get(s.id) ?? "Check this row" };
        }
        return next;
      });
      setSummaryMsg(res.message ?? `Saved ${out.saved_count} of ${out.saved_count + out.failed_count}.`);
      if (out.failed_count > 0) toast.error(res.message ?? "Some rows need fixing");
      else toast.success(res.message ?? "All measurements saved");
    } catch (e) {
      const msg = errorMessage(e);
      setSummaryMsg(msg);
      toast.error(msg);
      const errObj = (e as { errors?: Record<string, string | string[]> } | null)?.errors;
      if (errObj) {
        setRows((cur) => {
          const next = { ...cur };
          dirtyStudents.forEach((s, idx) => {
            const raw = errObj[`rows.${idx}`];
            const rowMsg = Array.isArray(raw) ? raw[0] : raw;
            if (rowMsg && next[s.id]) {
              next[s.id] = { ...next[s.id], error: String(rowMsg) };
            }
          });
          return next;
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const fields = garment?.fields ?? [];
  const colCount = 5 + fields.length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Field label="School" required>
          <SchoolSelect value={schoolId} onChange={setSchool} disabled={editing} placeholder="Choose school" create={false} />
        </Field>
        <Field label="Class">
          <NativeSelect
            aria-label="Class"
            disabled={!schoolId || editing}
            value={cls}
            onChange={(v) => { setCls(v); setSection(""); }}
            placeholder={schoolId ? "All classes" : "Choose a school first"}
            options={(data?.classes ?? []).map((c) => ({ value: c, label: c }))}
          />
        </Field>
        <Field label="Section">
          <NativeSelect
            aria-label="Section"
            disabled={!schoolId || editing}
            value={section}
            onChange={setSection}
            placeholder={schoolId ? "All sections" : "Choose a school first"}
            options={(data?.sections ?? []).map((sec) => ({ value: sec, label: sec }))}
          />
        </Field>
        <Field label="Gender">
          <NativeSelect
            aria-label="Gender"
            disabled={!schoolId || editing}
            value={gender}
            onChange={setGender}
            placeholder="All students"
            options={GENDER_OPTIONS}
          />
        </Field>
        <Field label="Garment" required>
          <NativeSelect
            aria-label="Garment"
            disabled={!schoolId || editing}
            value={itemId ?? ""}
            onChange={(v) => setItemId(v ? Number(v) : null)}
            placeholder={schoolId ? "Choose garment" : "Choose a school first"}
            options={(data?.garments ?? []).map((g) => ({ value: g.item_id, label: g.name }))}
          />
        </Field>
      </div>

      {!schoolId && (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          Choose a school and a garment to enter measurements for a whole class.
        </p>
      )}
      {schoolId && !itemId && (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          {data?.garments.length === 0 ? "No garments are set up for this school yet." : "Choose a garment to load the class measuring table."}
        </p>
      )}
      {schoolId && itemId && sheet.loading && !data && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading students…</p>
      )}
      {sheet.error && <p className="text-sm text-destructive">{sheet.error}</p>}

      {schoolId && itemId && garment && (
        <>
          <div className="grid grid-cols-1 gap-3 rounded-lg border bg-card p-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Season"><Input value={season} disabled={editing} onChange={(e) => setSeason(e.target.value)} placeholder={data?.season || "Current"} /></Field>
            <Field label="Measured on"><DateInput value={measuredOn} onChange={setMeasuredOn} presets={["today", "yesterday"]} /></Field>
            <Field label="Measured by"><Input value={measuredBy} onChange={(e) => setMeasuredBy(e.target.value)} placeholder="Who took the measurements" /></Field>
            <div className="flex items-end">
              <SwitchRow label="Approve now" hint="Else saved as drafts" checked={approve} onChange={setApprove} />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {students.length} student{students.length === 1 ? "" : "s"} · Press Enter to move to the next box.
              {dirtyStudents.length > 0 && <> · <strong className="text-foreground">{dirtyStudents.length} edited</strong>. Save or undo them to change the class, garment or season.</>}
            </p>
            {can("measurements.manage") && (<div className="flex flex-wrap items-center gap-2">
              {editing && <Button variant="outline" onClick={undoEdits} disabled={saving}><RotateCcw className="h-4 w-4" /> Undo edits</Button>}
              <Button onClick={saveAll} disabled={!dirtyStudents.length || saving}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Save all ({dirtyStudents.length})
              </Button>
            </div>)}
          </div>

          {summaryMsg && (
            <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-foreground">{summaryMsg}</p>
          )}

          <div ref={tableRef}>
            <CardTable columns={colCount}>
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-2 py-2 text-left">Student</th>
                    <th className="px-2 py-2 text-left">Trial size</th>
                    <th className="px-2 py-2 text-left">Final size</th>
                    <th className="px-2 py-2 text-left">Fit</th>
                    {fields.map((f) => (
                      <th key={f.code} className="px-2 py-2 text-left">{f.label}</th>
                    ))}
                    <th className="px-2 py-2 text-left">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {students.map((s) => {
                    const r = rows[s.id];
                    if (!r) return null;
                    const sizeOptions = garment.sizes.map((z) => ({ value: z.id, label: z.size }));
                    return (
                      <tr key={s.id} className={cn("border-t align-top", r.error && "bg-destructive/5", r.saved && "bg-success/5")}>
                        <td className="min-w-[11rem] px-2 py-2">
                          <div className="font-medium text-foreground">{s.name}</div>
                          <div className="text-xs text-muted-foreground">
                            {[s.class_label ? `Class ${s.class_label}${s.section ? ` ${s.section}` : ""}` : null, s.gender === "male" ? "Boy" : s.gender === "female" ? "Girl" : null].filter(Boolean).join(" · ")}
                          </div>
                          {s.last && (
                            <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                              <StatusBadge value={s.last.status} />
                              <span>{formatDate(s.last.measured_on)}</span>
                            </div>
                          )}
                          {r.saved && (
                            <p className="mt-1 flex items-center gap-1 text-xs text-success">
                              <CheckCircle2 className="h-3.5 w-3.5" /> Saved
                            </p>
                          )}
                          {r.error && (
                            <p className="mt-1 flex items-start gap-1 text-xs text-destructive">
                              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {r.error}
                            </p>
                          )}
                        </td>
                        <td className="min-w-[6.5rem] px-1.5 py-2">
                          <NativeSelect
                            aria-label={`Trial size for ${s.name}`}
                            value={r.trial_variant_id ?? ""}
                            onChange={(v) => {
                              const id = v ? Number(v) : null;
                              updateRow(s.id, { trial_variant_id: id, final_variant_id: r.final_variant_id ?? id });
                            }}
                            placeholder="Size"
                            options={sizeOptions}
                          />
                        </td>
                        <td className="min-w-[6.5rem] px-1.5 py-2">
                          <NativeSelect
                            aria-label={`Final size for ${s.name}`}
                            value={r.final_variant_id ?? ""}
                            onChange={(v) => updateRow(s.id, { final_variant_id: v ? Number(v) : null })}
                            placeholder="Size"
                            options={sizeOptions}
                          />
                        </td>
                        <td className="min-w-[7.5rem] px-1.5 py-2">
                          <NativeSelect
                            aria-label={`Fit for ${s.name}`}
                            value={r.fit_type}
                            onChange={(v) => updateRow(s.id, { fit_type: v as Fit })}
                            options={FIT_OPTIONS}
                          />
                        </td>
                        {fields.map((f) => (
                          <td key={f.code} className="min-w-[4.75rem] px-1.5 py-2">
                            <Input
                              data-class-cell=""
                              inputMode="decimal"
                              className="h-9 w-[4.5rem] tabular-nums"
                              aria-label={`${f.label} for ${s.name}`}
                              value={r.values[f.code] ?? ""}
                              onKeyDown={onCellKeyDown}
                              onChange={(e) => {
                                const cleaned = e.target.value.replace(/[^\d.]/g, "");
                                updateRow(s.id, {
                                  values: { ...r.values, [f.code]: cleaned },
                                  fit_type: cleaned !== "" && r.fit_type === "standard" ? "custom" : r.fit_type,
                                });
                              }}
                            />
                          </td>
                        ))}
                        <td className="min-w-[9rem] px-1.5 py-2">
                          <Input
                            data-class-cell=""
                            className="h-9"
                            aria-label={`Notes for ${s.name}`}
                            placeholder="Alter / note"
                            value={r.instructions}
                            onKeyDown={onCellKeyDown}
                            onChange={(e) => updateRow(s.id, { instructions: e.target.value })}
                          />
                        </td>
                      </tr>
                    );
                  })}
                  {!students.length && (
                    <tr>
                      <td colSpan={colCount} className="px-3 py-6 text-center text-muted-foreground">
                        No students match these filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </CardTable>
          </div>
        </>
      )}
    </div>
  );
}
