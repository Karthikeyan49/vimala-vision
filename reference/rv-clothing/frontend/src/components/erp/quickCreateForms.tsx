import { useState } from "react";
import { blankParty, PartyFormDialog } from "@/components/party/PartyFormDialog";
import { blankItem, ItemFormDialog, UOM_FOR, type ItemFormState } from "@/pages/catalog/ItemForm";
import { VariantFormDialog } from "@/pages/catalog/VariantForm";
import { blankLocation, LocationForm } from "@/pages/inventory/Locations";
import { StudentForm } from "@/pages/sales/Students";
import { blankSchool, SchoolForm } from "@/pages/schools/Schools";
import { StaffForm } from "@/pages/teams/Staff";
import { PatternForm } from "@/pages/production/Patterns";
import { blankVendor, VendorForm } from "@/pages/purchase/Vendors";
import { QUICK, type QuickCreateProps } from "./QuickCreate";

/** The full forms behind "+ New …" (loaded on demand by QuickCreateDialog). Each is the record's own screen form. */
export default function QuickCreateForms(props: QuickCreateProps) {
  switch (props.kind) {
    case "supplier":
    case "job_worker":
      return <VendorQuick {...props} />;
    case "customer":
    case "institution":
    case "contact":
      return <PartyQuick {...props} />;
    case "school":
      return <SchoolQuick {...props} />;
    case "student":
      return <StudentForm start={{ kind: "student", name: props.typed, school_id: props.schoolId ?? undefined, is_active: true }} onClose={props.onClose}
        onDone={(id) => props.onCreated({ id })} />;
    case "item":
      return <ItemQuick {...props} />;
    case "size":
      return props.item ? <VariantFormDialog item={props.item} title="New size" size={props.typed} colour={props.item.colour ?? ""} onClose={props.onClose} onDone={(v) => props.onCreated({ ...v })} /> : null;
    case "location":
      return <LocationQuick {...props} />;
    case "pattern":
      return <PatternForm id={null} start={{ name: props.typed, itemId: props.garmentId ?? null, schoolId: props.schoolId ?? null }} onClose={props.onClose} onDone={(id) => id && props.onCreated({ id })} />;
    case "staff":
      return <StaffForm start={{ name: props.typed, department: "sales", is_salesperson: false, commission_pct: 0, is_active: true }} onClose={props.onClose}
        onDone={(id) => id && props.onCreated({ id })} />;
  }
}

function VendorQuick({ kind, typed, onClose, onCreated }: QuickCreateProps) {
  // The Suppliers screen's own form: everything Suppliers → New supplier asks.
  const [form, setForm] = useState<Record<string, any> | null>(() => ({ ...blankVendor(), name: typed, roles: [kind === "job_worker" ? "job_worker" : "supplier"] }));
  if (!form) return null;
  return <VendorForm kind={kind === "job_worker" ? "job worker" : "supplier"} form={form} setForm={(f) => (f ? setForm(f) : onClose())} title={kind === "job_worker" ? "New job worker" : "New supplier"}
    onDone={(_id, saved) => { if (saved) onCreated(saved); }} />;
}

function PartyQuick({ kind, typed, onClose, onCreated }: QuickCreateProps) {
  const [form, setForm] = useState<Record<string, any> | null>(() => blankParty(kind === "contact" ? [] : [kind === "institution" ? "institution" : "customer"], typed));
  if (!form) return null;
  return <PartyFormDialog form={form} setForm={(f) => (f ? setForm(f) : onClose())} title={QUICK[kind].label}
    onDone={(p) => onCreated(p as unknown as { id: number })} />;
}

function SchoolQuick({ typed, onClose, onCreated }: QuickCreateProps) {
  const [form, setForm] = useState<Record<string, any> | null>(() => blankSchool(typed));
  if (!form) return null;
  return <SchoolForm form={form} setForm={(f) => (f ? setForm(f) : onClose())} onDone={(id) => id && onCreated({ id, name: form.name })} />;
}

function LocationQuick({ typed, locationTypes, onClose, onCreated }: QuickCreateProps) {
  const [form, setForm] = useState<Record<string, any> | null>(() => ({ ...blankLocation(typed), ...(locationTypes?.length ? { type: locationTypes[0] } : {}) }));
  if (!form) return null;
  return <LocationForm form={form} setForm={(f) => (f ? setForm(f) : onClose())} onDone={(id) => id && onCreated({ id, name: form.name })} />;
}

function ItemQuick({ typed, itemTypes, onClose, onCreated }: QuickCreateProps) {
  const [form, setForm] = useState<ItemFormState | null>(() => {
    const b = blankItem();
    const type = itemTypes?.[0] ?? b.item_type;
    return { ...b, name: typed, item_type: type, uom: UOM_FOR[type], sourcing: type === "accessory" || type === "essential" ? "purchased" : b.sourcing };
  });
  if (!form) return null;
  return <ItemFormDialog form={form} setForm={(f) => (f ? setForm(f) : onClose())} editId={null} title={itemTypes?.length === 1 && itemTypes[0] === "fabric" ? "New fabric" : "New item"}
    onDone={(saved) => onCreated(saved as unknown as { id: number })} />;
}
