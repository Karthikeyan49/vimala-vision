<?php
declare(strict_types=1);

/**
 * Trial pieces: "we keep three sets of each size at a stall only to try on, not for sale". They stay in the place's stock,
 * but are kept back like an order's pieces, so no counter, order or transfer can take them.
 */
final class TrialStockController
{
    // GET /trial-stock?location_id=
    public function index(Request $request): void
    {
        $loc = (int)$request->query('location_id', 0);
        if (!$loc) throw AppException::validation(['location_id' => 'Choose the shop or stall']);
        Scope::assert($request, $loc);
        Response::success(self::at($loc));
    }

    public static function at(int $loc): array
    {
        return Cast::rows(Database::fetchAll(
            'SELECT t.variant_id, t.qty, ' . Stock::LABEL_SQL . " AS label, v.variant_sku AS sku, t.updated_at FROM trial_stock t JOIN item_variants v ON v.id = t.variant_id JOIN items i ON i.id = v.item_id
              WHERE t.location_id = ? AND t.qty > 0 ORDER BY i.name, v.sort_order, v.id", [$loc]), ['qty'], [], ['variant_id']);
    }

    // PUT /trial-stock { location_id, variant_id, qty } — how many pieces of the size are for trials here (0 = none).
    public function set(Request $request): void
    {
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Shop or stall');
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
        $qty = $in->num('qty', true, 0, 1000, 'Trial pieces');
        $in->done();
        Scope::assert($request, $loc);
        $out = Database::transaction(function () use ($request, $loc, $vid, $qty) {
            $place = Stock::location($loc);
            if (!in_array($place['type'], ['shop', 'stall'], true)) throw AppException::validation(['location_id' => 'Trial pieces are kept at a shop or a stall']);
            $v = Stock::variant($vid);
            Stock::assertWholeUnits($v, $qty);
            Database::fetchAll('SELECT id FROM stock_balances WHERE variant_id = ? AND location_id = ? FOR UPDATE', [$vid, $loc]);
            $was = (float)Database::value('SELECT qty FROM trial_stock WHERE location_id = ? AND variant_id = ? FOR UPDATE', [$loc, $vid]);
            $more = round($qty - $was, 3);
            if ($more > 0 && $more > Stock::available($vid, $loc) + 0.0005) {
                throw AppException::businessRule('Only ' . Stock::fmt(max(0, Stock::available($vid, $loc))) . ' free pieces of ' . $v['label'] . ' are at ' . $place['name'] . '.');
            }
            if ($more != 0.0) Stock::reserve($vid, $loc, $more);
            Database::execute('INSERT INTO trial_stock (location_id, variant_id, qty, updated_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE qty = VALUES(qty), updated_by = VALUES(updated_by)', [$loc, $vid, $qty, (int)$request->user['user_id']]);
            if ($more < 0) OrderFlow::allocate($vid, $loc, $request);
            Audit::log($request, 'trial_stock_set', 'locations', $loc, ['qty' => $was], ['variant_id' => $vid, 'qty' => $qty]);
            return self::at($loc);
        });
        Response::success($out, 'Trial pieces saved');
    }

    /** The stall is closing: its trial pieces are ordinary stock again and go back with the rest. */
    public static function releaseAll(int $loc): void
    {
        foreach (Database::fetchAll('SELECT variant_id, qty FROM trial_stock WHERE location_id = ? AND qty > 0 FOR UPDATE', [$loc]) as $t) Stock::reserve((int)$t['variant_id'], $loc, -(float)$t['qty']);
        Database::execute('DELETE FROM trial_stock WHERE location_id = ?', [$loc]);
    }
}
