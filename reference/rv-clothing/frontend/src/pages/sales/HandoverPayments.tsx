import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/raymond/Field";
import { ChoiceChips, MoneyInput } from "@/components/forms";
import { inr } from "@/lib/format";

export type PayMethod = "cash" | "upi" | "card" | "bank";

export interface HandoverPayRow {
  method: PayMethod;
  amount: string;
  reference: string;
}

const MODE_OPTIONS: { value: PayMethod; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI" },
  { value: "card", label: "Card" },
  { value: "bank", label: "Bank" },
];

const REF_PLACEHOLDER: Record<PayMethod, string> = {
  cash: "Optional note",
  upi: "UPI reference",
  card: "Card slip / last 4",
  bank: "Bank reference",
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Sum of positive payment parts. */
export function handoverPaySum(rows: HandoverPayRow[]): number {
  return round2(rows.reduce((sum, r) => sum + (Number(r.amount) > 0 ? Number(r.amount) : 0), 0));
}

/** Validation message for payment rows, or null when valid. */
export function handoverPayError(rows: HandoverPayRow[], balance: number, amountTaken: string): string | null {
  const sum = handoverPaySum(rows);
  if (rows.some((r) => r.amount !== "" && Number(r.amount) < 0)) return "Amounts cannot be negative.";
  if (sum > balance + 0.004) return `Cannot take more than the balance of ${inr(balance)}.`;
  if (rows.length > 1) {
    const target = Number(amountTaken || 0);
    if (target < 0) return "Amount taken cannot be negative.";
    if (target > balance + 0.004) return `Amount taken cannot exceed the balance of ${inr(balance)}.`;
    if (Math.abs(sum - target) > 0.004) {
      return `Payment parts add up to ${inr(sum)}, need ${inr(target)}.`;
    }
  }
  return null;
}

/**
 * Payment entry for a collection desk handover. Defaults to one mode (works just like before);
 * "Add mode" splits the amount across cash, UPI, card or bank with per-mode references.
 */
export function HandoverPayments({
  rows,
  balance,
  amountTaken,
  onChange,
  onAmountTakenChange,
}: {
  rows: HandoverPayRow[];
  balance: number;
  amountTaken: string;
  onChange: (rows: HandoverPayRow[]) => void;
  onAmountTakenChange: (value: string) => void;
}) {
  const isSplit = rows.length > 1;
  const sum = handoverPaySum(rows);
  const target = isSplit ? round2(Number(amountTaken || 0)) : sum;
  const diff = round2(target - sum);
  const problem = handoverPayError(rows, balance, amountTaken);

  const update = (index: number, patch: Partial<HandoverPayRow>) => {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const addMode = () => {
    if (rows.length >= 5) return;
    const baseTarget = isSplit ? round2(Number(amountTaken || 0)) : round2(balance > 0 ? balance : sum);
    if (!isSplit) onAmountTakenChange(baseTarget > 0 ? String(baseTarget) : "");
    const used = new Set(rows.map((r) => r.method));
    const nextMethod: PayMethod = (["upi", "card", "bank", "cash"] as PayMethod[]).find((m) => !used.has(m)) ?? "upi";
    const remaining = round2(Math.max(0, baseTarget - sum));
    onChange([...rows, { method: nextMethod, amount: remaining > 0 ? String(remaining) : "", reference: "" }]);
  };

  const removeMode = (index: number) => {
    const next = rows.filter((_, i) => i !== index);
    if (next.length === 1) {
      onAmountTakenChange(next[0].amount);
    }
    onChange(next);
  };

  return (
    <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-foreground">Payment — balance {inr(balance)}</p>
        {rows.length < 5 && (
          <Button type="button" size="sm" variant="outline" onClick={addMode}>
            <Plus className="h-4 w-4" /> Add mode
          </Button>
        )}
      </div>

      {isSplit && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Amount taken now" required>
            <MoneyInput value={amountTaken} min={0} max={balance > 0 ? balance : undefined} onChange={onAmountTakenChange} />
          </Field>
          <div className="flex items-end pb-2 text-xs text-muted-foreground tabular-nums">
            {Math.abs(diff) <= 0.004
              ? <span>Parts match: <strong className="text-foreground">{inr(sum)}</strong></span>
              : <span>Parts: <strong>{inr(sum)}</strong> · {diff > 0 ? `${inr(diff)} left to split` : `${inr(Math.abs(diff))} over`}</span>}
          </div>
        </div>
      )}

      <div className="space-y-2.5">
        {rows.map((row, i) => (
          <div key={i} className="grid grid-cols-1 gap-2 rounded-md border bg-card p-2.5 sm:grid-cols-[1fr_10rem_12rem_auto] sm:items-end">
            <Field label={isSplit ? `Mode ${i + 1}` : "Mode"}>
              <ChoiceChips<PayMethod>
                value={row.method}
                onChange={(v) => update(i, { method: v as PayMethod })}
                options={MODE_OPTIONS}
              />
            </Field>
            <Field label="Amount">
              <MoneyInput aria-label={`Amount for mode ${i + 1}`} value={row.amount} min={0} onChange={(v) => update(i, { amount: v })} />
            </Field>
            <Field label={row.method === "cash" ? "Note" : "Reference"}>
              <Input
                aria-label={`Reference for mode ${i + 1}`}
                value={row.reference}
                onChange={(e) => update(i, { reference: e.target.value })}
                placeholder={REF_PLACEHOLDER[row.method]}
              />
            </Field>
            {isSplit ? (
              <Button type="button" size="icon" variant="destructiveOutline" aria-label={`Remove payment mode ${i + 1}`} onClick={() => removeMode(i)}>
                <Trash2 className="h-4 w-4" />
              </Button>
            ) : <div className="hidden sm:block" />}
          </div>
        ))}
      </div>

      {problem && <p className="text-xs text-destructive">{problem}</p>}
    </div>
  );
}
