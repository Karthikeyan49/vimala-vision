import { Input } from "@/components/ui/input";
import { EMAIL_ERROR, isValidEmail } from "@/lib/email";
import { cn } from "@/lib/utils";

/**
 * The email input. Use this everywhere an email address is typed — never a
 * plain `<Input type="email">`.
 *
 * `type="email"` is kept on the element, because it still earns the right
 * keyboard on a phone and the browser's own autofill. What it is no longer
 * trusted for is deciding whether the address is real: it calls `abc@d` valid,
 * and the API does not. See `src/lib/email.ts`.
 *
 * The error waits until something has been typed, for the same reason
 * `PhoneField` does: a field that turns red before it has been filled in is
 * telling somebody off for not having got there yet. And like PhoneField, this
 * shows the problem — each form still guards its own save.
 */
export function EmailField({
  id, value, onChange, disabled, placeholder, className, autoFocus, required,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  /** Only for the few fields that genuinely cannot be left blank. */
  required?: boolean;
}) {
  const current = value ?? "";
  const invalid = current.trim().length > 0 && !isValidEmail(current);

  return (
    <div className="space-y-1">
      <Input
        id={id}
        type="email"
        value={current}
        autoComplete="email"
        autoFocus={autoFocus}
        disabled={disabled}
        required={required}
        placeholder={placeholder ?? "name@company.com"}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
        className={cn(invalid && "border-destructive focus-visible:ring-destructive", className)}
      />
      {invalid && <p className="text-xs text-destructive">{EMAIL_ERROR}</p>}
    </div>
  );
}

export default EmailField;
