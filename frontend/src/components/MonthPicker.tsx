import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface MonthPickerProps {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  /** Set when the caller needs to address the field itself, e.g. from a test. */
  id?: string;
}

/**
 * A month box with its label above it.
 *
 * `space-y-1.5` and a real `htmlFor` are the two things every other labelled
 * field in the app has and this one did not: the label sat flush against the box
 * with no air, so a row of these next to a Date field or a Select lined up on
 * neither the label nor the input, and clicking the word "Month" did nothing.
 */
export function MonthPicker({ value, onChange, label = 'Month', id }: MonthPickerProps) {
  const generated = useId();
  const inputId = id ?? generated;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={inputId} className="text-xs">{label}</Label>
      <Input
        id={inputId}
        type="month"
        value={value}
        onChange={e => onChange(e.target.value)}
      />
    </div>
  );
}

export default MonthPicker;
