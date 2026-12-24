import { useState } from "react";
import { Input } from "@/components/ui/input";
import {
  PHONE_ERROR, PHONE_LENGTH, PHONE_TOO_LONG, acceptTypedPhone, isValidPhone,
} from "@/lib/phone";
import { cn } from "@/lib/utils";

/**
 * The phone input. Use this everywhere a phone number is typed — never a plain
 * `<Input>`.
 *
 * It holds ten digits and no more. A `+91`, a leading `0`, spaces, dashes, a
 * number pasted out of WhatsApp — all reduced to those ten digits as it is
 * typed, so the field cannot end up holding a number that will not dial, and
 * what is on screen is exactly what is stored.
 *
 * When digits had to be DROPPED to fit — a pasted eleven-digit number, which is
 * how three of the operator records ended up undialable — it says so rather
 * than quietly keeping the first ten. A stripped `+91` is not that, and is not
 * mentioned: nothing was lost.
 *
 * The error waits until something has been typed. A field that turns red before
 * it has been filled in is telling the user off for not having got there yet.
 * Submitting is guarded separately in each form — this component shows the
 * problem, it does not decide what happens on save.
 *
 * (The Kynetropo template's `PhoneInput`, with its country-code dropdown and a
 * `phone_code` column beside every `phone`, is not what the business has: every number
 * here is Indian and the schema keeps one column. `src/lib/phone.ts` sets out
 * what the existing data says about that.)
 */
export function PhoneField({
  id, value, onChange, disabled, placeholder, className, autoFocus,
}: {
  id?: string;
  /** The ten digits. Always exactly what is stored. */
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
}) {
  const [dropped, setDropped] = useState(false);

  const current = value ?? "";
  const invalid = current.length > 0 && !isValidPhone(current);
  const short = current.length > 0 && current.length < PHONE_LENGTH;

  return (
    <div className="space-y-1">
      <Input
        id={id}
        value={current}
        // No maxLength: it would truncate a pasted "+91 94450 12345" to its
        // first ten CHARACTERS before this ever saw it, leaving "+91 94450".
        // The length is held by digits, not characters, below.
        inputMode="numeric"
        autoComplete="tel"
        autoFocus={autoFocus}
        disabled={disabled}
        placeholder={placeholder ?? "9876543210"}
        aria-invalid={invalid || undefined}
        onChange={(e) => {
          const next = acceptTypedPhone(e.target.value);
          setDropped(next.dropped);
          onChange(next.value);
        }}
        className={cn(invalid && "border-destructive focus-visible:ring-destructive", className)}
      />
      {dropped ? (
        <p className="text-xs text-destructive">{PHONE_TOO_LONG}</p>
      ) : invalid ? (
        <p className="text-xs text-destructive">
          {short
            ? `${PHONE_LENGTH - current.length} more digit${PHONE_LENGTH - current.length === 1 ? "" : "s"} needed`
            : PHONE_ERROR}
        </p>
      ) : null}
    </div>
  );
}
