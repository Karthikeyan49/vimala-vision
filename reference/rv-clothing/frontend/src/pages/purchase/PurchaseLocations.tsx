import { useState } from "react";
import { LocationSelect, PagedRecordCombobox } from "@/components/erp/Pickers";
import { Field } from "@/components/raymond/Field";
import { useReference } from "@/contexts/ReferenceDataContext";
import type { LocationType } from "@/types/common";

const DELIVERY_TYPES: LocationType[] = ["warehouse", "shop", "school", "unit"];
const RECEIPT_TYPES: LocationType[] = [...DELIVERY_TYPES, "stall"];

export function PurchaseLocationSelect({ value, onChange, receipt }: {
  value: number | null; onChange: (id: number | null) => void; receipt?: boolean;
}) {
  return <LocationSelect value={value} onChange={onChange} types={receipt ? RECEIPT_TYPES : DELIVERY_TYPES} mine stockOnly groupUnits />;
}

export const SUPPLIER_DOC_RULE = "Enter the supplier's bill or delivery challan no. and date. It goes on the job-work challan.";

// eslint-disable-next-line react-refresh/only-export-components
export function hasSupplierDoc(billNo: string, doc: { supplier_bill_date: string; dc_no: string; dc_date: string }) {
  return (billNo.trim() !== "" && doc.supplier_bill_date.trim() !== "")
    || (doc.dc_no.trim() !== "" && doc.dc_date.trim() !== "");
}

// eslint-disable-next-line react-refresh/only-export-components
export function useReceiptLocation(initial: number | null = null) {
  const { locations } = useReference();
  const [location, setLocation] = useState(initial);
  const [card, setCard] = useState("");
  const selected = locations.find((l) => l.id === location);
  const isUnit = selected?.type === "unit";
  const isJobWorker = Boolean(isUnit && selected?.party_id);
  return {
    location,
    setLocation: (next: number | null) => {
      if (next !== location) setCard("");
      setLocation(next);
    },
    card, setCard, isUnit, isJobWorker,
    valid: !isUnit || !!card,
    payload: isUnit && card ? { work_order_id: Number(card) } : {},
  };
}

export function ReceiptLocationFields({ selection, errors, className }: {
  selection: ReturnType<typeof useReceiptLocation>; errors: Record<string, string>; className?: string;
}) {
  return <>
    <Field label="Receiving location" required error={errors.location_id} className={className}>
      <PurchaseLocationSelect value={selection.location} onChange={selection.setLocation} receipt />
    </Field>
    {selection.isUnit && <Field label="Work card" required error={errors.work_order_id} hint="Accepted fabric and trims are issued to this card.">
      <PagedRecordCombobox<{ id: number; wo_no: string; style_name: string }>
        key={selection.location} path="/goods-receipts/work-cards" params={{ location_id: selection.location }}
        value={selection.card} onChange={selection.setCard} toOption={(row) => ({ value: String(row.id), label: row.wo_no, hint: row.style_name })}
        placeholder="Choose a work card" emptyText="No open work cards at this unit" />
    </Field>}
  </>;
}
