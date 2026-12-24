<?php
declare(strict_types=1);

/**
 * Inventory reports (group "stock"): stock summary, stock valuation, ABC analysis, dead stock, the material issue register
 * and the stock-count variance. Loaded by ReportController::catalog(); contract in backend/reports/README.md.
 * Values are at the weighted-average cost of the end of the period (services/Valuation); a SKU with no cost shows no
 * cost and counts as 0.
 */

/** Per-unit totals ({m: 120, pc: 340}); metres and pieces are never added together. */
$byUnit = static function (array $rows, string $col): array {
    $out = [];
    foreach ($rows as $x) {
        $u = (string)($x['uom'] ?? '');
        $out[$u] = round(($out[$u] ?? 0) + (float)($x[$col] ?? 0), 3);
    }
    return $out;
};

/** Locations the report may read: the filter, else everything the user may see (null = all). */
$locations = static function (array $f): ?array {
    if ($f['location_ids']) return $f['location_ids'];
    return $f['restricted'] ? [] : null;
};

/** variant id => true for the SKUs that pass the shared item filters (null = no item filter). */
$allowedVariants = static function (array $f): ?array {
    if (!$f['item_id'] && !$f['category'] && !$f['school_id']) return null;
    $p = [];
    $sql = 'SELECT v.id FROM item_variants v JOIN items it ON it.id = v.item_id WHERE 1 = 1' . ReportController::item($f, 'it', $p);
    return array_fill_keys(array_map(fn($r) => (int)$r['id'], Database::fetchAll($sql, $p)), true);
};

/** Outward movements that are the stock being used up or sold (not moves between our own places). */
$consumption = "'pos_sale','dispatch','wo_consume','cut_consume','material_issue'";

return [
    'stock_summary' => ['stock', 'Stock summary', 'Opening, in, out, closing (on hand + preparation) and in-transit quantity and value per SKU for the period (valued at the average cost at the period end)', 'stock.valuation',
        function (Request $r, array $f) use ($byUnit): array {
            $from = $f['from'] . ' 00:00:00';
            $perLocation = $f['group_by'] === 'location';
            $p = [$from, $from, $from, $f['to'] . ' 23:59:59'];
            $groupCols = $perLocation ? 'm.variant_id, m.location_id' : 'm.variant_id';
            $rows = Database::fetchAll(
                "SELECT m.variant_id, " . ($perLocation ? 'm.location_id, l.name AS location,' : "'' AS location,") . " v.variant_sku AS sku, " . Stock::LABEL_SQL . " AS item, i.uom,
                        SUM(IF(m.bucket IN ('on_hand','preparation') AND m.moved_at < ?, m.qty, 0)) AS opening_qty,
                        SUM(IF(m.bucket IN ('on_hand','preparation') AND m.moved_at >= ? AND m.qty > 0 AND m.movement_type <> 'prep_complete', m.qty, 0)) AS in_qty,
                        -SUM(IF(m.bucket IN ('on_hand','preparation') AND m.moved_at >= ? AND m.qty < 0 AND m.movement_type <> 'prep_complete', m.qty, 0)) AS out_qty,
                        SUM(IF(m.bucket = 'in_transit', m.qty, 0)) AS in_transit_qty
                   FROM stock_movements m JOIN item_variants v ON v.id = m.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = m.location_id
                  WHERE i.stock_tracked = 1 AND m.bucket IN ('on_hand','preparation','in_transit') AND m.moved_at <= ?" . ReportController::loc($f, 'm.location_id', $p) . ReportController::item($f, 'i', $p) . "
                  GROUP BY $groupCols, v.variant_sku, i.name, v.size, v.colour, v.tier, i.uom" . ($perLocation ? ', l.name' : '') . '
                  HAVING opening_qty <> 0 OR in_qty <> 0 OR out_qty <> 0 OR in_transit_qty <> 0 ORDER BY item', $p);
            $costs = Valuation::costs(array_values(array_unique(array_map(fn($x) => (int)$x['variant_id'], $rows))), $f['to']);
            $tot = ['opening_value' => 0.0, 'in_value' => 0.0, 'out_value' => 0.0, 'closing_value' => 0.0, 'in_transit_value' => 0.0];
            foreach ($rows as &$x) {
                $vid = (int)$x['variant_id'];
                $c = $costs[$vid] ?? null;
                $x['closing_qty'] = round((float)$x['opening_qty'] + (float)$x['in_qty'] - (float)$x['out_qty'], 3);
                $x['in_transit_qty'] = round((float)$x['in_transit_qty'], 3);
                $x['cost'] = $c;
                foreach (['opening' => 'opening_qty', 'in' => 'in_qty', 'out' => 'out_qty', 'closing' => 'closing_qty', 'in_transit' => 'in_transit_qty'] as $k => $q) {
                    $x[$k . '_value'] = $c === null ? 0.0 : round((float)$x[$q] * $c, 2);
                    $tot[$k . '_value'] += $x[$k . '_value'];
                }
                $x['_open'] = $perLocation
                    ? '/inventory/stock?location_id=' . (int)$x['location_id'] . '&open=' . $vid . ':' . (int)$x['location_id']
                    : '/inventory/stock?q=' . urlencode((string)$x['sku']);
                unset($x['variant_id'], $x['location_id']);
            }
            unset($x);
            $cols = [ReportController::col('sku', 'SKU'), ReportController::col('item', 'Item')];
            if ($perLocation) $cols[] = ReportController::col('location', 'Location');
            array_push($cols, ReportController::col('uom', 'Unit'), ReportController::col('opening_qty', 'Opening', 'qty'), ReportController::col('in_qty', 'In', 'qty'), ReportController::col('out_qty', 'Out', 'qty'),
                ReportController::col('closing_qty', 'Closing', 'qty'), ReportController::col('in_transit_qty', 'In transit', 'qty'), ReportController::col('cost', 'Avg cost', 'money'), ReportController::col('opening_value', 'Opening value', 'money'),
                ReportController::col('in_value', 'In value', 'money'), ReportController::col('out_value', 'Out value', 'money'), ReportController::col('closing_value', 'Closing value', 'money'),
                ReportController::col('in_transit_value', 'In-transit value', 'money'));
            return ReportController::out($cols, $rows, array_map(fn($v) => round($v, 2), $tot) + ['closing_by_unit' => $byUnit($rows, 'closing_qty'), 'no_cost_skus' => count(array_filter($rows, fn($x) => $x['cost'] === null))]);
        }, 'period'],

    'stock_valuation' => ['stock', 'Stock valuation', 'Stock on hand, in preparation and in transit at weighted-average cost, per SKU and location, as on the end date', 'stock.valuation',
        function (Request $r, array $f) use ($locations, $allowedVariants): array {
            $asOf = $f['to'] >= date('Y-m-d') ? null : $f['to'];
            $locIds = $locations($f);
            $snap = Valuation::snapshot($asOf, $locIds);
            $allowed = $allowedVariants($f);
            $vids = array_values(array_unique(array_column($snap, 'variant_id')));
            $names = [];
            if ($vids) foreach (Database::fetchAll('SELECT v.id, v.variant_sku, i.uom, ' . Stock::LABEL_SQL . ' AS label FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id IN (' . Database::placeholders($vids) . ')', $vids) as $n) $names[(int)$n['id']] = $n;
            $locNames = array_column(Database::fetchAll('SELECT id, name FROM locations'), 'name', 'id');
            $rows = [];
            foreach ($snap as $s) {
                if ($allowed !== null && !isset($allowed[$s['variant_id']])) continue;
                $n = $names[$s['variant_id']] ?? null;
                if (!$n) continue;
                $rows[] = ['location' => $locNames[$s['location_id']] ?? '', 'sku' => $n['variant_sku'], 'item' => $n['label'], 'uom' => $n['uom'],
                    'on_hand' => $s['on_hand'], 'preparation' => $s['preparation'], 'in_transit' => $s['in_transit'],
                    'qty' => $s['qty'], 'cost' => $s['cost'], 'value' => $s['value'], 'note' => $s['cost'] === null ? 'No cost' : '',
                    '_open' => '/inventory/stock?location_id=' . (int)$s['location_id'] . '&open=' . (int)$s['variant_id'] . ':' . (int)$s['location_id']];
            }
            usort($rows, fn($a, $b) => $b['value'] <=> $a['value']);
            return ReportController::out([ReportController::col('location', 'Location'), ReportController::col('sku', 'SKU'), ReportController::col('item', 'Item'), ReportController::col('uom', 'Unit'),
                ReportController::col('on_hand', 'On hand', 'qty'), ReportController::col('preparation', 'Preparation', 'qty'), ReportController::col('in_transit', 'In transit', 'qty'), ReportController::col('cost', 'Avg cost', 'money'),
                ReportController::col('value', 'Value', 'money'), ReportController::col('note', '')], $rows,
                ['value' => round(array_sum(array_column($rows, 'value')), 2), 'no_cost_skus' => count(array_filter($rows, fn($x) => $x['cost'] === null)), 'as_of' => $asOf ?? date('Y-m-d')]);
        }, 'balance'],

    'abc_analysis' => ['stock', 'ABC analysis', 'SKUs ranked by the value used up in the period (sold, cut, consumed, issued): A = first 80 %, B = next 15 %, C = the rest', 'stock.valuation',
        function (Request $r, array $f) use ($consumption): array {
            $p = [$f['from'] . ' 00:00:00', $f['to'] . ' 23:59:59'];
            $rows = Database::fetchAll(
                "SELECT m.variant_id, v.variant_sku AS sku, " . Stock::LABEL_SQL . " AS item, i.uom, -SUM(m.qty) AS qty
                   FROM stock_movements m JOIN item_variants v ON v.id = m.variant_id JOIN items i ON i.id = v.item_id
                  WHERE m.bucket = 'on_hand' AND m.qty < 0 AND m.movement_type IN ($consumption) AND m.moved_at BETWEEN ? AND ?"
                  . ReportController::loc($f, 'm.location_id', $p) . ReportController::item($f, 'i', $p) . '
                  GROUP BY m.variant_id, v.variant_sku, i.name, v.size, v.colour, v.tier, i.uom', $p);
            $costs = Valuation::costs(array_map(fn($x) => (int)$x['variant_id'], $rows), $f['to']);
            $total = 0.0;
            foreach ($rows as &$x) {
                $x['cost'] = $costs[(int)$x['variant_id']] ?? null;
                $x['value'] = $x['cost'] === null ? 0.0 : round((float)$x['qty'] * $x['cost'], 2);
                $total += $x['value'];
            }
            unset($x);
            usort($rows, fn($a, $b) => $b['value'] <=> $a['value'] ?: strcmp($a['item'], $b['item']));
            $cum = 0.0;
            $classes = ['A' => 0, 'B' => 0, 'C' => 0];
            foreach ($rows as $i => &$x) {
                $before = $total > 0 ? $cum / $total * 100 : 100;
                $cum += $x['value'];
                $x['rank'] = $i + 1;
                $x['share'] = $total > 0 ? round($x['value'] / $total * 100, 2) : 0.0;
                $x['cum_share'] = $total > 0 ? round($cum / $total * 100, 2) : 0.0;
                $x['class'] = $before < 80 ? 'A' : ($before < 95 ? 'B' : 'C');
                $classes[$x['class']]++;
                $x['_open'] = '/inventory/stock?q=' . urlencode((string)$x['sku']);
                unset($x['variant_id']);
            }
            unset($x);
            return ReportController::out([ReportController::col('rank', '#', 'number'), ReportController::col('sku', 'SKU'), ReportController::col('item', 'Item'), ReportController::col('uom', 'Unit'),
                ReportController::col('qty', 'Qty used', 'qty'), ReportController::col('cost', 'Avg cost', 'money'), ReportController::col('value', 'Value used', 'money'),
                ReportController::col('share', 'Share %', 'pct'), ReportController::col('cum_share', 'Cumulative %', 'pct'), ReportController::col('class', 'Class')], $rows,
                ['value' => round($total, 2), 'class_a' => $classes['A'], 'class_b' => $classes['B'], 'class_c' => $classes['C']]);
        }, 'period'],

    'dead_stock' => ['stock', 'Dead stock', 'Stock on hand with nothing sold, used or issued for the last N days (add days=N, default 90), with its value', 'stock.valuation',
        function (Request $r, array $f) use ($byUnit): array {
            $days = max(1, min(3650, (int)$r->query('days', 90)));
            $cut = date('Y-m-d 00:00:00', strtotime("-$days days"));
            $outward = "'pos_sale','dispatch','wo_issue','wo_consume','cut_consume','material_issue','supplier_return','write_off','wo_scrap'";
            $p = [];
            $lw = ReportController::loc($f, 'b.location_id', $p);
            $rows = Database::fetchAll(
                "SELECT b.variant_id, b.location_id, l.name AS location, v.variant_sku AS sku, " . Stock::LABEL_SQL . " AS item, i.uom, SUM(b.on_hand) AS on_hand,
                        (SELECT MAX(m.moved_at) FROM stock_movements m WHERE m.variant_id = b.variant_id AND m.location_id = b.location_id AND m.bucket = 'on_hand' AND m.qty < 0 AND m.movement_type IN ($outward)) AS last_out,
                        (SELECT MAX(m.moved_at) FROM stock_movements m WHERE m.variant_id = b.variant_id AND m.location_id = b.location_id AND m.bucket = 'on_hand' AND m.qty > 0) AS last_in
                   FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = b.location_id
                  WHERE i.stock_tracked = 1 AND l.type <> 'unit'$lw" . ReportController::item($f, 'i', $p) . '
                  GROUP BY b.variant_id, b.location_id, l.name, v.variant_sku, i.name, v.size, v.colour, v.tier, i.uom HAVING SUM(b.on_hand) > 0', $p);
            $costs = Valuation::costs(array_values(array_unique(array_map(fn($x) => (int)$x['variant_id'], $rows))));
            $out = [];
            foreach ($rows as $x) {
                $last = $x['last_out'] ?? null;
                // Never used: counted from the day it last arrived.
                $since = $last ?: (isset($x['last_in']) ? Stock::cameOn((int)$x['variant_id'], (string)$x['last_in']) : null);
                if ($since !== null && $since >= $cut) continue;
                $c = $costs[(int)$x['variant_id']] ?? null;
                $d = $since === null ? null : (int)floor((time() - strtotime($since)) / 86400);
                $out[] = ['location' => $x['location'], 'sku' => $x['sku'], 'item' => $x['item'], 'uom' => $x['uom'], 'on_hand' => (float)$x['on_hand'], 'last_out' => $last ? substr($last, 0, 10) : null,
                    'days' => $d, 'cost' => $c, 'value' => $c === null ? 0.0 : round((float)$x['on_hand'] * $c, 2), 'note' => $last ? '' : 'Never used',
                    '_open' => '/inventory/stock?location_id=' . (int)$x['location_id'] . '&open=' . (int)$x['variant_id'] . ':' . (int)$x['location_id']];
            }
            usort($out, fn($a, $b) => $b['value'] <=> $a['value'] ?: ($b['days'] ?? 0) <=> ($a['days'] ?? 0));
            return ReportController::out([ReportController::col('location', 'Location'), ReportController::col('sku', 'SKU'), ReportController::col('item', 'Item'), ReportController::col('uom', 'Unit'),
                ReportController::col('on_hand', 'On hand', 'qty'), ReportController::col('last_out', 'Last used', 'date'), ReportController::col('days', 'Days idle', 'number'),
                ReportController::col('cost', 'Avg cost', 'money'), ReportController::col('value', 'Value', 'money'), ReportController::col('note', '')], $out,
                ['value' => round(array_sum(array_column($out, 'value')), 2), 'days' => $days, 'skus' => count($out), 'by_unit' => $byUnit($out, 'on_hand')]);
        }, 'balance'],

    'material_issue_register' => ['stock', 'Material issue register', 'Consumables issued in the period: slip, place, purpose, items and value', 'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $rows = Database::fetchAll(
                "SELECT m.id AS issue_id, m.issue_no, m.issue_date, l.name AS location, m.purpose, rc.label AS reason, m.issued_to, v.variant_sku AS sku, " . Stock::LABEL_SQL . " AS item, i.uom, x.qty, x.unit_cost AS cost, x.value, m.status, u.name AS issued_by
                   FROM material_issues m JOIN material_issue_lines x ON x.issue_id = m.id JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id
                   JOIN locations l ON l.id = m.location_id LEFT JOIN users u ON u.user_id = m.created_by LEFT JOIN stock_reason_codes rc ON rc.code = m.reason_code
                  WHERE m.issue_date BETWEEN ? AND ?" . ReportController::loc($f, 'm.location_id', $p) . ReportController::item($f, 'i', $p) . ' ORDER BY m.issue_date DESC, m.id DESC, x.id', $p);
            foreach ($rows as &$x) {
                $x['_open'] = '/inventory/stock?tab=issues&open=' . (int)$x['issue_id'];
                unset($x['issue_id']);
            }
            unset($x);
            $live = array_filter($rows, fn($x) => $x['status'] === 'posted');
            return ReportController::out([ReportController::col('issue_no', 'Slip'), ReportController::col('issue_date', 'Date', 'date'), ReportController::col('location', 'Location'),
                ReportController::col('purpose', 'Purpose'), ReportController::col('reason', 'Reason'), ReportController::col('issued_to', 'Issued to'), ReportController::col('sku', 'SKU'),
                ReportController::col('item', 'Item'), ReportController::col('uom', 'Unit'), ReportController::col('qty', 'Qty', 'qty'), ReportController::col('cost', 'Avg cost', 'money'),
                ReportController::col('value', 'Value', 'money'), ReportController::col('status', 'Status'), ReportController::col('issued_by', 'By')], $rows,
                ['value' => round(array_sum(array_map(fn($x) => (float)$x['value'], $live)), 2)]);
        }, 'period'],

    'count_variance' => ['stock', 'Stock count variance', 'Differences found by stock counts in the period: book vs counted, in quantity and value', 'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'] . ' 00:00:00', $f['to'] . ' 23:59:59'];
            $rows = Database::fetchAll(
                "SELECT c.id AS count_id, c.count_no, DATE(COALESCE(c.posted_at, c.created_at)) AS day, loc.name AS location, c.status, v.variant_sku AS sku, " . Stock::LABEL_SQL . " AS item, i.uom, l.lot_no AS lot,
                        l.book_qty_at_count AS book_qty, l.counted_qty, l.variance, l.unit_cost AS cost, l.variance_value AS value, IF(l.recount = 1, 'Yes', '') AS recounted
                   FROM stock_count_lines l JOIN stock_counts c ON c.id = l.count_id JOIN locations loc ON loc.id = c.location_id
                   JOIN item_variants v ON v.id = l.variant_id JOIN items i ON i.id = v.item_id
                  WHERE l.counted_qty IS NOT NULL AND l.variance <> 0 AND c.status IN ('in_review','pending_approval','posted') AND COALESCE(c.posted_at, c.created_at) BETWEEN ? AND ?"
                  . ReportController::loc($f, 'c.location_id', $p) . ReportController::item($f, 'i', $p) . ' ORDER BY ABS(l.variance_value) DESC, c.id DESC', $p);
            $short = 0.0;
            $excess = 0.0;
            foreach ($rows as &$x) {
                if ((float)$x['value'] < 0) $short += (float)$x['value'];
                else $excess += (float)$x['value'];
                $x['_open'] = '/inventory/counts?open=' . (int)$x['count_id'];
                unset($x['count_id']);
            }
            unset($x);
            return ReportController::out([ReportController::col('count_no', 'Count'), ReportController::col('day', 'Date', 'date'), ReportController::col('location', 'Location'), ReportController::col('status', 'Status'),
                ReportController::col('sku', 'SKU'), ReportController::col('item', 'Item'), ReportController::col('uom', 'Unit'), ReportController::col('lot', 'Lot'), ReportController::col('book_qty', 'Book', 'qty'),
                ReportController::col('counted_qty', 'Counted', 'qty'), ReportController::col('variance', 'Difference', 'qty'), ReportController::col('cost', 'Avg cost', 'money'),
                ReportController::col('value', 'Value', 'money'), ReportController::col('recounted', 'Recounted')], $rows,
                ['short_value' => round($short, 2), 'excess_value' => round($excess, 2), 'net_value' => round($short + $excess, 2)]);
        }, 'period'],

    // GA2-32: Fabric Roll Stock & Remnants Ageing Report
    'fabric_roll_ageing' => ['stock', 'Fabric roll stock & remnants ageing', 'Active fabric rolls by fabric, shade, width, mill lot and location, with metres left, age and short-remnant flag', 'reports.view',
        function (Request $r, array $f): array {
            $minDays = $f['days'] ?? 0;
            $p = [];
            $rows = Database::fetchAll(
                "SELECT fr.id AS roll_id, fr.roll_no, fr.barcode, l.name AS location, v.variant_sku AS sku, i.name AS fabric,
                        fr.shade, fr.width_in, fr.supplier_lot, fr.metres_received, b.on_hand AS metres_left,
                        DATEDIFF(CURDATE(), DATE(fr.created_at)) AS age_days
                   FROM fabric_rolls fr
                   JOIN stock_balances b ON b.variant_id = fr.variant_id AND b.lot_no = fr.lot_no AND b.on_hand > 0.0004
                   JOIN locations l ON l.id = b.location_id
                   JOIN item_variants v ON v.id = fr.variant_id
                   JOIN items i ON i.id = v.item_id
                  WHERE fr.status = 'in_stock'" . ReportController::loc($f, 'b.location_id', $p) . ReportController::item($f, 'i', $p) . '
                  ORDER BY age_days DESC, fr.roll_no',
                $p
            );
            $out = [];
            $remnants = 0;
            foreach ($rows as $x) {
                $age = (int)$x['age_days'];
                if ($minDays > 0 && $age < $minDays) continue;
                $left = round((float)$x['metres_left'], 3);
                $isRemnant = $left < 5.0;
                if ($isRemnant) $remnants++;
                $out[] = [
                    'roll_no' => $x['roll_no'], 'barcode' => $x['barcode'], 'location' => $x['location'],
                    'sku' => $x['sku'], 'fabric' => $x['fabric'], 'shade' => $x['shade'],
                    'width_in' => $x['width_in'] !== null ? (float)$x['width_in'] : null, 'supplier_lot' => $x['supplier_lot'],
                    'metres_received' => round((float)$x['metres_received'], 3), 'metres_left' => $left,
                    'age_days' => $age, 'remnant' => $isRemnant ? 'Short remnant (<5 m)' : '',
                    '_open' => '/inventory/stock?tab=rolls&q=' . urlencode((string)$x['roll_no']),
                ];
            }
            return ReportController::out([
                ReportController::col('roll_no', 'Roll no.'), ReportController::col('barcode', 'Barcode'), ReportController::col('location', 'Location'),
                ReportController::col('sku', 'SKU'), ReportController::col('fabric', 'Fabric'), ReportController::col('shade', 'Shade'),
                ReportController::col('width_in', 'Width (in)', 'number'), ReportController::col('supplier_lot', 'Mill lot'),
                ReportController::col('metres_received', 'Received (m)', 'qty'), ReportController::col('metres_left', 'Left (m)', 'qty'),
                ReportController::col('age_days', 'Age (days)', 'number'), ReportController::col('remnant', 'Remnant'),
            ], $out, ['rolls' => count($out), 'metres_left' => round(array_sum(array_column($out, 'metres_left')), 3), 'short_remnants' => $remnants]);
        }, 'balance'],

    // GA2-32: Exportable Size-Curve Stock Matrix Report
    'size_curve_matrix' => ['stock', 'Size-curve stock matrix', 'Available stock (on hand less reserved) pivoted by school, garment and size across selected locations', 'reports.view',
        function (Request $r, array $f) use ($byUnit): array {
            $p = [];
            $raw = Database::fetchAll(
                "SELECT i.id AS item_id, i.sku, COALESCE(sc.name, 'General') AS school, i.name AS item, i.uom,
                        COALESCE(NULLIF(v.size, ''), 'Std') AS size, v.sort_order,
                        SUM(b.on_hand - b.reserved) AS avail
                   FROM stock_balances b
                   JOIN item_variants v ON v.id = b.variant_id
                   JOIN items i ON i.id = v.item_id
                   JOIN locations l ON l.id = b.location_id
                   LEFT JOIN schools sc ON sc.id = i.school_id
                  WHERE i.stock_tracked = 1 AND l.type <> 'unit'" . ReportController::loc($f, 'b.location_id', $p) . ReportController::item($f, 'i', $p) . "
                  GROUP BY i.id, i.sku, sc.name, i.name, i.uom, v.size, v.sort_order
                  HAVING avail <> 0
                  ORDER BY school, i.name, v.sort_order, size",
                $p
            );
            $sizes = [];
            $grouped = [];
            foreach ($raw as $x) {
                $sz = (string)$x['size'];
                if (!isset($sizes[$sz]) || (int)$x['sort_order'] < $sizes[$sz]) {
                    $sizes[$sz] = (int)$x['sort_order'];
                }
                $k = (int)$x['item_id'];
                $grouped[$k] ??= ['school' => $x['school'], 'sku' => $x['sku'], 'item' => $x['item'], 'uom' => $x['uom'], 'total' => 0.0, '_open' => '/inventory/stock?q=' . urlencode((string)$x['sku'])];
                $szKey = 'sz_' . preg_replace('/[^A-Za-z0-9_]/', '_', $sz);
                $grouped[$k][$szKey] = round(($grouped[$k][$szKey] ?? 0.0) + (float)$x['avail'], 3);
                $grouped[$k]['total'] = round($grouped[$k]['total'] + (float)$x['avail'], 3);
            }
            asort($sizes);
            $sizeCols = [];
            $sizeMap = [];
            foreach (array_keys($sizes) as $sz) {
                $szStr = (string)$sz;
                $szKey = 'sz_' . preg_replace('/[^A-Za-z0-9_]/', '_', $szStr);
                $sizeMap[$szKey] = $szStr;
                $sizeCols[] = ReportController::col($szKey, $szStr, 'qty');
            }
            $rows = [];
            foreach ($grouped as $g) {
                foreach ($sizeMap as $szKey => $_) {
                    if (!isset($g[$szKey])) $g[$szKey] = 0.0;
                }
                $rows[] = $g;
            }
            $cols = array_merge(
                [ReportController::col('school', 'School'), ReportController::col('sku', 'Item code'), ReportController::col('item', 'Item'), ReportController::col('uom', 'Unit')],
                $sizeCols,
                [ReportController::col('total', 'Total', 'qty')]
            );
            return ReportController::out($cols, $rows, ['items' => count($rows), 'by_unit' => $byUnit($rows, 'total')]);
        }, 'balance'],

    // GA2-32: Piece Barcode vs Ledger Reconciliation Report
    'piece_barcode_reconciliation' => ['stock', 'Piece barcode vs ledger reconciliation', 'Compares active in-stock piece barcodes against stock ledger on-hand balance per SKU and location to detect drift', 'reports.view',
        function (Request $r, array $f): array {
            $p = [];
            $locW = ReportController::loc($f, 'b.location_id', $p);
            $itemW = ReportController::item($f, 'i', $p);
            $ledger = Database::fetchAll(
                "SELECT b.location_id, b.variant_id, l.name AS location, v.variant_sku AS sku, i.name AS item, v.size,
                        SUM(b.on_hand) AS ledger_on_hand
                   FROM stock_balances b
                   JOIN item_variants v ON v.id = b.variant_id
                   JOIN items i ON i.id = v.item_id
                   JOIN locations l ON l.id = b.location_id
                  WHERE i.barcode_per_piece = 1 AND i.stock_tracked = 1$locW$itemW
                  GROUP BY b.location_id, b.variant_id, l.name, v.variant_sku, i.name, v.size
                  HAVING SUM(b.on_hand) <> 0",
                $p
            );
            $p2 = [];
            $locW2 = ReportController::loc($f, 'pb.location_id', $p2);
            $itemW2 = ReportController::item($f, 'i', $p2);
            $barcodes = Database::fetchAll(
                "SELECT pb.location_id, pb.variant_id, l.name AS location, v.variant_sku AS sku, i.name AS item, v.size,
                        COUNT(*) AS barcodes_in_stock
                   FROM piece_barcodes pb
                   JOIN item_variants v ON v.id = pb.variant_id
                   JOIN items i ON i.id = v.item_id
                   JOIN locations l ON l.id = pb.location_id
                  WHERE pb.status = 'in_stock'$locW2$itemW2
                  GROUP BY pb.location_id, pb.variant_id, l.name, v.variant_sku, i.name, v.size",
                $p2
            );
            $map = [];
            foreach ($ledger as $x) {
                $k = (int)$x['location_id'] . ':' . (int)$x['variant_id'];
                $map[$k] = [
                    'location_id' => (int)$x['location_id'], 'variant_id' => (int)$x['variant_id'],
                    'location' => $x['location'], 'sku' => $x['sku'], 'item' => $x['item'], 'size' => $x['size'],
                    'ledger_on_hand' => round((float)$x['ledger_on_hand'], 3), 'barcodes_in_stock' => 0,
                ];
            }
            foreach ($barcodes as $x) {
                $k = (int)$x['location_id'] . ':' . (int)$x['variant_id'];
                $map[$k] ??= [
                    'location_id' => (int)$x['location_id'], 'variant_id' => (int)$x['variant_id'],
                    'location' => $x['location'], 'sku' => $x['sku'], 'item' => $x['item'], 'size' => $x['size'],
                    'ledger_on_hand' => 0.0, 'barcodes_in_stock' => 0,
                ];
                $map[$k]['barcodes_in_stock'] = (int)$x['barcodes_in_stock'];
            }
            $rows = [];
            $drifts = 0;
            foreach ($map as $x) {
                $drift = round($x['barcodes_in_stock'] - $x['ledger_on_hand'], 3);
                $hasDrift = abs($drift) > 0.0004;
                if ($hasDrift) $drifts++;
                $rows[] = [
                    'location' => $x['location'], 'sku' => $x['sku'], 'item' => $x['item'], 'size' => $x['size'],
                    'ledger_on_hand' => $x['ledger_on_hand'], 'barcodes_in_stock' => $x['barcodes_in_stock'],
                    'drift' => $drift, 'status' => $hasDrift ? 'Drift' : 'Match',
                    '_open' => '/inventory/stock?location_id=' . $x['location_id'] . '&open=' . $x['variant_id'] . ':' . $x['location_id'],
                ];
            }
            usort($rows, fn($a, $b) => abs($b['drift']) <=> abs($a['drift']) ?: strcmp($a['location'], $b['location']) ?: strcmp($a['sku'], $b['sku']));
            return ReportController::out([
                ReportController::col('location', 'Location'), ReportController::col('sku', 'SKU'), ReportController::col('item', 'Item'), ReportController::col('size', 'Size'),
                ReportController::col('ledger_on_hand', 'Ledger on hand', 'qty'), ReportController::col('barcodes_in_stock', 'Barcodes in stock', 'number'),
                ReportController::col('drift', 'Drift (barcodes − ledger)', 'qty'), ReportController::col('status', 'Status'),
            ], $rows, [
                'skus' => count($rows), 'drift_skus' => $drifts,
                'ledger_on_hand' => round(array_sum(array_column($rows, 'ledger_on_hand')), 3),
                'barcodes_in_stock' => array_sum(array_map('intval', array_column($rows, 'barcodes_in_stock'))),
            ]);
        }, 'balance'],
];
