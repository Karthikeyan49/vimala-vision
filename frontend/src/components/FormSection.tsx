import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * One group of fields on a record form.
 *
 * ## Two looks, one component
 *
 * Passing only `title` keeps the original plain treatment — a rule, a small
 * heading, the fields. Passing `icon` switches to the headed treatment the
 * operator form established: a tinted glyph, the heading, and a line under it
 * saying what the group is for. Both are here rather than in two components
 * because a form should not have to choose a different import to gain a
 * subtitle, and because every existing call site keeps the look it has today.
 *
 * ## Why the icon earns its place
 *
 * A long form is scrolled past far more often than it is read. Six identical
 * bold headings give the eye nothing to aim at, so returning to "the KYC bit"
 * means reading every heading on the way down. A tinted mark per group is what
 * makes that scroll navigable — the same reason the list filters carry icons.
 *
 * `tone` is that mark's colour. It is decorative and deliberately not semantic:
 * it distinguishes neighbouring groups, so pick tones that differ down a form
 * rather than tones that "mean" anything.
 */
const TONES = {
  blue:   'bg-blue-500/10 text-blue-600',
  violet: 'bg-violet-500/10 text-violet-700',
  indigo: 'bg-indigo-500/10 text-indigo-600',
  cyan:   'bg-cyan-500/10 text-cyan-700',
  green:  'bg-emerald-500/10 text-emerald-700',
  amber:  'bg-amber-500/10 text-amber-700',
  rose:   'bg-rose-500/10 text-rose-600',
  slate:  'bg-slate-500/10 text-slate-600',
} as const;

export type FormSectionTone = keyof typeof TONES;

interface FormSectionProps {
  title: string;
  children: ReactNode;
  className?: string;
  /** Switches on the headed treatment. Without it the section stays plain. */
  icon?: LucideIcon;
  /** One line under the heading. Say what the group is for, not what it contains. */
  description?: string;
  /** Decorative tint for the icon. Defaults to the brand blue. */
  tone?: FormSectionTone;
  /** Sits opposite the heading — a count, an "Add row" button. */
  action?: ReactNode;
}

export function FormSection({
  title,
  children,
  className,
  icon: Icon,
  description,
  tone = 'blue',
  action,
}: FormSectionProps) {
  // The plain form, kept byte-for-byte so no existing form shifts.
  if (!Icon) {
    return (
      <section className={cn('space-y-3 border-t pt-4', className)}>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {children}
      </section>
    );
  }

  return (
    <section className={cn('rounded-xl border bg-card/40 p-4 md:p-5 space-y-4', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-xl', TONES[tone])}
            aria-hidden="true"
          >
            <Icon className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-card-foreground leading-5">{title}</h3>
            {description && (
              <p className="mt-0.5 text-[0.8125rem] leading-5 text-muted-foreground">{description}</p>
            )}
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

export default FormSection;
