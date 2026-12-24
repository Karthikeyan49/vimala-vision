<?php
declare(strict_types=1);

/**
 * Stock valuation (IN-b, D-11): the moving weighted-average cost of a SKU and the value of what is on the shelves.
 *
 * The cost of a variant, company-wide, as of a date, is worked out by replaying its ledger in time order
 * across on-hand, in-transit and preparation stock:
 *
 *   - a costed stock-in (goods receipt, opening balance, a piece made here, an adjustment posted with a unit cost)
 *     adds quantity × its cost to the pool and the pool's average becomes (value ÷ quantity);
 *   - landed cost / revaluation amounts are added to the pool on their date, for the part of the batch still on the shelves;
 *   - a return to the supplier (or a cancelled receipt) leaves the pool at the cost it came in at;
 *   - everything else that takes stock out (sales, issues, counts, consumption, loss) leaves at the average and
 *     does not change it; everything else that brings stock in (transfer in, restock, count gain) joins at the average.
 *
 * So a batch that has been sold out no longer sits in the average of a later receipt: once the pool is empty the
 * next costed receipt sets the cost. A pool that is empty at the date keeps its last known cost (information only).
 *
 * Cost of a piece made here, when the movement itself carries none: the SKU's `standard_cost`; if there is none,
 * the actual cost per piece of the Work Card that received it (Costing::workOrderCost) — only when every ledger row of that
 * Work Card is dated on or before the as-of date (else the cost is genuinely unknown for that date). A Work Card
 * whose cost needs the cost of its own output is not valued twice (no circular valuation).
 * A SKU with no costed stock-in at all has no cost (null): the screens show "no cost" and its stock counts as 0 in a total.
 *
 * The costed share of on hand, in transit and preparation contributes to value. Quarantine (rejected, awaiting
 * QC, returned by a customer and not yet checked) and uncosted quantities are disclosed separately. Other modules call:
 *
 *     Valuation::avgCost($variantId, ?'2026-04-30')              // ?float
 *     Valuation::stockValue(?'2026-04-30', ?[locationIds])        // float
 *     Valuation::outputUnitCost($variantId, ?$workOrderId)        // ?float — what a piece made now should carry on its movement
 */
final class Valuation
{
    /** Movement types that put costed stock into the pool (and take it out again when negative). */
    private const POOL_TYPES = ['grn_receipt', 'opening', 'wo_output', 'cut_output', 'pkg_assemble', 'pkg_unpack', 'supplier_return', 'grn_cancel'];
    /** Made here: valued at the standard cost when the movement carries none. */
    private const MADE_TYPES = ['wo_output', 'cut_output', 'pkg_assemble'];
    /** Goods going back to a supplier: costed at the receipt line's rate when the movement carries none. */
    private const RETURN_TYPES = ['supplier_return', 'grn_cancel'];
    private const EPS = 0.0005;
    private const CHUNK = 200;

    /** Work cards whose actual cost is being worked out right now (stops a card from needing its own output's cost). */
    private static array $busy = [];

    /** Moving weighted-average cost of one SKU as of a date (null = today); null when no cost is known. */
    public static function avgCost(int $variantId, ?string $asOf = null): ?float
    {
        return self::costs([$variantId], $asOf)[$variantId] ?? null;
    }

    /** Purchase / opening cost of one specific roll or lot (including its landed-cost share), or null when unpriced. */
    public static function lotUnitCost(int $variantId, string $lotNo): ?float
    {
        $lotNo = trim($lotNo);
        if ($lotNo === '') return null;
        $row = Database::fetch(
            "SELECT SUM(m.qty) AS qty,
                    SUM(m.qty * COALESCE(m.unit_cost, gl.rate)) AS val,
                    SUM(IF(COALESCE(m.unit_cost, gl.rate) IS NOT NULL, m.qty, 0)) AS priced_qty
               FROM stock_movements m
               LEFT JOIN goods_receipt_lines gl ON gl.id = m.source_line_id AND gl.variant_id = m.variant_id
                   AND ((m.movement_type = 'grn_receipt' AND gl.grn_id = m.source_id) OR m.movement_type IN ('grn_cancel', 'supplier_return'))
              WHERE m.variant_id = ? AND m.lot_no = ? AND m.bucket IN ('on_hand', 'preparation', 'in_transit')
                AND ((m.qty > 0 AND m.movement_type IN ('grn_receipt', 'opening', 'cut_output', 'wo_output', 'pkg_assemble', 'pkg_unpack'))
                     OR (m.qty > 0 AND m.movement_type = 'adjustment' AND m.unit_cost IS NOT NULL)
                     OR (m.qty < 0 AND m.movement_type IN ('grn_cancel', 'supplier_return')))",
            [$variantId, $lotNo]
        );
        $priced = (float)($row['priced_qty'] ?? 0);
        if ((float)($row['qty'] ?? 0) > self::EPS && $priced > self::EPS) {
            $rate = (float)$row['val'] / $priced;
            $landed = (float)Database::value(
                "SELECT COALESCE(SUM(CASE WHEN qty_basis > 0 THEN amount / qty_basis ELSE 0 END), 0)
                   FROM stock_cost_adjustments
                  WHERE variant_id = ? AND lot_no = ? AND source_type = 'landed_cost'",
                [$variantId, $lotNo]
            );
            return round(max(0.0, $rate + $landed), 4);
        }
        $fromLot = Database::value(
            "SELECT s.lot_no FROM stock_movements m
               JOIN stock_movements s ON s.source_type = 'fabric_roll' AND s.source_id = m.source_id
                    AND s.variant_id = m.variant_id AND s.qty < 0 AND s.lot_no <> ''
              WHERE m.variant_id = ? AND m.lot_no = ? AND m.source_type = 'fabric_roll' AND m.qty > 0
              ORDER BY m.id LIMIT 1",
            [$variantId, $lotNo]
        );
        return is_string($fromLot) && $fromLot !== '' && $fromLot !== $lotNo ? self::lotUnitCost($variantId, $fromLot) : null;
    }

    /** A rate suitable for loss authorization. Unpriced stock requires separate review. */
    public static function bookUnitCost(int $variantId, ?string $asOf = null): ?float
    {
        $state = self::replay([$variantId], self::endOf($asOf), false)[$variantId] ?? self::emptyState();
        return $state['remaining_uncosted'] > self::EPS ? null : $state['avg'];
    }

    /** Value of all owned stock (on hand + in transit + preparation) as of a date, optionally for some locations only. */
    public static function stockValue(?string $asOf = null, ?array $locationIds = null): float
    {
        if ($locationIds !== null && !$locationIds) return 0.0;
        $total = 0.0;
        foreach (self::snapshot($asOf, $locationIds) as $r) $total += $r['value'];
        return round($total, 2);
    }

    /** Freeze the scoped standard or actual cost so far on the output movement. */
    public static function outputUnitCost(int $variantId, ?int $workOrderId = null): ?float
    {
        $at = date('Y-m-d H:i:s');
        $scope = Database::fetch('SELECT v.standard_cost, v.item_id, v.size, COALESCE(w.school_id, p.school_id, i.school_id) AS school_id, w.pattern_id
            FROM item_variants v JOIN items i ON i.id = v.item_id LEFT JOIN work_orders w ON w.id = ?
            LEFT JOIN patterns p ON p.id = w.pattern_id WHERE v.id = ?', [$workOrderId, $variantId]);
        $std = $scope ? self::standardAtMovement($scope + ['moved_at' => $at]) : null;
        if ($std !== null) return $std;
        if ($workOrderId) {
            $cache = [];
            return self::workCardActualCost($workOrderId, $at, $cache);
        }
        return null;
    }

    /** Post only the change since the previous cost posting. The original output stays in the ledger. */
    public static function finalizeWorkCard(int $woId, int $userId, ?array $cost = null): void
    {
        if (WoRework::reworkPending($woId) > self::EPS) return;
        $cost ??= Costing::workOrderCost($woId);
        if ($cost['good_pcs'] <= 0 || $cost['actual_total_cost'] <= 0) return;
        $rate = $cost['actual_total_cost'] / $cost['good_pcs'];
        $rows = Database::fetchAll("SELECT m.id, m.variant_id, m.location_id, m.qty, m.unit_cost,
                    m.moved_at, m.movement_type, m.source_type, m.source_id, m.source_line_id, m.lot_no,
                    (SELECT COALESCE(SUM(a.amount), 0) FROM stock_cost_adjustments a
                      WHERE a.source_type = 'wo_final_cost' AND a.source_id = m.id) AS adjusted
            FROM stock_movements m JOIN item_variants v ON v.id = m.variant_id
            WHERE m.movement_type = 'wo_output' AND m.bucket IN ('on_hand','preparation') AND v.stock_grade <> 'seconds'
              AND ((m.source_type = 'wo_receipt' AND m.source_id IN (SELECT id FROM wo_receipts WHERE wo_id = ?))
                OR (m.source_type IN ('work_order','wo_rework_wip') AND m.source_id = ?))
            ORDER BY m.moved_at, m.id", [$woId, $woId]);
        $internal = self::internalPairs($rows);
        foreach ($rows as $r) {
            if ((float)$r['qty'] <= 0 || isset($internal[$r['id']])) continue;
            $amount = round($r['qty'] * ($rate - (float)$r['unit_cost']) - (float)$r['adjusted'], 2);
            if ($amount == 0.0) continue;
            Database::insert('stock_cost_adjustments', [
                'variant_id' => $r['variant_id'], 'location_id' => $r['location_id'], 'source_type' => 'wo_final_cost',
                'source_id' => $r['id'], 'qty_basis' => $r['qty'], 'amount' => $amount, 'adj_date' => date('Y-m-d'), 'created_by' => $userId,
            ]);
        }
    }

    /**
     * Costs of many SKUs at once (null ids = every SKU with a cost).
     * @param int[]|null $variantIds
     * @return array<int, ?float> variant id => cost or null (an id asked for always has an entry)
     */
    public static function costs(?array $variantIds, ?string $asOf = null): array
    {
        $end = self::endOf($asOf);
        $out = [];
        if ($variantIds !== null) {
            $variantIds = array_values(array_unique(array_map('intval', $variantIds)));
            if (!$variantIds) return [];
            foreach ($variantIds as $id) $out[$id] = null;
        } else {
            $variantIds = array_map('intval', Database::fetchColumn(
                'SELECT DISTINCT m.variant_id FROM stock_movements m WHERE m.bucket IN (\'on_hand\', \'preparation\', \'in_transit\') AND m.moved_at <= ? AND ' . self::poolFilter()
                . ' UNION SELECT DISTINCT variant_id FROM stock_cost_adjustments WHERE adj_date <= ?', [$end, substr($end, 0, 10)]));
        }
        foreach (array_chunk($variantIds, self::CHUNK) as $chunk) {
            foreach (self::replay($chunk, $end, false) as $vid => $st) $out[(int)$vid] = $st['avg'];
        }
        return $out;
    }

    /**
     * Quantity and value per SKU and location as of a date.
     * @param int[]|null $locationIds null = every location
     * @return list<array{variant_id:int, location_id:int, on_hand:float, in_transit:float, preparation:float, quarantine:float, qty:float, cost:?float, value:float}>
     */
    public static function snapshot(?string $asOf = null, ?array $locationIds = null, ?string $itemType = null, ?int $variantId = null): array
    {
        if ($locationIds !== null && !$locationIds) return [];
        $p = [];
        $where = ' WHERE i.stock_tracked = 1';
        if ($itemType !== null && $itemType !== '') { $where .= ' AND i.item_type = ?'; $p[] = $itemType; }
        if ($variantId) { $where .= ' AND x.variant_id = ?'; $p[] = $variantId; }
        if ($locationIds !== null) { $where .= ' AND x.location_id IN (' . Database::placeholders($locationIds) . ')'; array_push($p, ...$locationIds); }
        if ($asOf === null) {
            $sql = "SELECT x.variant_id, x.location_id, SUM(x.on_hand) AS on_hand, SUM(x.in_transit) AS in_transit, SUM(x.preparation) AS preparation, SUM(x.quarantine) AS quarantine
                      FROM stock_balances x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id
                      $where GROUP BY x.variant_id, x.location_id HAVING SUM(x.on_hand) <> 0 OR SUM(x.in_transit) <> 0 OR SUM(x.preparation) <> 0 OR SUM(x.quarantine) <> 0";
        } else {
            array_unshift($p, self::endOf($asOf));
            // The placeholder for the date comes first in the statement.
            $sql = "SELECT x.variant_id, x.location_id, SUM(IF(x.bucket = 'on_hand', x.qty, 0)) AS on_hand, SUM(IF(x.bucket = 'in_transit', x.qty, 0)) AS in_transit,
                           SUM(IF(x.bucket = 'preparation', x.qty, 0)) AS preparation, SUM(IF(x.bucket = 'quarantine', x.qty, 0)) AS quarantine
                      FROM stock_movements x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id
                     WHERE x.moved_at <= ? AND" . substr($where, strlen(' WHERE')) . '
                     GROUP BY x.variant_id, x.location_id HAVING SUM(IF(x.bucket = \'on_hand\', x.qty, 0)) <> 0 OR SUM(IF(x.bucket = \'in_transit\', x.qty, 0)) <> 0 OR SUM(IF(x.bucket = \'preparation\', x.qty, 0)) <> 0 OR SUM(IF(x.bucket = \'quarantine\', x.qty, 0)) <> 0';
        }
        $rows = Database::fetchAll($sql, $p);
        if (!$rows) return [];
        $states = [];
        $ids = array_values(array_unique(array_map('intval', array_column($rows, 'variant_id'))));
        foreach (array_chunk($ids, self::CHUNK) as $chunk) $states += self::replay($chunk, self::endOf($asOf), false);
        $out = [];
        foreach ($rows as $r) {
            $vid = (int)$r['variant_id'];
            $locId = (int)$r['location_id'];
            $on = round((float)$r['on_hand'], 3);
            $tr = round((float)$r['in_transit'], 3);
            $prep = round((float)$r['preparation'], 3);
            $qc = round((float)$r['quarantine'], 3);
            $locSt = $states[$vid]['by_location'][$locId] ?? null;
            $cost = $locSt !== null ? $locSt['avg'] : ($states[$vid]['avg'] ?? null);
            $owned = round($on + $tr + $prep, 3);
            $covered = $cost === null ? 0.0 : ($locSt !== null ? $locSt['covered'] : ($states[$vid]['covered'] ?? 1.0));
            $out[] = ['variant_id' => $vid, 'location_id' => $locId, 'on_hand' => $on, 'in_transit' => $tr, 'preparation' => $prep, 'quarantine' => $qc, 'qty' => $owned,
                'cost' => $cost, 'uncosted_qty' => round(max(0, $owned) * (1 - $covered), 3),
                'value' => $cost === null ? 0.0 : round($owned * $covered * $cost, 2)];
        }
        return $out;
    }

    /**
     * How a SKU's cost was built up, for the drill-down: every costed receipt, every landed-cost amount, the
     * standard cost, returns, and the resulting average after each of them.
     */
    public static function buildUp(int $variantId, ?string $asOf = null, ?array $locations = null): array
    {
        $end = self::endOf($asOf);
        $variant = Stock::variant($variantId);
        $std = Database::value('SELECT standard_cost FROM item_variants WHERE id = ?', [$variantId]);
        $st = self::replay([$variantId], $end, true)[$variantId] ?? self::emptyState();
        $adjustments = Cast::rows(Database::fetchAll(
            "SELECT a.id, a.adj_date, a.source_type, a.source_id, a.qty_basis, a.amount, l.name AS location_name, a.location_id, w.wo_no
               FROM stock_cost_adjustments a LEFT JOIN locations l ON l.id = a.location_id
               LEFT JOIN stock_movements m ON a.source_type = 'wo_final_cost' AND m.id = a.source_id
               LEFT JOIN wo_receipts wr ON m.source_type = 'wo_receipt' AND wr.id = m.source_id
               LEFT JOIN work_orders w ON w.id = COALESCE(wr.wo_id, m.source_id)
              WHERE a.variant_id = ? AND a.adj_date <= ? ORDER BY a.adj_date, a.id", [$variantId, substr($end, 0, 10)]), ['qty_basis', 'amount'], [], ['id']);
        if ($locations !== null) {
            $adjustments = array_values(array_filter($adjustments, fn($r) => in_array((int)$r['location_id'], $locations, true)));
            $st['lines'] = array_values(array_filter($st['lines'], fn($r) => in_array($r['location_id'], $locations, true)));
        }
        $adjTotal = round(array_sum(array_column($adjustments, 'amount')), 2);
        return [
            'variant' => ['id' => $variantId, 'sku' => $variant['variant_sku'], 'label' => $variant['label'], 'uom' => $variant['uom'], 'item_type' => $variant['item_type']],
            'as_of' => $asOf ?? date('Y-m-d'),
            'standard_cost' => $std === null ? null : (float)$std,
            'lines' => $st['lines'],
            'cost_adjustments' => $adjustments,
            'in_qty' => round($st['in_qty'], 3), 'in_value' => round($st['in_val'], 2),
            'returned_qty' => round($st['out_qty'], 3), 'returned_value' => round($st['out_val'], 2),
            'landed_cost' => $adjTotal,
            'landed_cost_in_stock' => round($st['landed'], 2),
            'avg_cost' => $st['avg'],
            'method' => 'moving_average',
            'uncosted_in_qty' => round($st['uncosted'], 3),
            'active_uncosted_qty' => round($st['remaining_uncosted'], 3),
        ];
    }

    // ── internals ──────────────────────────────────────────────────────────────

    private static function emptyState(): array
    {
        return ['avg' => null, 'covered' => 0.0, 'remaining_uncosted' => 0.0, 'in_qty' => 0.0, 'in_val' => 0.0, 'out_qty' => 0.0, 'out_val' => 0.0, 'landed' => 0.0, 'uncosted' => 0.0, 'lines' => [], 'by_location' => []];
    }

    /** "2026-04-30" → "2026-04-30 23:59:59"; null → now; a full timestamp is kept. */
    private static function endOf(?string $asOf): string
    {
        if ($asOf === null || $asOf === '') return date('Y-m-d H:i:s');
        return strlen($asOf) <= 10 ? $asOf . ' 23:59:59' : $asOf;
    }

    /** Which movements take part in the pool as costed stock-in / stock-out (alias m). */
    private static function poolFilter(): string
    {
        return "(m.movement_type IN ('" . implode("','", self::POOL_TYPES) . "') OR (m.movement_type = 'adjustment' AND m.qty > 0 AND m.unit_cost IS NOT NULL))";
    }

    /**
     * Replay the ledger of some SKUs up to $end.
     * @param int[] $ids
     * @return array<int, array{avg:?float,in_qty:float,in_val:float,out_qty:float,out_val:float,landed:float,uncosted:float,lines:array}>
     */
    private static function replay(array $ids, string $end, bool $trace): array
    {
        $rowsBy = [];
        foreach (Database::fetchAll(
            "SELECT m.id, m.variant_id, m.moved_at, m.qty, m.bucket, m.movement_type, m.unit_cost, m.source_type, m.source_id, m.source_line_id, m.lot_no, m.location_id,
                    l.name AS location_name, gl.rate AS line_rate, v.standard_cost, v.item_id, v.size,
                    COALESCE(w.school_id, p.school_id, i.school_id) AS school_id, w.pattern_id,
                    EXISTS (SELECT 1 FROM stock_cost_adjustments a
                        WHERE a.source_type = 'wo_final_cost' AND a.source_id = m.id AND a.adj_date <= ?) AS final_cost_posted,
                    w.id AS receipt_work_order
               FROM stock_movements m
               JOIN item_variants v ON v.id = m.variant_id
               JOIN items i ON i.id = v.item_id
               JOIN locations l ON l.id = m.location_id
               LEFT JOIN goods_receipt_lines gl ON gl.id = m.source_line_id AND gl.variant_id = m.variant_id
                   AND (m.movement_type IN ('supplier_return', 'grn_cancel') OR (m.movement_type = 'grn_receipt' AND gl.grn_id = m.source_id))
               LEFT JOIN wo_receipts wr ON m.source_type = 'wo_receipt' AND wr.id = m.source_id AND m.movement_type = 'wo_output'
               LEFT JOIN work_orders w ON w.id = COALESCE(wr.wo_id,
                    IF(m.source_type = 'wo_rework_wip' OR (m.source_type = 'work_order' AND m.movement_type IN ('wo_output','rework_out')), m.source_id, NULL))
               LEFT JOIN patterns p ON p.id = w.pattern_id
              WHERE m.variant_id IN (" . Database::placeholders($ids) . ") AND m.bucket IN ('on_hand', 'preparation', 'in_transit') AND m.moved_at <= ?
              ORDER BY m.variant_id, m.moved_at, m.id", array_merge([substr($end, 0, 10)], $ids, [$end])) as $r) {
            $rowsBy[(int)$r['variant_id']][] = $r;
        }
        $adjBy = [];
        foreach (Database::fetchAll(
            "SELECT a.variant_id, a.adj_date, a.created_at, a.qty_basis, a.amount, a.lot_no, c.grn_id, a.source_type, a.source_id,
                    COALESCE(a.location_id, g.location_id) AS adj_location_id
               FROM stock_cost_adjustments a
               LEFT JOIN landed_costs c ON a.source_type = 'landed_cost' AND c.id = a.source_id
                AND EXISTS (SELECT 1 FROM landed_cost_lines x WHERE x.landed_cost_id = c.id
                              AND x.variant_id = a.variant_id AND x.lot_no = a.lot_no)
               LEFT JOIN goods_receipts g ON g.id = c.grn_id
              WHERE a.variant_id IN (" . Database::placeholders($ids) . ') AND a.adj_date <= ? ORDER BY a.adj_date, a.id',
            array_merge($ids, [substr($end, 0, 10)])) as $a) {
            $ts = min($a['source_type'] === 'wo_final_cost' ? $a['created_at'] : $a['adj_date'] . ' 23:59:59', $end);
            $adjBy[(int)$a['variant_id']][] = $a + ['ts' => $ts];
        }
        $wc = [];
        $out = [];
        foreach ($ids as $vid) {
            if (empty($rowsBy[$vid]) && empty($adjBy[$vid])) continue;
            if (isset($adjBy[$vid])) usort($adjBy[$vid], fn($a, $b) => strcmp($a['ts'], $b['ts']));
            $out[$vid] = self::run($rowsBy[$vid] ?? [], $adjBy[$vid] ?? [], $end, $trace, $wc);
        }
        return $out;
    }

    /** Replay one SKU. Receipt attribution is used only to allocate later landed costs. */
    private static function run(array $rows, array $adj, string $end, bool $trace, array &$wc): array
    {
        $st = self::emptyState();
        $qty = 0.0;
        $deficit = 0.0;
        $known = 0.0;
        $value = 0.0;
        $last = null;
        $lastCoverage = 0.0;
        $layers = [];
        $receipts = [];
        $pending = [];
        $ai = 0;
        $rowsById = [];
        foreach ($rows as $rowItem) $rowsById[$rowItem['id']] = $rowItem;
        $internal = self::internalPairs($rows);
        $locStates = [];
        $pairTransfer = [];
        $ensureLoc = static function (int $locId) use (&$locStates): void {
            if (!isset($locStates[$locId])) {
                $locStates[$locId] = ['qty' => 0.0, 'deficit' => 0.0, 'known' => 0.0, 'value' => 0.0, 'last' => null, 'last_cov' => 0.0, 'layers' => []];
            }
        };
        $apply = function (array $a) use (&$qty, &$known, &$value, &$layers, &$receipts, &$pending, &$st, &$locStates): void {
            if ($a['source_type'] === 'wo_final_cost') {
                foreach ($locStates as &$ls) {
                    foreach ($ls['layers'] as &$layer) {
                        if ($layer['movement_id'] !== (int)$a['source_id']) continue;
                        $amount = (float)$a['amount'] * $layer['qty'] / (float)$a['qty_basis'];
                        $ls['value'] = max(0.0, $ls['value'] + $amount);
                        $value = max(0.0, $value + $amount);
                        $st['landed'] += $amount;
                        if (!$layer['costed']) {
                            $ls['known'] = min($ls['qty'], $ls['known'] + $layer['qty']);
                            $known = min($qty, $known + $layer['qty']);
                            $layer['costed'] = true;
                        }
                    }
                    unset($layer);
                }
                return;
            }
            $key = $a['grn_id'] ? $a['grn_id'] . ':' . $a['lot_no'] : null;
            $remaining = $known;
            if ($key !== null) {
                if (!isset($receipts[$key])) {
                    $pending[$key][] = $a;
                    return;
                }
                $remaining = 0.0;
                foreach ($layers as $layer) {
                    if ($layer['receipt'] === $key) $remaining += $layer['qty'];
                }
                $remaining = min($remaining, $known);
            }
            if ($qty <= self::EPS || $remaining <= self::EPS) return;
            $basis = (float)$a['qty_basis'];
            $amount = (float)$a['amount'] * ($basis > 0 ? min(1.0, $remaining / $basis) : 1.0);
            $value = max(0.0, $value + $amount);
            $st['landed'] += $amount;
            $adjLoc = isset($a['adj_location_id']) && $a['adj_location_id'] !== null ? (int)$a['adj_location_id'] : null;
            if ($adjLoc !== null && isset($locStates[$adjLoc]) && $locStates[$adjLoc]['known'] > self::EPS) {
                $locStates[$adjLoc]['value'] = max(0.0, $locStates[$adjLoc]['value'] + $amount);
            } else {
                $totKnown = 0.0;
                foreach ($locStates as $ls) if ($ls['known'] > self::EPS) $totKnown += $ls['known'];
                if ($totKnown > self::EPS) {
                    foreach ($locStates as $lid => &$ls) {
                        if ($ls['known'] > self::EPS) $ls['value'] = max(0.0, $ls['value'] + $amount * ($ls['known'] / $totKnown));
                    }
                    unset($ls);
                }
            }
        };

        foreach ($rows as $r) {
            while (isset($adj[$ai]) && $adj[$ai]['ts'] < $r['moved_at']) $apply($adj[$ai++]);
            $locId = (int)$r['location_id'];
            $q = (float)$r['qty'];
            if (isset($internal[$r['id']])) {
                $peerId = $internal[$r['id']];
                $peer = $rowsById[$peerId] ?? null;
                if ($peer && (int)$peer['location_id'] !== $locId) {
                    $ensureLoc($locId);
                    $ls = &$locStates[$locId];
                    if ($ls['known'] > self::EPS) $ls['last'] = $ls['value'] / $ls['known'];
                    if ($ls['qty'] > self::EPS) $ls['last_cov'] = $ls['known'] / $ls['qty'];
                    $pairKey = min((int)$r['id'], (int)$peerId) . ':' . max((int)$r['id'], (int)$peerId);
                    if ($q < 0) {
                        $take = min($ls['qty'], -$q);
                        $ls['deficit'] += -$q - $take;
                        $outCov = $ls['last_cov'];
                        $outCost = $ls['last'];
                        $knownTake = $take * $outCov;
                        $ls['value'] = max(0.0, $ls['value'] - $knownTake * ($outCost ?? 0.0));
                        $ls['known'] = max(0.0, $ls['known'] - $knownTake);
                        $ls['qty'] -= $take;
                        if ($ls['qty'] <= self::EPS) { $ls['qty'] = $ls['known'] = $ls['value'] = 0.0; }
                        $moved = self::deplete($ls['layers'], $take, $r['lot_no'], null, $r['receipt_work_order']);
                        $pairTransfer[$pairKey] = ['cost' => $outCost, 'cov' => $outCov, 'layers' => $moved];
                    } elseif ($q > 0) {
                        $coveredDeficit = min($q, $ls['deficit']);
                        $ls['deficit'] -= $coveredDeficit;
                        $incoming = $q - $coveredDeficit;
                        $ls['qty'] += $incoming;
                        $pt = $pairTransfer[$pairKey] ?? null;
                        if ($pt === null) {
                            $peerLoc = (int)$peer['location_id'];
                            $pls = $locStates[$peerLoc] ?? null;
                            $pt = [
                                'cost' => $pls && $pls['known'] > self::EPS ? ($pls['value'] / $pls['known']) : ($pls['last'] ?? $last),
                                'cov' => $pls && $pls['qty'] > self::EPS ? ($pls['known'] / $pls['qty']) : ($pls['last_cov'] ?? $lastCoverage),
                            ];
                        }
                        if ($pt['cost'] !== null && $pt['cov'] > 0) {
                            $ls['known'] += $incoming * $pt['cov'];
                            $ls['value'] += $incoming * $pt['cov'] * $pt['cost'];
                        }
                        $moved = $pt['layers'] ?? [];
                        self::deplete($moved, $coveredDeficit, $r['lot_no'], null);
                        if ($incoming > self::EPS) {
                            $other = round($incoming - array_sum(array_column($moved, 'qty')), 3);
                            if ($other > 0) $moved[] = ['qty' => $other, 'lot' => $r['lot_no'], 'source_line_id' => null, 'movement_id' => 0, 'costed' => true];
                            array_push($ls['layers'], ...array_values($moved));
                        }
                    }
                    if ($ls['known'] > self::EPS) $ls['last'] = $ls['value'] / $ls['known'];
                    if ($ls['qty'] > self::EPS) $ls['last_cov'] = $ls['known'] / $ls['qty'];
                    unset($ls);
                }
                continue;
            }
            $type = $r['movement_type'];
            $pricedIn = $q > 0 && (in_array($type, self::POOL_TYPES, true)
                || (in_array($type, ['adjustment', 'stock_count', 'restock', 'material_issue', 'pos_void'], true) && $r['unit_cost'] !== null));
            $supplierReturn = $q < 0 && in_array($type, self::RETURN_TYPES, true);
            [$cost, $basis] = $pricedIn || $supplierReturn ? self::rowCost($r, $end, $wc) : [null, null];

            if ($known > self::EPS) $last = $value / $known;
            if ($qty > self::EPS) $lastCoverage = $known / $qty;
            $ensureLoc($locId);
            $ls = &$locStates[$locId];
            if ($ls['known'] > self::EPS) $ls['last'] = $ls['value'] / $ls['known'];
            if ($ls['qty'] > self::EPS) $ls['last_cov'] = $ls['known'] / $ls['qty'];

            $receipt = $q > 0 && $type === 'grn_receipt' ? $r['source_id'] . ':' . $r['lot_no'] : null;
            if ($q > 0) {
                $coveredDeficit = min($q, $deficit);
                $deficit -= $coveredDeficit;
                $incoming = $q - $coveredDeficit;
                $qty += $incoming;
                if ($incoming > self::EPS) $layers[] = ['qty' => $incoming, 'lot' => $r['lot_no'], 'receipt' => $receipt,
                    'source_line_id' => $type === 'grn_receipt' ? $r['source_line_id'] : null];
                if ($pricedIn && $cost !== null) {
                    $known += $incoming;
                    $value += $incoming * $cost;
                    $st['in_qty'] += $q;
                    $st['in_val'] += $q * $cost;
                } elseif ($pricedIn || $last === null || $lastCoverage <= 0) {
                    $st['uncosted'] += $q;
                } else {
                    $known += $incoming * $lastCoverage;
                    $value += $incoming * $lastCoverage * $last;
                }

                // Per-location pool update.
                $locCoveredDef = min($q, $ls['deficit']);
                $ls['deficit'] -= $locCoveredDef;
                $locIn = $q - $locCoveredDef;
                $ls['qty'] += $locIn;
                if ($locIn > self::EPS) {
                    $ls['layers'][] = ['qty' => $locIn, 'lot' => $r['lot_no'], 'source_line_id' => $type === 'grn_receipt' ? $r['source_line_id'] : null,
                        'movement_id' => (int)$r['id'], 'wo_id' => $r['receipt_work_order'], 'costed' => $cost !== null];
                }
                if ($pricedIn && $cost !== null) {
                    $ls['known'] += $locIn;
                    $ls['value'] += $locIn * $cost;
                } elseif (!$pricedIn) {
                    $useCost = $ls['last'] ?? $last;
                    $useCov = $ls['last'] !== null ? $ls['last_cov'] : $lastCoverage;
                    if ($useCost !== null && $useCov > 0) {
                        $ls['known'] += $locIn * $useCov;
                        $ls['value'] += $locIn * $useCov * $useCost;
                    }
                }

                if ($receipt !== null) {
                    $receipts[$receipt] = true;
                    foreach ($pending[$receipt] ?? [] as $a) $apply($a);
                    unset($pending[$receipt]);
                }
            } elseif ($q < 0) {
                $take = min($qty, -$q);
                $deficit += -$q - $take;
                $knownTake = $supplierReturn && $cost !== null ? min($known, $take) : $take * $lastCoverage;
                $value = max(0.0, $value - $knownTake * ($cost ?? $last ?? 0.0));
                $known = max(0.0, $known - $knownTake);
                $qty -= $take;
                if ($supplierReturn && $cost !== null) {
                    $st['out_qty'] += -$q;
                    $st['out_val'] += -$q * $cost;
                }
                if ($layers) self::deplete($layers, $take, $r['lot_no'], $supplierReturn && $r['source_line_id'] !== null ? (int)$r['source_line_id'] : null);
                if ($qty <= self::EPS) {
                    $qty = $known = $value = 0.0;
                    $layers = [];
                }

                // Per-location pool update.
                $locTake = min($ls['qty'], -$q);
                $ls['deficit'] += -$q - $locTake;
                $locKnownTake = $supplierReturn && $cost !== null ? min($ls['known'], $locTake) : $locTake * $ls['last_cov'];
                $ls['value'] = max(0.0, $ls['value'] - $locKnownTake * ($cost ?? $ls['last'] ?? 0.0));
                $ls['known'] = max(0.0, $ls['known'] - $locKnownTake);
                $ls['qty'] -= $locTake;
                self::deplete($ls['layers'], $locTake, $r['lot_no'],
                    $supplierReturn && $r['source_line_id'] !== null ? (int)$r['source_line_id'] : null, $r['receipt_work_order']);
                if ($ls['qty'] <= self::EPS) {
                    $ls['qty'] = $ls['known'] = $ls['value'] = 0.0;
                }
            }

            if ($known > self::EPS) $last = $value / $known;
            if ($qty > self::EPS) $lastCoverage = $known / $qty;
            if ($ls['known'] > self::EPS) $ls['last'] = $ls['value'] / $ls['known'];
            if ($ls['qty'] > self::EPS) $ls['last_cov'] = $ls['known'] / $ls['qty'];
            unset($ls);
            if ($trace && ($pricedIn || $supplierReturn)) {
                $kind = $q < 0 ? 'return' : (in_array($type, self::MADE_TYPES, true) ? 'made' : ($type === 'opening' ? 'opening' : ($type === 'grn_receipt' ? 'receipt' : 'other')));
                $document = StockController::sourceNo((string)$r['source_type'], (int)$r['source_id']);
                $st['lines'][] = [
                    'moved_at' => $r['moved_at'], 'kind' => $kind, 'movement_type' => $type, 'label' => Stock::MOVEMENT_TYPES[$type] ?? $type,
                    'document' => $document,
                    'source_path' => $document === null ? null : StockController::sourcePath((string)$r['source_type'], (int)$r['source_id']),
                    'source_type' => $r['source_type'], 'source_id' => (int)$r['source_id'],
                    'location_id' => $locId, 'location_name' => $r['location_name'], 'lot_no' => $r['lot_no'],
                    'qty' => $q, 'cost' => $cost, 'value' => $cost === null ? null : round($q * $cost, 2), 'costed' => $cost !== null,
                    'basis' => $basis, 'avg_after' => $known <= self::EPS && $qty > self::EPS ? null : ($last === null ? null : round($last, 4)),
                ];
            }
        }
        while (isset($adj[$ai])) $apply($adj[$ai++]);
        $st['avg'] = $known > self::EPS ? round($value / $known, 4) : ($qty <= self::EPS && $last !== null ? round($last, 4) : null);
        $st['covered'] = $qty > self::EPS ? min(1.0, $known / $qty) : $lastCoverage;
        $st['remaining_uncosted'] = max(0.0, $qty - $known);
        foreach ($locStates as $lid => $ls) {
            $lAvg = $ls['known'] > self::EPS ? round($ls['value'] / $ls['known'], 4) : ($ls['qty'] <= self::EPS && $ls['last'] !== null ? round($ls['last'], 4) : null);
            $lCov = $ls['qty'] > self::EPS ? min(1.0, $ls['known'] / $ls['qty']) : $ls['last_cov'];
            $st['by_location'][$lid] = ['avg' => $lAvg, 'covered' => $lCov];
        }
        return $st;
    }

    /** Two sides of an internal posting cancel at company level, including the consumed provenance layers. */
    private static function internalPairs(array $rows): array
    {
        $pending = [];
        $paired = [];
        foreach ($rows as $r) {
            $type = $r['movement_type'];
            $srcType = (string)$r['source_type'];
            $sign = (float)$r['qty'] > 0 ? 1 : -1;
            if (in_array($type, ['transfer_out', 'transfer_in', 'prep_ready', 'wo_issue', 'wo_return', 'rework_out'], true)) {
                $key = implode(':', [$type, $srcType, $r['source_id'], $r['source_line_id'], $r['lot_no'], abs((float)$r['qty'])]);
            } elseif ($type === 'wo_output' && (($srcType === 'wo_rework_wip' && $sign === -1) || ($srcType === 'work_order' && $sign === 1))) {
                // Reworked piece leaving unit WIP (-qty) and arriving at destination (+qty) is one internal move.
                $key = implode(':', ['rework_return', $r['source_id'], $r['source_line_id'], $r['lot_no'], abs((float)$r['qty'])]);
            } else {
                continue;
            }
            $key = $r['variant_id'] . ':' . $key;
            $other = $pending[$key][-$sign] ?? null;
            if ($other && substr($other['moved_at'], 0, 10) === substr($r['moved_at'], 0, 10)) {
                $paired[$r['id']] = $other['id'];
                $paired[$other['id']] = $r['id'];
                unset($pending[$key][-$sign]);
            } else {
                $pending[$key][$sign] = $r;
            }
        }
        return $paired;
    }

    private static function deplete(array &$layers, float $qty, string $lot, ?int $receiptLine, ?int $woId = null): array
    {
        $removed = [];
        $priorities = [];
        if ($receiptLine !== null) $priorities[] = fn($l) => (int)$l['source_line_id'] === $receiptLine;
        if ($woId !== null) $priorities[] = fn($l) => (int)($l['wo_id'] ?? 0) === $woId;
        if ($lot !== '') $priorities[] = fn($l) => $l['lot'] === $lot;
        $priorities[] = fn($l) => true;
        foreach ($priorities as $matches) {
            foreach ($layers as $id => $layer) {
                if ($qty <= self::EPS) return $removed;
                if (!$matches($layer)) continue;
                $take = min($qty, $layer['qty']);
                $removed[] = ['qty' => $take] + $layer;
                $remaining = $layer['qty'] - $take;
                if ($remaining <= self::EPS) unset($layers[$id]);
                else $layers[$id]['qty'] = $remaining;
                $qty -= $take;
            }
        }
        return $removed;
    }

    /** @return array{0:?float,1:?string} the cost of one ledger row and where it came from (null basis = the row's own cost) */
    private static function rowCost(array $r, string $end, array &$wc): array
    {
        if ($r['unit_cost'] !== null) return [(float)$r['unit_cost'], null];
        if ($r['final_cost_posted']) return [null, null];
        $type = $r['movement_type'];
        if (in_array($type, self::MADE_TYPES, true)) {
            $standard = self::standardAtMovement($r);
            if ($standard !== null) return [$standard, 'standard cost'];
            if ($type === 'wo_output' && $r['receipt_work_order'] !== null) {
                $actual = self::workCardActualCost((int)$r['receipt_work_order'], $end, $wc);
                if ($actual !== null) return [$actual, 'work card actual cost'];
            }
        }
        if ($r['line_rate'] !== null) return [(float)$r['line_rate'], 'receipt line rate'];
        return [null, null];
    }

    private static function standardAtMovement(array $row): ?float
    {
        $sheet = Costing::activeSheet((int)$row['item_id'], $row['school_id'] === null ? null : (int)$row['school_id'],
            $row['size'], $row['pattern_id'] === null ? null : (int)$row['pattern_id'], $row['moved_at']);
        if ($sheet) return (float)$sheet['total_cost'];
        if ($row['standard_cost'] === null) return null;
        // A flat value copied from a sheet cannot act as a manual standard outside the sheet's scope or dates.
        $copied = Database::value("SELECT 1 FROM cost_sheets WHERE output_item_id = ? AND size <=> ? AND pattern_id IS NULL
            AND activated_at IS NOT NULL AND total_cost = ? LIMIT 1", [$row['item_id'], $row['size'], $row['standard_cost']]);
        return $copied ? null : (float)$row['standard_cost'];
    }

    /**
     * The Work Card's actual cost per good piece, only when the evidence is there as of the date: every stock row of the
     * card (issue, consumption, scrap, output, trims) is dated on or before it. Null when unknown, circular, or not positive.
     */
    private static function workCardActualCost(int $woId, string $end, array &$cache): ?float
    {
        if (array_key_exists($woId, $cache)) return $cache[$woId];
        if (isset(self::$busy[$woId])) return null;
        self::$busy[$woId] = true;
        try {
            $date = substr($end, 0, 10);
            $later = Database::value("SELECT 1 FROM wo_receipts WHERE wo_id = ? AND (received_date > ? OR created_at > ?)
                UNION ALL SELECT 1 FROM wo_issues WHERE wo_id = ? AND (issue_date > ? OR created_at > ?)
                UNION ALL SELECT 1 FROM wo_actual_costs WHERE wo_id = ? AND updated_at > ?
                UNION ALL SELECT 1 FROM wo_trim_events WHERE wo_id = ? AND (event_date > ? OR created_at > ?)
                UNION ALL SELECT 1 FROM wo_stage_lines l JOIN wo_stage_events e ON e.id = l.event_id WHERE l.wo_id = ? AND l.amount <> 0 AND e.created_at > ?
                LIMIT 1", [$woId, $date, $end, $woId, $date, $end, $woId, $end, $woId, $date, $end, $woId, $end]);
            $unsupported = !$later && Database::value("SELECT 1 FROM stock_movements m WHERE (
                    (m.source_type = 'wo_receipt' AND (m.source_line_id = ? OR m.source_id IN (SELECT id FROM wo_receipts WHERE wo_id = ?)))
                 OR (m.source_type IN ('work_order','wo_trim') AND m.source_id = ?)
                 OR (m.source_type = 'wo_issue' AND (m.source_line_id = ? OR m.source_id IN (SELECT id FROM wo_issues WHERE wo_id = ?))))
                    AND (m.moved_at > ? OR (m.qty < 0 AND m.movement_type IN ('wo_consume','wo_scrap') AND m.unit_cost IS NULL)) LIMIT 1",
                [$woId, $woId, $woId, $woId, $woId, $end]);
            $cost = null;
            if (!$later && !$unsupported) {
                $c = Costing::workOrderCost($woId);
                $p = $c['actual_cost_per_piece'] ?? null;
                if ($p !== null && (float)$p > 0) $cost = (float)$p;
            }
        } catch (AppException $e) {
            if ($e->getCode() >= 500) throw $e;
            $cost = null;
        } finally {
            unset(self::$busy[$woId]);
        }
        return $cache[$woId] = $cost;
    }
}
