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
