<?php
declare(strict_types=1);

/**
 * The one way to write to mptv_vendor_ledger — what the business owes each vendor
 * (migration 156).
 *
 * Purchases, phase payments, allocated payments and hand-made adjustments all
 * post here instead of writing the table themselves, so its rules live in one
 * file: which kinds exist, which columns a caller may set, and the sign
 * convention (positive = the business owes more, negative = owes less).
 *
 * Like OperatorLedger and unlike Wallet, it takes no lock and opens no
 * transaction: callers post inside the transaction that changes the purchase
 * or the payment plan, so both land or neither does.
 */
final class VendorLedger
{
    public const KINDS = ['purchase', 'payment', 'adjustment'];

    /** What an entry may carry besides vendor, kind, amount and date. */
    private const LINKS = ['payment_method', 'reference', 'purchase_request_id', 'notes', 'created_by'];

    /**
     * Post one entry and return its id.
     *
     * @param array<string, mixed> $links any of payment_method, reference, purchase_request_id, notes, created_by
     */
    public static function post(int $tenantId, int $vendorId, string $kind, float $amount, string $entryDate, array $links = []): int
    {
        if (!in_array($kind, self::KINDS, true)) {
            throw new InvalidArgumentException("Unknown vendor ledger kind '$kind'");
        }
        $unknown = array_diff(array_keys($links), self::LINKS);
        if ($unknown) {
            throw new InvalidArgumentException('Unknown vendor ledger column(s): ' . implode(', ', $unknown));
        }

        return Database::insert('mptv_vendor_ledger', [
            'tenant_id'  => $tenantId,
            'vendor_id'  => $vendorId,
            'entry_date' => $entryDate,
            'kind'       => $kind,
            'amount'     => $amount,
        ] + $links);
    }

    /** Pays a supplier: the supplier's account and the cash and bank book, in one save. Returns the ledger entry's id. */
    public static function pay(Request $r, int $vendorId, float $amount, string $on, array $links, ?int $account = null): int
    {
        if (!Vv::isDate($on)) Response::error('Date is not a date', 422, ['entry_date' => 'Date is not a date']);
        if ($on > date('Y-m-d')) Response::error('Date cannot be after today', 422, ['entry_date' => 'Date cannot be after today']);
        return (int)Vv::save(function () use ($r, $vendorId, $amount, $on, $links, $account): int {
            $v = Vv::find('mptv_vendors', $vendorId, 'Supplier');
            $id = self::post(Vv::tenant(), $vendorId, 'payment', -abs($amount), $on, $links);
            Money::post($r, $account ?? Money::accountForWords((string)($links['payment_method'] ?? '')), $on, 'out', abs($amount), 'supplier_payment', $id, (string)($links['reference'] ?? ''), $v['name'], (string)($links['notes'] ?? ''));
            Vv::audit($r, 'pay', 'mptv_vendor_ledger', $id, null, ['vendor_id' => $vendorId, 'amount' => abs($amount), 'on' => $on]);
            return $id;
        });
    }

    /** Takes a payment back with an opposite entry, once. The order it was for is open again. */
    public static function unpay(Request $r, int $entryId, string $why): void
    {
        Vv::save(function () use ($r, $entryId, $why): void {
            $e = Vv::lock('mptv_vendor_ledger', $entryId, 'Payment');
            if ($e['kind'] !== 'payment' || (float)$e['amount'] >= 0) Response::error('This is not a payment', 409);
            if (Database::fetch("SELECT id FROM money_entries WHERE source = 'supplier_payment' AND source_id = ? AND reversal_of IS NOT NULL LIMIT 1", [$entryId])) Response::error('This payment is cancelled already', 409);
            self::post(Vv::tenant(), (int)$e['vendor_id'], 'payment', abs((float)$e['amount']), date('Y-m-d'), ['reference' => $e['reference'], 'purchase_request_id' => $e['purchase_request_id'], 'notes' => "Cancelled: $why", 'created_by' => Vv::userId($r)]);
            Database::execute('UPDATE mptv_purchase_payment_phases SET ledger_entry_id = NULL, paid_on = NULL WHERE ledger_entry_id = ? AND tenant_id = ?', [$entryId, Vv::tenant()]);
            Money::reverse($r, 'supplier_payment', $entryId, $why);
            Vv::audit($r, 'cancel', 'mptv_vendor_ledger', $entryId, $e, ['reason' => $why]);
        });
    }

    /**
     * Remove the 'purchase' entry a purchase request posted, so it can be
     * posted again at its current total. Payments against it are left alone.
     */
    public static function clearPurchase(int $tenantId, int $purchaseRequestId): void
    {
        Database::execute(
            "DELETE FROM mptv_vendor_ledger
              WHERE purchase_request_id = ? AND tenant_id = ? AND kind = 'purchase'",
            [$purchaseRequestId, $tenantId]
        );
    }

    /**
     * Re-label the 'purchase' entry a purchase request posted — when the
     * supplier's bill number becomes known after the order was placed. Only the
     * reference changes; the amount and date are the order's.
     */
    public static function relabelPurchase(int $tenantId, int $purchaseRequestId, string $reference): void
    {
        Database::execute(
            "UPDATE mptv_vendor_ledger SET reference = ?
              WHERE purchase_request_id = ? AND tenant_id = ? AND kind = 'purchase'",
            [$reference, $purchaseRequestId, $tenantId]
        );
    }
}
