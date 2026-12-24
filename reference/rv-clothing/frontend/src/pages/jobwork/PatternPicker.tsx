import { useRef, useState } from "react";
import { Plus } from "lucide-react";
import { PagedRecordCombobox } from "@/components/erp/Pickers";
import { QUICK, QuickCreateDialog, useQuickCreate } from "@/components/erp/QuickCreate";
import type { ComboOption } from "@/components/RecordCombobox";
import { api } from "@/lib/api/admin";

export interface PatternOption {
  id: number;
  code: string;
  name: string;
  item_id: number;
  item_name: string;
  school_name: string | null;
  fabric_label: string | null;
}

/** Searchable server-paged picker for active patterns (PR-08), optionally scoped to garment and school. */
export function PatternPicker({
  value,
  selectedLabel,
  itemId,
  schoolId,
  onChange,
  placeholder = "Default from cutting standard…",
  disabled,
  id,
}: {
  value: number | null | undefined;
  selectedLabel?: string | null;
  itemId?: number | null;
  schoolId?: number | null;
  onChange: (p: PatternOption | null) => void;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
}) {
  // The combobox hands back only the chosen value; the rows it drew are remembered here so the whole pattern can be returned.
  const seen = useRef(new Map<string, PatternOption>());
  const canAdd = useQuickCreate("pattern", !!disabled);
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <>
    <PagedRecordCombobox<PatternOption>
      id={id}
      disabled={disabled}
      path="/patterns"
      params={{
        status: "active",
        ...(itemId ? { item_id: itemId } : {}),
        ...(schoolId ? { school_id: schoolId } : {}),
      }}
      value={value ? String(value) : ""}
      placeholder={disabled ? "Choose the garment first" : placeholder}
      searchPlaceholder="Search pattern code or name…"
      emptyOption={{ value: "", label: disabled ? "Choose the garment first" : placeholder }}
      selectedOption={value && selectedLabel ? { value: String(value), label: selectedLabel } : null}
      toOption={(p): ComboOption => {
        seen.current.set(String(p.id), p);
        return {
        value: String(p.id),
        label: p.name,
        hint: p.code,
        meta: [p.school_name ?? "Any school", p.fabric_label].filter(Boolean).join(" · "),
        };
      }}
      onChange={(v) => onChange(seen.current.get(String(v)) ?? null)}
      action={canAdd ? { label: QUICK.pattern.label, icon: <Plus className="h-4 w-4" />, onSelect: setTyped } : undefined}
    />
    {typed !== null && (
      <QuickCreateDialog kind="pattern" typed={typed} schoolId={schoolId} garmentId={itemId} onClose={() => setTyped(null)}
        onCreated={(made) => void api.get<PatternOption>(`/patterns/${made.id}`).then(({ data }) => onChange(data))} />
    )}
    </>
  );
}
