import { useState } from "react";
import { Plus } from "lucide-react";
import { RecordCombobox } from "@/components/RecordCombobox";
import { pickerPage, useAsyncOptions } from "@/components/erp/Pickers";
import { QUICK, QuickCreateDialog, useQuickCreate } from "@/components/erp/QuickCreate";
import { api } from "@/lib/api/admin";
import { inr } from "@/lib/format";

export interface StudentHit { id: number; name: string; school_id: number; school_name: string; class_name: string | null; admission_no: string | null; dhobi_no: string | null; balance: number }

/**
 * A student by the school's student ID, the dhobi number, the parent's phone or the name — with
 * their advance balance beside them. Keeps to `schoolId` when given. Inside a form it offers "+ New student /
 * customer" (the Customers & Students screen's own form); `create={false}` switches that off.
 */
export function StudentPicker({ value, onChange, schoolId, strictSchool = false, studentClass, selectedLabel, placeholder = "Student ID, dhobi no., phone or name…", emptyText, disabled, create }: {
  value: number | null | undefined; onChange: (s: StudentHit | null) => void; schoolId?: number | null; strictSchool?: boolean; studentClass?: string | null; selectedLabel?: string | null; placeholder?: string; emptyText?: string; disabled?: boolean; create?: false;
}) {
  const allowed = useQuickCreate("student", create === false || !!disabled);
  const [typed, setTyped] = useState<string | null>(null);
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<StudentHit>(
    (q, page) => pickerPage<StudentHit>("/students/lookup", { q: q.trim(), school_id: schoolId ?? undefined, strict_school: strictSchool && schoolId ? "1" : undefined, class: studentClass || undefined }, page, "limit"),
    [schoolId, strictSchool, studentClass],
  );
  const [picked, setPicked] = useState<StudentHit | null>(null);
  const current = value ? String(value) : "";
  const selectedOption = picked && String(picked.id) === current ? { value: current, label: picked.name, hint: picked.school_name } : selectedLabel && current ? { value: current, label: selectedLabel } : null;
  return (
    <>
    <RecordCombobox
      value={current}
      options={rows.map((s) => ({ value: String(s.id), label: s.name, hint: [s.school_name, s.class_name && `Class ${s.class_name}`].filter(Boolean).join(" · "),
        meta: [s.admission_no && `ID ${s.admission_no}`, s.dhobi_no && `Dhobi ${s.dhobi_no}`, s.balance > 0 && `Advance ${inr(s.balance)}`].filter(Boolean).join(" · ") }))}
      onSearch={search}
      onLoadMore={loadMore}
      hasMore={hasMore}
      total={total}
      loading={loading}
      selectedOption={selectedOption}
      placeholder={placeholder}
      emptyText={emptyText}
      disabled={disabled}
      onChange={(v) => { const hit = rows.find((r) => String(r.id) === v) ?? null; setPicked(hit); onChange(hit); }}
      action={allowed ? { label: QUICK.student.label, icon: <Plus className="h-4 w-4" />, onSelect: (t: string) => setTyped(t) } : undefined}
    />
    {typed !== null && <QuickCreateDialog kind="student" typed={typed} schoolId={schoolId} onClose={() => setTyped(null)}
      onCreated={(rec) => {
        void api.get<StudentHit & Record<string, unknown>>(`/students/${rec.id}`).then((r) => {
          const hit: StudentHit = { id: rec.id, name: String(r.data.name ?? ""), school_id: Number(r.data.school_id ?? 0), school_name: String(r.data.school_name ?? ""), class_name: r.data.class_name ?? null,
            admission_no: r.data.admission_no ?? null, dhobi_no: r.data.dhobi_no ?? null, balance: Number(r.data.balance ?? 0) };
          setPicked(hit); onChange(hit);
        }).catch(() => undefined);
      }} />}
    </>
  );
}

export default StudentPicker;
