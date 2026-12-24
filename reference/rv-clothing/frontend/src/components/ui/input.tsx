import * as React from "react";

import { DateBox } from "@/components/ui/date-box";
import { useFieldAria } from "@/lib/fieldLabel";
import { cn } from "@/lib/utils";

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, onClick, ...props }, ref) => {
    const isDateLike = type === "month";
    // Named by the <Field> around it, unless it has its own label (lib/fieldLabel.ts).
    const fieldAria = useFieldAria(props);

    /**
     * Open the calendar from anywhere in the field, not just the small button.
     *
     * The button is a ~16px target at one end of a field the user has already
     * aimed at and hit. Clicking the text put the caret in a date segment and
     * did nothing visible, so the calendar looked broken unless you found the
     * icon — and on a Month field the segment you land on is not even the one
     * most people want to change.
     *
     * `showPicker` throws rather than returning false when it will not run: no
     * user gesture, an unsupported type, or a picker already opening because
     * the click landed on the button itself. All of those are fine to ignore —
     * the browser's own behaviour is the fallback in every one of them.
     */
    const openPicker = (event: React.MouseEvent<HTMLInputElement>) => {
      onClick?.(event);
      if (!isDateLike || event.defaultPrevented) return;
      const el = event.currentTarget;
      if (el.disabled || el.readOnly) return;
      try {
        el.showPicker();
      } catch {
        /* Not available here; the field still types and the button still works. */
      }
    };

    // One date box everywhere: it shows 24-12-2026 whatever the computer's language is.
    if (type === "date") {
      const { value, defaultValue: _unused, onChange, min, max, ...rest } = props;
      const give = (iso: string) => { const target = { value: iso, name: props.name ?? "" } as HTMLInputElement; onChange?.({ target, currentTarget: target } as React.ChangeEvent<HTMLInputElement>); };
      return <DateBox ref={ref} className={className} onClick={onClick} value={value === undefined || value === null ? "" : String(value)} onChange={give} min={min === undefined ? undefined : String(min)} max={max === undefined ? undefined : String(max)} {...rest} />;
    }

    return (
      <input
        type={type}
        className={cn(
          "flex h-10 w-full rounded-md border border-input bg-field px-3 py-2 text-base ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
          // Date and month fields, whose calendar button Chrome renders itself.
          //
          // Chrome lays the button out as the last flex item of the field's own
          // shadow DOM, so its position depends on how wide the DATE TEXT is.
          // That coupling is the whole bug: on a narrow field — a Month picker,
          // or a w-40 date range — "September, 2026" will not shrink, so the
          // button gets pushed past the padding and the rounded border cuts it
          // in half, or clips it away entirely.
          //
          // Taking it out of flow breaks the coupling for good: pinned to the
          // right edge, it lands in the same place at every width, and pr-10
          // keeps the text from ever running underneath it.
          type === "month" &&
            // The whole field opens the picker, so the whole field says so.
            "relative cursor-pointer pr-10 " +
            "[&::-webkit-calendar-picker-indicator]:absolute " +
            "[&::-webkit-calendar-picker-indicator]:right-3 " +
            "[&::-webkit-calendar-picker-indicator]:top-1/2 " +
            "[&::-webkit-calendar-picker-indicator]:-translate-y-1/2 " +
            "[&::-webkit-calendar-picker-indicator]:m-0 " +
            "[&::-webkit-calendar-picker-indicator]:cursor-pointer",
          className,
        )}
        ref={ref}
        onClick={openPicker}
        {...(type === "hidden" || type === "checkbox" || type === "radio" ? {} : fieldAria)}
        {...props}
      />
    );
  },
);
Input.displayName = "Input";

export { Input };
