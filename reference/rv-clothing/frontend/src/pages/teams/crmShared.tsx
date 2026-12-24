import { useState } from "react";
import { RecordCombobox } from "@/components/RecordCombobox";
import { pickerPage, useAsyncOptions } from "@/components/erp/Pickers";
import { api } from "@/lib/api/admin";
import { statusLabel } from "@/lib/status";
import type { OpportunityRow } from "./crmHelpers";

/** Searchable season opportunity picker (`/opportunities`). */
export function OpportunityPicker({
  value,
  onChange,
  leadId,
  selectedLabel,
  placeholder = "Search season opportunity…",
  disabled,
  "aria-label": ariaLabel,
}: {
  value: number | null | undefined;
  onChange: (opp: OpportunityRow | null) => void;
  leadId?: number | null;
  selectedLabel?: string | null;
  placeholder?: string;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<OpportunityRow>(
    (search, page) => pickerPage<OpportunityRow>("/opportunities", { search, lead_id: leadId ?? undefined }, page), [leadId],
  );
  const [picked, setPicked] = useState<OpportunityRow | null>(null);

  const current = value ? String(value) : "";
  const selectedOption =
    picked && String(picked.id) === current
      ? { value: current, label: `${picked.opp_no} · ${picked.lead_name}`, hint: picked.season }
      : selectedLabel && current
        ? { value: current, label: selectedLabel }
        : null;

  return (
    <RecordCombobox
      aria-label={ariaLabel}
      value={current}
      onSearch={search}
      onLoadMore={loadMore}
      hasMore={hasMore}
      total={total}
      loading={loading}
      selectedOption={selectedOption}
      placeholder={placeholder}
      disabled={disabled}
      options={rows.map((o) => ({
        value: String(o.id),
        label: `${o.opp_no} · ${o.lead_name}`,
        hint: o.season,
        meta: `${statusLabel(o.stage)}${o.city ? ` · ${o.city}` : ""}`,
      }))}
      onChange={(v) => {
        const hit = rows.find((r) => String(r.id) === v) ?? null;
        setPicked(hit);
        onChange(hit);
      }}
    />
  );
}
