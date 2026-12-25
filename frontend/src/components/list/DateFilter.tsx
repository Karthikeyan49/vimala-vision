import { Input } from "@/components/ui/input";

/** A labelled date box for a list's filter bar; sized by `record-list.css` like the dropdowns beside it. */
export function DateFilter({ label, value, onChange }: { label: string; value: string | undefined; onChange: (value: string) => void }) {
  return (
    <label className="flex items-center gap-1.5 text-muted-foreground">
      {label}
      <Input type="date" className="w-40" value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export default DateFilter;
