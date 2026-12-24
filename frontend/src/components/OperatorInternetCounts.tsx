import { useEffect, useMemo, useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { dropdownOptionsApi } from "@/lib/api/dropdownOptions";
import { DROPDOWN_KEYS } from "@/lib/api/mptv/dropdowns";
import { cn } from "@/lib/utils";

/**
 * An operator's internet lines, split by the provider carrying them.
 *
 * ## Why it is a list and not three inputs
 *
 * The three providers MP TV sells — TIC, RailWire, BSNL — are not hard-coded
 * here. They are the `mptv_line_provider` dropdown list, the same list the
 * client already edits, so signing up with a fourth provider adds a fourth
 * count field on this form by itself: no migration, no release. That is the
 * whole reason the counts live in their own table rather than in a column each.
 *
 * ## Why the total is not typed
 *
 * "Internet connections" used to be a figure somebody typed, with a separate
 * RailWire count beside it that was not required to agree with it. Two numbers
 * that are supposed to add up will not, so the total is computed here and
 * computed again on the server from the same rows. There is one number to be
 * wrong about instead of two.
 *
 * ## Providers not on the list
 *
 * A count is shown for any provider this operator already has, whether or not
 * it is still on the list — including the `Unallocated` bucket migration 153
 * parks un-attributed lines in. Hiding a stored figure would let a save delete
 * it without ever putting it on screen.
 */

export type InternetCounts = Record<string, string>;

/** The sum, treating blanks as none. Exported so the form can validate on it. */
export function internetTotal(counts: InternetCounts): number {
  return Object.values(counts).reduce((sum, raw) => {
    const n = Number(raw);
    return sum + (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
  }, 0);
}

/** The bucket migration 153 parks lines in when no provider was recorded. */
const UNALLOCATED = "Unallocated";

/**
 * A DOM id for a provider name.
 *
 * Provider names are free text from a list the client edits, so they carry
 * spaces and punctuation — "Jio Fiber". Used raw, the id is still valid HTML
 * but not addressable as a CSS selector, which breaks `document.querySelector`,
 * anything driving the page, and label-to-input association in some tooling.
 */
const fieldId = (provider: string) =>
  `op-net-${provider.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;

export function OperatorInternetCounts({ value, onChange, disabled }: {
  value: InternetCounts;
  onChange: (next: InternetCounts) => void;
  disabled?: boolean;
}) {
  const [providers, setProviders] = useState<string[]>([]);
  const [loading, setLoading]     = useState(true);
  const [adding, setAdding]       = useState(false);
  const [newProvider, setNew]     = useState("");
  const [saving, setSaving]       = useState(false);

  useEffect(() => {
    dropdownOptionsApi.list(DROPDOWN_KEYS.lineProvider)
      .then((opts) => setProviders(opts.map((o) => o.value)))
      // Not fatal: the operator's own stored providers are still rendered
      // below, so a failed list leaves the record editable rather than blank.
      .catch(() => toast.error("Could not load the provider list"))
      .finally(() => setLoading(false));
  }, []);

  /**
   * The list, plus anything this operator already carries that is not on it.
   * Order is the list's own, then the strays, so the three regulars stay put.
   */
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of providers) {
      const key = p.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
    for (const p of Object.keys(value)) {
      if (seen.has(p.toLowerCase())) continue;
      seen.add(p.toLowerCase());
      out.push(p);
    }
    return out;
  }, [providers, value]);

  const total = internetTotal(value);

  const set = (provider: string, raw: string) =>
    onChange({ ...value, [provider]: raw });

  const addProvider = async () => {
    const name = newProvider.trim();
    if (!name) return;
    if (rows.some((p) => p.toLowerCase() === name.toLowerCase())) {
      toast.error(`${name} is already on the list`);
      return;
    }
    setSaving(true);
    try {
      // Persisted to the shared list, so the new field is there for every
      // operator from now on — which is the point of adding it here.
      const opts = await dropdownOptionsApi.add(DROPDOWN_KEYS.lineProvider, name);
      setProviders(opts.length ? opts.map((o) => o.value) : [...providers, name]);
      onChange({ ...value, [name]: "" });
      setNew("");
      setAdding(false);
      toast.success(`${name} added — it is now a field on every operator`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add that provider");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="grid grid-cols-[1fr_7rem] items-center gap-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-9 w-full" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
      <div className="space-y-2">
        {rows.map((provider) => (
          <div key={provider} className="grid grid-cols-[1fr_7rem] items-center gap-3">
            <Label
              htmlFor={fieldId(provider)}
              className={cn(
                "text-sm",
                provider === UNALLOCATED ? "text-warning" : "text-card-foreground",
              )}
            >
              {provider}
            </Label>
            <Input
              id={fieldId(provider)}
              type="number"
              min={0}
              disabled={disabled}
              value={value[provider] ?? ""}
              onChange={(e) => set(provider, e.target.value)}
              className="text-right"
            />
          </div>
        ))}
        {rows.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No internet providers on the list yet. Add the first one below.
          </p>
        )}
      </div>

      {value[UNALLOCATED] && Number(value[UNALLOCATED]) > 0 && (
        <p className="text-xs text-warning">
          {value[UNALLOCATED]} line{Number(value[UNALLOCATED]) === 1 ? "" : "s"} were
          carried over without a provider recorded. Move the figure onto the right
          provider and set this back to 0.
        </p>
      )}

      <div className="flex items-center justify-between gap-3 border-t pt-3">
        <span className="text-sm text-muted-foreground">Internet connections</span>
        <span className="text-base font-semibold text-card-foreground tabular-nums">
          {total.toLocaleString("en-IN")}
        </span>
      </div>

      {adding ? (
        <div className="flex items-center gap-2 border-t pt-3">
          <Input
            autoFocus
            value={newProvider}
            placeholder="Provider name"
            disabled={saving}
            onChange={(e) => setNew(e.target.value)}
            onKeyDown={(e) => {
              // Enter must not submit the operator form from inside a
              // side-action that has its own confirm.
              if (e.key === "Enter") { e.preventDefault(); void addProvider(); }
              if (e.key === "Escape") { setAdding(false); setNew(""); }
            }}
          />
          <Button type="button" size="sm" onClick={addProvider} disabled={saving || !newProvider.trim()}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Add"}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={saving}
                  onClick={() => { setAdding(false); setNew(""); }}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="border-t pt-3">
          <Button type="button" variant="outline" size="sm" disabled={disabled}
                  onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" /> Add a provider
          </Button>
        </div>
      )}
    </div>
  );
}
