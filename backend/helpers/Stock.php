<?php
declare(strict_types=1);

/**
 * How much there is of an item, worked out in one place.
 *
 * A counted item (cable, sleeves): everything received, less what was used, less what staff still hold.
 * A returnable item (ONT, router): one row in `machines` for each, with its MAC and where it is now.
 */
final class Stock
{
    /** What an item is for. `returnable` items are tracked one by one by MAC. */
    public const KINDS = ['common' => 'Common', 'customer' => 'For one customer', 'returnable' => 'Returnable'];

    /** Where one ONT or router can be. */
    public const UNIT_STATES = ['in_stock', 'issued', 'active', 'returned', 'under_repair', 'scrapped', 'exchanged'];

    public static function onHandSql(string $p = 'p'): string
    {
        return "(CASE WHEN $p.is_serialised = 1
            THEN (SELECT COUNT(*) FROM machines u WHERE u.product_id = $p.id AND u.status = 'in_stock')
            ELSE $p.stock_qty - COALESCE((SELECT SUM(i.qty_consumed + CASE WHEN i.closed_at IS NULL THEN i.qty_issued - i.qty_returned - i.qty_consumed ELSE 0 END) FROM stock_issues i WHERE i.product_id = $p.id), 0) END)";
    }

    public static function withStaffSql(string $p = 'p'): string
    {
        return "(CASE WHEN $p.is_serialised = 1
            THEN (SELECT COUNT(*) FROM machines u WHERE u.product_id = $p.id AND u.status = 'issued' AND u.employee_id IS NOT NULL)
            ELSE COALESCE((SELECT SUM(i.qty_issued - i.qty_returned - i.qty_consumed) FROM stock_issues i WHERE i.product_id = $p.id AND i.closed_at IS NULL), 0) END)";
    }

    /** At or under the critical level. An item with no level set is never low. */
    public static function lowSql(string $p = 'p'): string { return "($p.critical_level > 0 AND " . self::onHandSql($p) . " <= $p.critical_level)"; }

    public static function onHand(int $productId): float
    {
        return round((float)(Database::fetch('SELECT ' . self::onHandSql() . ' AS q FROM products p WHERE p.id = ? AND p.tenant_id = ?', [$productId, Vv::tenant()])['q'] ?? 0), 3);
    }

    /** Refuses to give out more than there is. The item is held, so two people cannot give the same piece. */
    public static function take(int $productId, float $qty): array
    {
        $p = Vv::lock('products', $productId, 'Item');
        $have = self::onHand($productId);
        if ($qty > $have + 1e-9) Response::error("{$p['name']}: only " . self::q($have) . " {$p['unit']} in the store, " . self::q($qty) . ' asked for', 409);
        return $p;
    }

    public static function q(float $n): string { return rtrim(rtrim(number_format($n, 3, '.', ''), '0'), '.') ?: '0'; }

    /** A line in the item's own history, for stock that did not come by a goods receipt or go by an indent. */
    public static function note(Request $r, int $productId, float $qty, string $ref, string $note, ?int $refId = null): void
    {
        $loc = (int)(Database::fetch('SELECT location_id FROM inventory_locations ORDER BY is_default DESC, location_id LIMIT 1')['location_id'] ?? 1);
        Database::insert('stock_movements', ['tenant_id' => Vv::tenant(), 'product_id' => $productId, 'location_id' => $loc, 'direction' => $qty >= 0 ? 'in' : 'out', 'quantity' => abs($qty), 'ref_type' => $ref, 'ref_id' => $refId, 'note' => mb_substr($note, 0, 255), 'created_by' => Vv::userId($r)]);
    }

    /** Puts one ONT or router on the shelf. Its MAC may be in the store only once. */
    public static function addUnit(array $product, string $mac, string $make, array $more = []): int
    {
        $has = Database::fetch('SELECT id, machine_id, status FROM machines WHERE mac_address = ? AND tenant_id = ? LIMIT 1', [$mac, Vv::tenant()]);
        if ($has) Response::error("MAC $mac is already in the store as {$has['machine_id']}", 409);
        [$id] = Mptv::insertWithCode('machines', 'machine_id', Mptv::inventoryCodePrefix('stock'), Vv::tenant(), $more + [
            'tenant_id' => Vv::tenant(), 'product_id' => (int)$product['id'], 'inventory_class' => 'stock', 'item_code' => $product['sku'], 'item_type' => $product['name'], 'name' => $product['name'], 'model' => $product['name'],
            'category' => $product['category'], 'unit' => (string)$product['unit'], 'make' => $make, 'mac_address' => $mac, 'serial_no' => $mac, 'unit_price' => $product['unit_price'], 'buy_price' => $product['buy_price'],
            'gst_rate' => $product['gst_rate'], 'buy_gst_rate' => $product['buy_gst_rate'], 'hsn_code' => $product['hsn_code'], 'status' => 'in_stock', 'inwarded_at' => date('Y-m-d H:i:s'),
        ]);
        Database::insert('unit_history', ['tenant_id' => Vv::tenant(), 'machine_id' => $id, 'what' => 'received', 'note' => mb_substr((string)($more['notes'] ?? ''), 0, 255)]);
        return $id;
    }
}
