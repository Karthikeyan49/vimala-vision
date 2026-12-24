import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { SerialCheckValue } from "@/lib/serialCheck";

/**
 * The serial check at one physical turn of a unit — handed over, sent out,
 * brought back.
 *
 * The desk compares the box in their hand with the serial the LAST turn
 * recorded and ticks "same". Anything else is typed off the box: a different
 * serial is saved as it is, flags the case, and becomes the unit's serial, so
 * the form says so before it is pressed.
 */
export function SerialCheckField({
  id, label, expected, expectedLabel, value, onChange, disabled = false,
}: {
  id: string;
  /** "Serial on the returned box". */
  label: string;
  /** The serial this turn is checked against. Empty = nothing to compare with. */
  expected: string | null | undefined;
  /** Whose serial it is — "the one given to them", "the one sent". */
  expectedLabel: string;
  value: SerialCheckValue;
  onChange: (value: SerialCheckValue) => void;
  disabled?: boolean;
}) {
  const known = (expected ?? "").trim();
  const typed = value.serial.trim();
  const showInput = !known || !value.same;
  const differs = !!known && !!typed && typed.toLowerCase() !== known.toLowerCase();
  const matchesTyped = !!known && !!typed && !differs;

  return (
    <div className="space-y-1.5">
      <Label htmlFor={showInput ? `${id}-serial` : `${id}-same`}>
        {label} <span className="text-destructive">*</span>
      </Label>

      {known ? (
        <label
          htmlFor={`${id}-same`}
          className={cn(
            "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors",
            value.same ? "border-emerald-300 bg-emerald-50/60 dark:border-emerald-500/40 dark:bg-emerald-500/10" : "hover:bg-muted/40",
          )}
        >
          <Checkbox
            id={`${id}-same`}
            checked={value.same}
            disabled={disabled}
            onCheckedChange={(v) => onChange({ ...value, same: v === true })}
            className="mt-0.5"
          />
          <span className="text-sm">
            <span className="block font-medium text-card-foreground">Same serial as {expectedLabel}</span>
            <span className="block font-mono text-xs text-muted-foreground">{known}</span>
          </span>
        </label>
      ) : (
        <p className="text-xs text-muted-foreground">
          No serial is on record for {expectedLabel} — type the one on the box.
        </p>
      )}

      {showInput && (
        <>
          <Input
            id={`${id}-serial`}
            value={value.serial}
            disabled={disabled}
            autoCapitalize="off"
            spellCheck={false}
            placeholder={known ? "Not the same? Type the serial on the box" : "Serial on the box"}
            onChange={(e) => onChange({ ...value, serial: e.target.value })}
          />
          {differs && (
            <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Different from {known}. It is saved as typed, the case is flagged as a serial
              mismatch, and the unit's record changes to this serial.
            </p>
          )}
          {matchesTyped && (
            <p className="flex items-center gap-1.5 text-xs text-emerald-600">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Matches the serial on record.
            </p>
          )}
        </>
      )}
    </div>
  );
}
