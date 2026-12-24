import { cn } from "@/lib/utils";
import { humanise } from "@/lib/mptv";

/**
 * A status with a coloured dot in front of it.
 *
 * The whole pill carries the colour, not just the dot: the owner asked for
 * Active and Inactive to read in full green and red, so the fill, the text and
 * the dot all come from one hue. Down a column of fifty rows that is what
 * survives peripheral vision — you see the shape of the list before you read a
 * word of it.
 *
 * Tints are the ones CLAUDE.md already prescribes (the 50/600-700/200 family),
 * so these pills match every other status badge in the app rather than
 * inventing a second palette.
 *
 * Anything not listed falls back to grey rather than inventing a colour, so a
 * status nobody has styled yet still renders and still reads.
 */
interface Tone {
  /** Fill, text and border — the pill itself. */
  pill: string;
  /** The dot, a solid version of the same hue. */
  dot: string;
}

const TONES: Record<string, Tone> = {
  active:       { pill: "bg-emerald-50 text-emerald-700 border-emerald-200", dot: "bg-emerald-500" },
  inactive:     { pill: "bg-red-50 text-red-600 border-red-200",             dot: "bg-red-500" },
  pending:      { pill: "bg-amber-50 text-amber-600 border-amber-200",       dot: "bg-amber-500" },
  planned:      { pill: "bg-emerald-50 text-emerald-700 border-emerald-200", dot: "bg-emerald-500" },
  in_progress:  { pill: "bg-sky-50 text-sky-700 border-sky-200",             dot: "bg-sky-500" },
  suspended:    { pill: "bg-amber-50 text-amber-600 border-amber-200",       dot: "bg-amber-500" },
  blocked:      { pill: "bg-red-50 text-red-600 border-red-200",             dot: "bg-red-500" },
  disconnected: { pill: "bg-red-50 text-red-600 border-red-200",             dot: "bg-red-500" },
  closed:       { pill: "bg-gray-100 text-gray-500 border-gray-200",         dot: "bg-gray-400" },
};

const FALLBACK: Tone = { pill: "bg-gray-100 text-gray-500 border-gray-200", dot: "bg-gray-400" };

export function StatusPill({ status, className }: { status: string; className?: string }) {
  const tone = TONES[(status ?? "").toLowerCase()] ?? FALLBACK;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-medium",
        tone.pill,
        className,
      )}
    >
      <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", tone.dot)} />
      {humanise(status)}
    </span>
  );
}

export default StatusPill;
