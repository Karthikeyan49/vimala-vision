<?php
declare(strict_types=1);

/**
 * Pieces that came from stitching but still need their logo (items ticked "Logo before sale"). They are on the shelf but
 * held, so no counter, order or transfer can take them. Sending them out for work, or "Logo done", lets them go.
 */
final class LogoStock
{
    public static function waiting(int $variantId, int $locationId): float
    {
        return (float)(Database::value('SELECT qty FROM logo_pending WHERE variant_id = ? AND location_id = ?', [$variantId, $locationId]) ?? 0);
    }

    public static function needed(int $variantId): bool
    {
        return (bool)(int)Database::value('SELECT i.needs_logo FROM items i JOIN item_variants v ON v.item_id = i.id WHERE v.id = ?', [$variantId]);
    }

    /** Just received from stitching. Call after the stock movement, in the same save. */
    public static function hold(int $variantId, int $locationId, float $qty): void
    {
        if ($qty <= 0) return;
        Stock::reserve($variantId, $locationId, $qty);
        Database::execute('INSERT INTO logo_pending (variant_id, location_id, qty) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE qty = qty + VALUES(qty)', [$variantId, $locationId, round($qty, 3)]);
    }

    /** Let up to $qty go. @return float how many were let go */
    public static function release(int $variantId, int $locationId, float $qty): float
    {
        $have = (float)(Database::value('SELECT qty FROM logo_pending WHERE variant_id = ? AND location_id = ? FOR UPDATE', [$variantId, $locationId]) ?? 0);
        $take = round(min($have, $qty), 3);
        if ($take <= 0) return 0.0;
        Stock::reserve($variantId, $locationId, -$take);
        Database::execute('UPDATE logo_pending SET qty = qty - ? WHERE variant_id = ? AND location_id = ?', [$take, $variantId, $locationId]);
        return $take;
    }
}
