import { useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordCombobox } from "@/components/RecordCombobox";
import { QUICK, QuickCreateDialog } from "@/components/erp/QuickCreate";
import { LocationSelect, pickerPage, SchoolSelect, useAsyncOptions, VariantPicker, type VariantHit } from "@/components/erp/Pickers";
import { DateInput, FieldGroup, MoneyInput, NumberStepper, PhoneInput, SegmentedControl } from "@/components/forms";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage, isApiError } from "@/lib/api/errors";
import { confirmAction } from "@/lib/confirm";
import { addDaysIso, formatDate, inr, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";

export interface StudentHit {
  id: number;
  student_code: string | null;
  admission_no: string | null;
  dhobi_no: string | null;
  name: string;
  class_name: string | null;
  parent_name: string | null;
  phone: string | null;
  school_id: number | null;
  school_name: string | null;
  /** Their advance less refunds waiting. */
  available_balance?: number;
  /** The part of it that no other open order counts on: the booking takes this much off by itself. */
  free_advance?: number;
}

interface PackageOption {
  id: number;
  code: string;
  name: string;
  kind: "set" | "package";
  school_id: number | null;
  price: number;
  parts_text: string | null;
}

interface PackagePickRow {
  bundle_id: number;
  qty: string;
}

interface ItemLineRow {
  variant_id: number | null;
  label: string | null;
  uom: string;
  rate: number;
  qty: string;
}

export interface HostelBookingCreated {
  id: number;
  so_no: string;
  dhobi_no: string | null;
}

/** Parent hostel booking modal: student + dhobi no., package/items, collection branch, and advance. */
export function HostelBookingDialog({
  open,
  defaultLoc,
  initial,
  onClose,
  onBooked,
}: {
  open: boolean;
  defaultLoc: number | null;
  /** From the counter: the customer and the items that are not here, so nothing is typed twice. */
  initial?: { student?: StudentHit | null; schoolId?: number | null; name?: string; phone?: string; lines?: ItemLineRow[] };
  onClose: () => void;
  onBooked: (res: HostelBookingCreated) => void;
}) {
  const [originLoc, setOriginLoc] = useState<number | null>(defaultLoc);
  const [collectLoc, setCollectLoc] = useState<number | null>(defaultLoc);
  const [collectFrom, setCollectFrom] = useState(() => addDaysIso(todayIso(), 7) ?? todayIso());

  const [newStudentName, setNewStudentName] = useState<string | null>(null);
  const [pickedStudent, setPickedStudent] = useState<StudentHit | null>(initial?.student ?? null);
  const [schoolId, setSchoolId] = useState<number | null>(initial?.student?.school_id ?? initial?.schoolId ?? null);
  const [dhobiNo, setDhobiNo] = useState(initial?.student?.dhobi_no ?? "");
  const [studentName, setStudentName] = useState(initial?.student?.name ?? initial?.name ?? "");
  const [parentName, setParentName] = useState(initial?.student?.parent_name ?? "");
  const [phone, setPhone] = useState(initial?.student?.phone ?? initial?.phone ?? "");
  const [className, setClassName] = useState(initial?.student?.class_name ?? "");

  const [packages, setPackages] = useState<PackagePickRow[]>([]);
  const [lines, setLines] = useState<ItemLineRow[]>(initial?.lines?.length ? initial.lines : [{ variant_id: null, label: null, uom: "pc", rate: 0, qty: "1" }]);

  const [advance, setAdvance] = useState("0");
  const [payMethod, setPayMethod] = useState<"cash" | "upi" | "card" | "bank">("cash");
  const [payRef, setPayRef] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const bundles = useFetch<PackageOption[]>("/bundles", { kind: "package", active: "1", per_page: 100 });

  useEffect(() => {
    if (!open) return;
    setOriginLoc(defaultLoc);
    setCollectLoc(defaultLoc);
  }, [open, defaultLoc]);

  const { rows: students, loading: studentsLoading, search: searchStudents, loadMore, hasMore, total: studentTotal } = useAsyncOptions<StudentHit>(
    (query, page) => pickerPage("/students/lookup", { q: query, school_id: schoolId ?? undefined, strict_school: schoolId ? "1" : undefined, kind: "student" }, page, "limit"),
    [schoolId],
  );
  const { can } = useAuth();

  const packageOptions = useMemo(() => {
    const rows = bundles.data ?? [];
    return rows.filter((b) => !schoolId || !b.school_id || b.school_id === schoolId);
  }, [bundles.data, schoolId]);

  const byBundleId = useMemo(
    () => new Map((bundles.data ?? []).map((b) => [b.id, b])),
    [bundles.data],
  );

  const estimatedTotal = useMemo(() => {
    const pkgSum = packages.reduce((s, p) => s + (byBundleId.get(p.bundle_id)?.price ?? 0) * Math.max(0, Number(p.qty) || 0), 0);
    const lineSum = lines.reduce((s, l) => s + (l.variant_id ? l.rate * Math.max(0, Number(l.qty) || 0) : 0), 0);
    return Math.round((pkgSum + lineSum) * 100) / 100;
  }, [packages, lines, byBundleId]);

  const selectStudent = (s: StudentHit) => {
    setPickedStudent(s);
    setStudentName(s.name);
    if (s.school_id) setSchoolId(s.school_id);
    setDhobiNo(s.dhobi_no ?? "");
    setParentName(s.parent_name ?? "");
    setPhone(s.phone ?? "");
    setClassName(s.class_name ?? "");
  };

  const clearStudent = () => {
    setPickedStudent(null);
    setStudentName("");
    setDhobiNo("");
    setParentName("");
    setPhone("");
    setClassName("");
  };

  const addPackageRow = () => {
    const first = packageOptions[0];
    if (!first) return;
    setPackages((prev) => [...prev, { bundle_id: first.id, qty: "1" }]);
  };

  const addLineRow = () => {
    setLines((prev) => [...prev, { variant_id: null, label: null, uom: "pc", rate: 0, qty: "1" }]);
  };

  const pickVariant = (idx: number, v: VariantHit | null) => {
    setLines((prev) => prev.map((row, i) => (
      i === idx
        ? { ...row, variant_id: v?.id ?? null, label: v?.label ?? null, uom: v?.uom ?? "pc", rate: v?.price?.rate ?? 0 }
        : row
    )));
  };

  const validPackages = packages.filter((p) => p.bundle_id > 0 && Number(p.qty) >= 1);
  const validLines = lines.filter((l) => l.variant_id && Number(l.qty) > 0);
  const advAmount = Number(advance || 0);
  const heldUsed = Math.max(0, Math.min(pickedStudent?.free_advance ?? 0, estimatedTotal - advAmount));
  const readyToSave = Boolean(originLoc && collectLoc && (validPackages.length > 0 || validLines.length > 0) && (pickedStudent || studentName.trim()));

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => !v && onClose()}
      title="Order for later" confirmSubmit={{ title: ("Book hostel items") + "?", body: "This confirms the student's selected hostel items and records any entered advance payment.", confirmLabel: "Confirm hostel booking" }}
      summary={<FormSummary rows={[
        { label: "Collect from", value: formatDate(collectFrom) },
        { label: "Estimated total", value: inr(estimatedTotal) },
        { label: "Advance", value: inr(advAmount) },
        ...(heldUsed > 0 ? [{ label: "From the advance they have with us", value: inr(heldUsed) }] : []),
        { label: "Estimated balance", value: inr(Math.max(0, estimatedTotal - advAmount - heldUsed)), strong: true },
      ]} />}
      size="2xl"
      submitLabel="Confirm hostel booking"
      disabled={!readyToSave}
      onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const send = (accept: boolean) => api.post<HostelBookingCreated>("/hostel-bookings", {
          accept_date: accept,
          origin_location_id: originLoc,
          collect_location_id: collectLoc,
          collect_from: collectFrom,
          school_id: schoolId,
          student_id: pickedStudent?.id ?? null,
          dhobi_no: dhobiNo.trim() || null,
          student: pickedStudent ? undefined : {
            name: studentName.trim(),
            school_id: schoolId,
            dhobi_no: dhobiNo.trim() || null,
            parent_name: parentName.trim() || null,
            phone: phone.trim() || null,
            class_name: className.trim() || null,
          },
          packages: validPackages.map((p) => ({ bundle_id: p.bundle_id, qty: Number(p.qty) })),
          lines: validLines.map((l) => ({ variant_id: l.variant_id, qty: Number(l.qty) })),
          advance_amount: advAmount > 0 ? advAmount : 0,
          payment_method: advAmount > 0 ? payMethod : undefined,
          payment_ref: advAmount > 0 && payRef.trim() ? payRef.trim() : undefined,
          notes: notes.trim() || null,
        }, { idempotencyKey: accept ? `${idempotencyKey}-a` : idempotencyKey });
        const res = await send(false).catch(async (e: unknown) => {
          if (!isApiError(e) || e.code !== "booking_check") throw e;
          if (!(await confirmAction({ title: "Please check this booking", body: errorMessage(e), confirmLabel: "Book it all the same" }))) throw e;
          return send(true);
        });
        const created = res.data;
        onBooked(created);
        openPrintPreview(`/print/hostel-bookings/${created.id}`, `Hostel slip ${created.so_no}`);
        onClose();
        return res;
      }}
    >
      <FieldGroup title="Student">
        <Field label="Existing student" className="sm:col-span-2">
          <RecordCombobox value={pickedStudent ? String(pickedStudent.id) : ""}
            selectedOption={pickedStudent ? { value: String(pickedStudent.id), label: pickedStudent.name, hint: pickedStudent.school_name ?? undefined } : null}
            options={[...(pickedStudent ? [{ value: "new", label: "Enter student details here" }] : []), ...students.map((student) => ({
              value: String(student.id), label: student.name, hint: student.school_name ?? undefined,
              meta: student.dhobi_no ? `Dhobi ${student.dhobi_no}` : student.phone ?? student.student_code ?? undefined,
            }))]}
            onChange={(value) => { const student = students.find((row) => String(row.id) === value); if (student) selectStudent(student); else clearStudent(); }}
            placeholder="Name, student ID, mobile or dhobi number"
            onSearch={searchStudents} onLoadMore={loadMore} hasMore={hasMore} total={studentTotal} loadedCount={students.length} loading={studentsLoading}
            action={can(QUICK.student.perm) ? { label: QUICK.student.label, icon: <Plus className="h-4 w-4" />, onSelect: setNewStudentName } : undefined}
          />
        </Field>
          <Field label="School" hint="Empty for a customer without a school" error={errors.school_id ?? errors["student.school_id"]}>
            <SchoolSelect
              value={schoolId}
              onChange={(v) => {
                if (pickedStudent && pickedStudent.school_id !== v) clearStudent();
                setSchoolId(v);
                setPackages((prev) => prev.filter((p) => {
                  const b = byBundleId.get(p.bundle_id);
                  return !b || !b.school_id || !v || b.school_id === v;
                }));
              }}
              placeholder="Select school…"
            />
          </Field>
          <Field label="Dhobi no." error={errors.dhobi_no} hint="Needed if any item gets dhobi marking">
            <Input value={dhobiNo} onChange={(e) => setDhobiNo(e.target.value)} placeholder="e.g. 1234" className="max-w-[10rem] font-mono font-semibold" />
          </Field>
          <Field label="Student name" required={!pickedStudent} error={errors["student.name"]}>
            <Input value={studentName} onChange={(e) => setStudentName(e.target.value)} disabled={Boolean(pickedStudent)} placeholder="Full name" />
          </Field>
      </FieldGroup>
      <FieldGroup title="Collection">
        <Field label="Booked at" required error={errors.origin_location_id}>
          <LocationSelect mine types={["shop", "stall", "warehouse"]} value={originLoc} onChange={setOriginLoc} />
        </Field>
        <Field label="Collect at" required error={errors.collect_location_id}>
          <LocationSelect types={["shop", "stall", "warehouse"]} value={collectLoc} onChange={setCollectLoc} />
        </Field>
        <Field label="Collection date" error={errors.required_date ?? errors.collect_from}>
          <DateInput value={collectFrom} onChange={setCollectFrom} presets={["+7", "tomorrow", "today"]} />
        </Field>
      </FieldGroup>
        <FieldGroup title="Items" cols={1}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              {packageOptions.length > 0 && (
                <Button type="button" size="sm" variant="outline" onClick={addPackageRow}><Plus className="h-4 w-4" /> Add package</Button>
              )}
              <Button type="button" size="sm" variant="outline" onClick={addLineRow}><Plus className="h-4 w-4" /> Add item</Button>
            </div>
          </div>

          {packages.map((p, idx) => {
            const meta = byBundleId.get(p.bundle_id);
            return (
              <div key={idx} className="grid grid-cols-12 items-end gap-2 rounded bg-muted/30 p-2">
                <div className="col-span-12 min-w-0 sm:col-span-7">
                  <Field label={idx === 0 ? "Package" : ""}>
                    <NativeSelect
                      value={p.bundle_id}
                      onChange={(v) => setPackages((prev) => prev.map((r, i) => (i === idx ? { ...r, bundle_id: Number(v) } : r)))}
                      options={packageOptions.map((b) => ({ value: b.id, label: `${b.name} (${inr(b.price)})` }))}
                    />
                  </Field>
                  {meta?.parts_text && <p className="mt-0.5 text-xs text-muted-foreground">{meta.parts_text}</p>}
                </div>
                <Field label={idx === 0 ? "Packs" : ""} className="col-span-8 min-w-0 sm:col-span-3">
                  <NumberStepper value={p.qty} min={1} onChange={(v) => setPackages((prev) => prev.map((r, i) => (i === idx ? { ...r, qty: v } : r)))} />
                </Field>
                <div className="col-span-4 flex min-w-0 sm:col-span-2 justify-end">
                  <Button type="button" size="icon" variant="outline" className="h-9 w-9" aria-label="Remove package" onClick={() => setPackages((prev) => prev.filter((_, i) => i !== idx))}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </div>
            );
          })}

          {lines.map((l, idx) => (
            <div key={idx} className="grid grid-cols-12 items-end gap-2">
              <Field label={idx === 0 ? "Individual item" : ""} className="col-span-12 min-w-0 sm:col-span-7">
                <VariantPicker
                  value={l.variant_id}
                  selectedLabel={l.label}
                  locationId={collectLoc}
                  channel="retail"
                  schoolId={schoolId}
                  types={["essential", "accessory", "garment"]}
                  onChange={(v) => pickVariant(idx, v)}
                />
              </Field>
              <Field label={idx === 0 ? "Qty" : ""} className="col-span-8 min-w-0 sm:col-span-3">
                <NumberStepper value={l.qty} uom={l.uom} min={1} onChange={(v) => setLines((prev) => prev.map((r, i) => (i === idx ? { ...r, qty: v } : r)))} />
              </Field>
              <div className="col-span-4 flex min-w-0 sm:col-span-2 items-center justify-end gap-1">
                {l.rate > 0 && <span className="text-xs tabular-nums text-muted-foreground">{inr(l.rate * (Number(l.qty) || 0))}</span>}
                <Button data-form-edit="" type="button" size="icon" variant="outline" className="h-8 w-8" aria-label="Remove item" onClick={() => setLines((prev) => prev.length > 1 ? prev.filter((_, i) => i !== idx) : [{ variant_id: null, label: null, uom: "pc", rate: 0, qty: "1" }])}><Trash2 className="h-4 w-4" /></Button>
              </div>
            </div>
          ))}
        </FieldGroup>

        <FieldGroup title="Advance payment">
          <Field label="Advance paid now" required hint="A booking needs an advance; the least amount is set in Settings" error={errors.advance_amount}>
            <MoneyInput value={advance} min={0} onChange={setAdvance} />
          </Field>
          <Field label="Mode">
            <SegmentedControl
              size="sm"
              value={payMethod}
              onChange={(v) => setPayMethod(v)}
              options={[
                { value: "cash", label: "Cash" },
                { value: "upi", label: "UPI" },
                { value: "card", label: "Card" },
                { value: "bank", label: "Bank" },
              ]}
            />
          </Field>
          <Field label="Reference">
            <Input className="max-w-xs" value={payRef} onChange={(e) => setPayRef(e.target.value)} disabled={advAmount <= 0 || payMethod === "cash"} placeholder={payMethod === "cash" ? "Not needed for cash" : "Transaction / slip ref"} />
          </Field>
        </FieldGroup>
      <FieldGroup title="More details" collapsible
        forceOpen={Boolean(errors["student.parent_name"] || errors["student.phone"] || errors["student.class_name"])}>
          {!pickedStudent && (
            <>
              <Field label="Parent name" error={errors["student.parent_name"]}>
                <Input value={parentName} onChange={(e) => setParentName(e.target.value)} placeholder="Mother / father name" />
              </Field>
              <Field label="Parent mobile" error={errors["student.phone"]}>
                <PhoneInput value={phone} onChange={setPhone} />
              </Field>
              <Field label="Class" error={errors["student.class_name"]}>
                <Input className="max-w-[10rem]" value={className} onChange={(e) => setClassName(e.target.value)} placeholder="e.g. 6" />
              </Field>
            </>
          )}
          <Field label="Notes" className="sm:col-span-2">
            <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Mark name on trunk handle, parent collects next Saturday" />
          </Field>
      </FieldGroup>
      {newStudentName !== null && <QuickCreateDialog kind="student" typed={newStudentName} schoolId={schoolId} onClose={() => setNewStudentName(null)}
        onCreated={(student) => void api.get<StudentHit>(`/students/${student.id}`).then(({ data }) => selectStudent(data))
          .catch(() => searchStudents(""))} />}
    </FormDialog>
  );
}
