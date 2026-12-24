<?php
declare(strict_types=1);

/**
 * The one way to write to mptv_operator_ledger — what a customer owes on their
 * sales. The class and table keep their old names.
 *
 * Sales, payments, voids and hand-made settlements all post here instead of
 * inserting into the table themselves, so the ledger's rules live in one file:
 * which kinds exist, which columns a caller may set, and the sign convention
 * (positive = they owe more, negative = they owe less).
 *
 * It does not open a transaction or take a lock. Every caller is already
 * inside the transaction that changes the sale, holding the locks that make the
 * pair safe; posting in that same transaction is what keeps "the sale changed"
 * and "the ledger changed" one all-or-nothing step.
 */
final class OperatorLedger
{
    public const KINDS = ['sale', 'settlement', 'adjustment'];

    /** Who the entry is against. */
    private const PARTY = ['customer_id'];

    /** What an entry may point back to, besides the party. */
    private const LINKS = ['reference', 'sale_id', 'notes', 'created_by'];

    /**
     * Post one entry and return its id.
     *
     * @param array<string, int|null> $party  customer_id, as
     *                                        AdminMptvSaleController::partyKeys() builds it
     * @param array<string, mixed>    $links  any of reference, sale_id, notes, created_by
     */
    public static function post(int $tenantId, array $party, string $kind, float $amount, string $entryDate, array $links = []): int
    {
        if (!in_array($kind, self::KINDS, true)) {
            throw new InvalidArgumentException("Unknown ledger kind '$kind'");
        }
        self::assertKeys($party, self::PARTY, 'party');
        self::assertKeys($links, self::LINKS, 'link');

        return Database::insert('mptv_operator_ledger', ['tenant_id' => $tenantId] + $party + [
            'entry_date' => $entryDate,
            'kind'       => $kind,
            'amount'     => $amount,
        ] + $links);
    }

    /** @param list<string> $allowed */
    private static function assertKeys(array $given, array $allowed, string $what): void
    {
        $unknown = array_diff(array_keys($given), $allowed);
        if ($unknown) {
            throw new InvalidArgumentException("Unknown ledger $what column(s): " . implode(', ', $unknown));
        }
    }
}
