import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { FieldGroup, NumberStepper, SegmentedControl } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { cn } from "@/lib/utils";
import { serviceOptions, useService, type ServiceName } from "@/lib/service";
import { guess, headingRow, headings, readSheets, type Sheet } from "./readFile";

type Map = Record<string, string>;

/** Service, file, and which column is which. The columns are remembered for the service. */
export default function UploadForm() {
  const navigate = useNavigate();
  const chosen = useService();
  const [service, setService] = useState<ServiceName | "">(chosen);
  const [file, setFile] = useState<File | null>(null);
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [sheetName, setSheetName] = useState("");
  const [head, setHead] = useState("1");
  const [map, setMap] = useState<Map>({});
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState("");
  const [over, setOver] = useState(false);
  const columns = useFetch<{ fields: Record<string, string>; saved: Map | null }>(service ? `/admin/uploads/columns/${service}` : null).data;
  const rows = useMemo(() => sheets.find((s) => s.name === sheetName)?.rows ?? [], [sheets, sheetName]);
  const at = Math.max(0, (Number(head) || 1) - 1);
  const heads = useMemo(() => headings(rows[at] ?? []), [rows, at]);
  const data = useMemo(() => rows.slice(at + 1), [rows, at]);

  // What was saved for this service comes first; a column that is not in this file is guessed from its name.
  useEffect(() => {
    if (!heads.length || !columns) return;
    const saved = Object.fromEntries(Object.entries(columns.saved ?? {}).filter(([k, h]) => k === "date_order" || heads.includes(h)));
    setMap({ date_order: "dmy", ...(columns.saved ? {} : guess(heads)), ...saved });
  }, [heads, columns]);

  const read = async (f: File | undefined) => {
    if (!f) return;
    setReading(true); setProblem(""); setFile(f);
    try {
      const s = await readSheets(f);
      if (!s.length) throw new Error("empty");
      const biggest = [...s].sort((a, b) => b.rows.length - a.rows.length)[0];
      setSheets(s); setSheetName(biggest.name); setHead(String(headingRow(biggest.rows) + 1));
    } catch { setSheets([]); setProblem("This file could not be read. Save it as Excel (.xlsx) or CSV and choose it again."); }
    setReading(false);
  };
  const sample = (h: string) => { const i = heads.indexOf(h); return i < 0 ? "" : data.slice(0, 40).map((r) => r[i]).filter(Boolean).slice(0, 2).join(", "); };
  const missing = columns ? Object.entries(columns.fields).filter(([k]) => !map[k]).map(([, l]) => l) : [];
  return (
    <FormPage title="Upload file" icon={Upload} backTo="/daily-upload" backLabel="Daily upload" submitLabel="Show preview" disabled={!service || !data.length || !map.user_ref} onCancel={() => navigate("/daily-upload")}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<{ id: number }>("/admin/uploads", { service, file_name: file?.name ?? "", headers: heads, rows: data, mapping: map }, { idempotencyKey });
        setTimeout(() => navigate(`/daily-upload/${r.data.id}`, { replace: true }), 0); return r;
      }}
      summary={<FormSummary rows={[{ label: "Service", value: service || "—" }, { label: "File", value: <span className="break-all">{file?.name ?? "—"}</span> }, { label: "Rows", value: data.length }, { label: "Columns chosen", value: columns ? `${Object.keys(columns.fields).length - missing.length} of ${Object.keys(columns.fields).length}` : "—" }]}><p className="mt-3 text-xs text-muted-foreground">Nothing changes until you press Apply on the next page. An empty cell never removes what is saved.</p></FormSummary>}>
      <FieldGroup title="Service and file">
        <Field label="Service" required className="sm:col-span-2"><SegmentedControl ariaLabel="Service" value={service || null} onChange={setService} options={serviceOptions} /></Field>
        <div className="sm:col-span-2">
          <label onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]); }}
            className={cn("flex min-h-28 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border-2 border-dashed px-4 py-5 text-center text-sm transition-colors focus-within:ring-2 focus-within:ring-ring hover:border-primary/60 hover:bg-muted", over ? "border-primary bg-primary/5" : "border-input")}>
            {reading ? <Loader2 className="h-6 w-6 animate-spin text-primary" /> : <FileSpreadsheet className="h-6 w-6 text-primary" />}
            <span className="font-medium">{file ? file.name : "Choose the portal's Excel file"}</span><span className="text-xs text-muted-foreground">{file ? "Press to choose another" : ".xlsx, .xls or .csv"}</span>
            <input type="file" accept=".xlsx,.xls,.csv" className="sr-only" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
          {problem && <p role="alert" className="mt-1.5 text-sm text-destructive">{problem}</p>}
        </div>
        {sheets.length > 1 && <Field label="Sheet"><NativeSelect value={sheetName} onChange={(v) => { setSheetName(v); setHead(String(headingRow(sheets.find((s) => s.name === v)!.rows) + 1)); }} options={sheets.map((s) => ({ value: s.name, label: `${s.name} (${s.rows.length} rows)` }))} /></Field>}
        {rows.length > 0 && <Field label="Row with the headings" hint="Change it when the file begins with a title"><NumberStepper value={head} onChange={setHead} min={1} max={30} /></Field>}
      </FieldGroup>
      {rows.length > 0 && columns && (
        <FieldGroup title="Which column is which" hint={columns.saved ? `As saved for ${service}` : `Check these once. They are saved for ${service}.`}>
          {Object.entries(columns.fields).map(([key, label]) => (
            <Field key={key} label={label} required={key === "user_ref"} hint={map[key] ? sample(map[key]) || "Empty in the first rows" : undefined}>
              <NativeSelect value={map[key] ?? ""} placeholder="Not in this file" onChange={(v) => setMap((m) => ({ ...m, [key]: v }))} options={heads.map((h) => ({ value: h, label: h }))} />
            </Field>
          ))}
          <Field label="Dates in the file are" className="sm:col-span-2"><SegmentedControl ariaLabel="Dates in the file" value={map.date_order ?? "dmy"} onChange={(date_order) => setMap((m) => ({ ...m, date_order }))} options={[{ value: "dmy", label: "Day first (25-12-2026)" }, { value: "mdy", label: "Month first (12-25-2026)" }]} /></Field>
        </FieldGroup>
      )}
    </FormPage>
  );
}
