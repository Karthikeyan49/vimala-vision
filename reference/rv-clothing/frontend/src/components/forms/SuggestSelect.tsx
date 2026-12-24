import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";

/** A ready-made choice: the value, and optionally words that explain it (an HSN code and what it covers). */
export type Suggestion = string | { value: string; hint: string };

const valueOf = (s: Suggestion) => (typeof s === "string" ? s : s.value);
const hintOf = (s: Suggestion) => (typeof s === "string" ? undefined : s.hint);

/**
 * Free text with suggestions, as the app's own dropdown (never the browser's `<datalist>`, which draws
 * its own list away from the box). The first line takes what is typed as a new value ("New category “Blazer”");
 * under it stand the values saved before, then common choices.
 */
export function SuggestSelect({
  value, onChange, used = [], suggestions = [], placeholder = "Choose or type…", maxLength = 60, clearable = true,
  clean, id, className, disabled, what = "value", "aria-label": ariaLabel,
}: {
  /** What a new one is called: "category" gives "New category". */
  what?: string;
  value: string | null | undefined;
  onChange: (value: string) => void;
  /** Values already saved on records. */
  used?: string[];
  /** Common choices offered even before anything is saved. */
  suggestions?: Suggestion[];
  placeholder?: string;
  /** The server's limit: a new value is cut to it. */
  maxLength?: number;
  /** An optional field can be emptied again. */
  clearable?: boolean;
  /** Keeps a new value to the allowed characters (digits only for an HSN code). */
  clean?: (typed: string) => string;
  id?: string;
  className?: string;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const [term, setTerm] = useState("");
  const current = value ?? "";

  const options = useMemo<ComboOption[]>(() => {
    const needle = term.trim().toLowerCase();
    const hints = new Map(suggestions.map((s) => [valueOf(s).toLowerCase(), hintOf(s)]));
    const seen = new Set<string>();
    const out: ComboOption[] = [];
    const add = (v: string, group: string) => {
      const key = v.toLowerCase();
      if (!v || seen.has(key)) return;
      seen.add(key);
      const hint = hints.get(key);
      if (!needle || key.includes(needle) || hint?.toLowerCase().includes(needle)) out.push({ value: v, label: v, hint, group });
    };
    used.forEach((v) => add(v, "Used before"));
    suggestions.forEach((s) => add(valueOf(s), "Suggestions"));

    if (!needle && clearable && current) out.push({ value: "", label: "Clear — leave empty" });
    return out;
  }, [term, used, suggestions, clearable, current]);
  const typed = (clean ? clean(term) : term).trim().slice(0, maxLength);
  const listed = [...used, ...suggestions.map(valueOf)].find((v) => v.toLowerCase() === typed.toLowerCase());

  const hint = suggestions.find((s) => valueOf(s) === current);

  return (
    <RecordCombobox
      id={id}
      aria-label={ariaLabel}
      className={className}
      disabled={disabled}
      value={current}
      onChange={onChange}
      options={options}
      selectedOption={current ? { value: current, label: current, hint: hint ? hintOf(hint) : undefined } : null}
      placeholder={placeholder}
      searchPlaceholder="Search, or type a new one…"
      emptyText="Type to add a new value"
      onSearch={setTerm}
      // Typing a value that is there already picks that one, in its own spelling.
      action={{ label: typed && !listed ? `New ${what} “${typed}”` : `New ${what}`, icon: <Plus className="h-4 w-4" />, needsTerm: true, onSelect: () => { if (typed) onChange(listed ?? typed); } }}
      resetOnClose
    />
  );
}
