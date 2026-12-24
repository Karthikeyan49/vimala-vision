<?php
declare(strict_types=1);

/**
 * An order's goods from reservation to handover, and the reservation rules (developer brief v2 S2, S4).
 *
 *   pipeline()        each stage's pieces — reserved, prepared (labelled / stitched), packed, at the collection point,
 *                     handed over — beside the money (total, advance, paid, balance), which is kept apart
 *   releaseExpired()  a reservation older than `reservation_expiry_days` (0 = never, the default; D6) goes back to free
 *                     stock, logged; the nightly job runs it
 *   allocate()        free stock of a variant at a location goes to the orders waiting for it, by
 *                     `reservation_priority`: the order needed first (required date, then order date) or ordered first
 */
final class OrderFlow
{
    public const STAGES = ['prepared' => 'Prepared', 'packed' => 'Packed', 'at_point' => 'At the collection point'];

    public static function pipeline(array $so): array
    {
        $sum = fn(string $k) => round(array_sum(array_column($so['lines'], $k)), 3);
        $ordered = $sum('qty');
        $handed = $sum('dispatched_qty');
        $money = OrderPayments::position($so);
        return [
            'goods' => [
                ['key' => 'ordered', 'label' => 'Ordered', 'qty' => $ordered],
                ['key' => 'reserved', 'label' => 'Reserved', 'qty' => round($sum('reserved_qty') + $handed, 3)],
                ['key' => 'prepared', 'label' => 'Prepared', 'qty' => $sum('prepared_qty')],
                ['key' => 'packed', 'label' => 'Packed', 'qty' => $sum('packed_qty')],
                ['key' => 'at_point', 'label' => 'At the collection point', 'qty' => $sum('at_point_qty')],
                ['key' => 'handed', 'label' => 'Handed over', 'qty' => $handed],
            ],
            'money' => $money,
            'collect' => ['location_id' => $so['collect_location_id'] ?? null, 'location_name' => $so['collect_location_name'] ?? null, 'from' => $so['collect_from'] ?? null],
        ];
    }

    /**
     * Pieces are gone (missing, torn) and there are not enough free ones: trial pieces go first, then the orders due last give
     * theirs up. The order is waiting again and somebody is told; the count or write-off is never blocked by it.
     */
    public static function loseFrom(int $variantId, int $locationId, float $qty, string $why, ?Request $request = null): void
    {
        $short = round($qty - max(0.0, Stock::available($variantId, $locationId)), 3);
        if ($short <= 0.0005) return;
        $trial = Database::fetch('SELECT id, qty FROM trial_stock WHERE location_id = ? AND variant_id = ? AND qty > 0 FOR UPDATE', [$locationId, $variantId]);
        if ($trial) {
            $take = min($short, (float)$trial['qty']);
            Stock::reserve($variantId, $locationId, -$take);
            Database::execute('UPDATE trial_stock SET qty = qty - ? WHERE id = ?', [$take, (int)$trial['id']]);
            $short = round($short - $take, 3);
        }
        if ($short > 0.0005) $short = round($short - LogoStock::release($variantId, $locationId, $short), 3);
        foreach (Database::fetchAll("SELECT sl.id, sl.so_id, sl.reserved_qty, so.so_no FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id WHERE sl.variant_id = ? AND so.fulfil_location_id = ? AND sl.reserved_qty > 0
            AND so.status IN ('confirmed','to_produce','ready','part_dispatched') ORDER BY so.required_date DESC, so.id DESC FOR UPDATE", [$variantId, $locationId]) as $r) {
            if ($short <= 0.0005) break;
            $take = min($short, (float)$r['reserved_qty']);
            Stock::reserve($variantId, $locationId, -$take);
            Database::execute('UPDATE sales_order_lines SET reserved_qty = reserved_qty - ? WHERE id = ?', [$take, (int)$r['id']]);
            Database::insert('reservation_log', ['so_id' => (int)$r['so_id'], 'so_line_id' => (int)$r['id'], 'variant_id' => $variantId, 'location_id' => $locationId, 'qty' => -$take, 'event' => 'expired',
                'reason' => mb_substr(ucfirst($why), 0, 200), 'user_id' => $request ? (int)$request->user['user_id'] : null]);
            Database::insert('sync_issues', ['source' => 'sales', 'issue_type' => 'reservation', 'ref_type' => 'sales_order', 'ref_id' => (int)$r['so_id'], 'location_id' => $locationId, 'status' => 'open',
                'details' => $r['so_no'] . ' lost ' . Stock::fmt($take) . ' of ' . Stock::variant($variantId)['label'] . " that was kept for it ($why). Find another piece or tell the customer."]);
            SalesOrderService::refresh((int)$r['so_id']);
            $short = round($short - $take, 3);
        }
    }

    /** Release reservations older than the setting; returns the lines released. Run inside a transaction. */
    public static function releaseExpired(?Request $request = null): array
    {
        $days = (int)Settings::num('reservation_expiry_days', 0);
        if ($days <= 0) return [];
        $rows = Database::fetchAll(
            "SELECT sl.id, sl.so_id, sl.variant_id, sl.reserved_qty, so.fulfil_location_id, so.so_no FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id
              WHERE sl.reserved_qty > 0 AND sl.reserved_at IS NOT NULL AND sl.reserved_at < NOW() - INTERVAL ? DAY
                AND so.status NOT IN ('dispatched','delivered','cancelled','draft') ORDER BY sl.id FOR UPDATE", [$days]);
        $out = [];
        foreach ($rows as $r) {
            Stock::reserve((int)$r['variant_id'], (int)$r['fulfil_location_id'], -(float)$r['reserved_qty']);
            Database::execute('UPDATE sales_order_lines SET reserved_qty = 0, reserved_at = NULL WHERE id = ?', [(int)$r['id']]);
            Database::insert('reservation_log', ['so_id' => (int)$r['so_id'], 'so_line_id' => (int)$r['id'], 'variant_id' => (int)$r['variant_id'], 'location_id' => (int)$r['fulfil_location_id'],
                'qty' => -(float)$r['reserved_qty'], 'event' => 'expired', 'reason' => "Not delivered within $days days", 'user_id' => $request ? (int)$request->user['user_id'] : null]);
            SalesOrderService::refresh((int)$r['so_id']);
            $out[] = ['so_no' => $r['so_no'], 'so_line_id' => (int)$r['id'], 'qty' => (float)$r['reserved_qty']];
        }
        // What was freed goes to the orders waiting for it, by priority.
        $seen = [];
        foreach ($rows as $r) {
            $k = $r['variant_id'] . ':' . $r['fulfil_location_id'];
            if (isset($seen[$k])) continue;
            $seen[$k] = true;
            self::allocate((int)$r['variant_id'], (int)$r['fulfil_location_id'], $request, array_map('intval', array_column($rows, 'so_id')));
        }
        return $out;
    }

    /**
     * Free stock of a variant at a location to the orders waiting for it, by the priority setting (D6).
     * $skip: orders not to give it back to in this run (an expiry does not re-reserve for the same order at once).
     */
    public static function allocate(int $variantId, int $locationId, ?Request $request = null, array $skip = [], ?int $userId = null): array
    {
        $order = Settings::get('reservation_priority', 'required_date') === 'order_date' ? 'so.order_date, so.id' : 'so.required_date, so.order_date, so.id';
        $lines = Database::fetchAll(
            "SELECT sl.id, sl.so_id, sl.qty, sl.reserved_qty, sl.dispatched_qty, sl.fit_type FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id
              WHERE sl.variant_id = ? AND so.fulfil_location_id = ? AND so.status IN ('confirmed','to_produce','ready','part_dispatched')
                AND sl.qty - sl.reserved_qty - sl.dispatched_qty > 0 ORDER BY $order, sl.id FOR UPDATE", [$variantId, $locationId]);
        if (!$lines) return [];
        Database::fetchAll('SELECT on_hand FROM stock_balances WHERE variant_id = ? AND location_id = ? FOR UPDATE', [$variantId, $locationId]);
        $v = Stock::variant($variantId);
        $done = [];
        foreach ($lines as $l) {
            if (in_array((int)$l['so_id'], $skip, true)) continue;
            $free = Stock::available($variantId, $locationId);
            if ($free <= 0) break;
            $open = (float)$l['qty'] - (float)$l['dispatched_qty'];
            // A made-to-measure line takes only the pieces made for it, never a standard one off the shelf.
            if ($l['fit_type'] === 'custom') $open = min($open, SalesOrderService::fitPackable($l));
            $take = min(round($open - (float)$l['reserved_qty'], 3), $free);
            if ($v['uom'] !== 'm') $take = floor($take);
            if ($take <= 0) continue;
            Stock::reserve($variantId, $locationId, $take);
            Database::execute('UPDATE sales_order_lines SET reserved_qty = reserved_qty + ?, reserved_at = NOW() WHERE id = ?', [$take, (int)$l['id']]);
            Database::insert('reservation_log', ['so_id' => (int)$l['so_id'], 'so_line_id' => (int)$l['id'], 'variant_id' => $variantId, 'location_id' => $locationId,
                'qty' => $take, 'event' => 'allocated', 'reason' => 'Free stock by priority', 'user_id' => $request ? (int)$request->user['user_id'] : $userId]);
            SalesOrderService::refresh((int)$l['so_id']);
            $done[] = ['so_id' => (int)$l['so_id'], 'qty' => $take];
        }
        return $done;
    }
}
