<?php
declare(strict_types=1);

/**
 * Fabric and trims reserved for a job card when a production plan releases it (docs/SCHOOL-PRODUCTION-PLAN.md §4.5).
 * The reservation is stock_balances.reserved (Stock::reserve, which refuses more than is free), so no sale, cut,
 * transfer or other job card can take the same metres or pieces. Issuing the material to the unit uses the
 * reservation up first (consume); cancelling or closing the card gives back what is still reserved (releaseAll).
 */
final class WoReservations
{
    public static function reserve(int $woId, int $variantId, int $locationId, string $kind, float $qty, ?int $planId): void
    {
        $qty = round($qty, 3);
        if ($qty <= 0) return;
        Stock::reserve($variantId, $locationId, $qty);
        Database::execute(
            'INSERT INTO wo_reservations (wo_id, variant_id, location_id, kind, qty, open_qty, plan_id) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE qty = qty + VALUES(qty), open_qty = open_qty + VALUES(open_qty)',
            [$woId, $variantId, $locationId, $kind, $qty, $qty, $planId]
        );
    }

    /** Material of the card is about to leave $locationId: its reservation there is taken off first. @return float metres / pieces un-reserved */
    public static function consume(int $woId, int $variantId, int $locationId, float $qty): float
    {
        $r = Database::fetch('SELECT id, open_qty FROM wo_reservations WHERE wo_id = ? AND variant_id = ? AND location_id = ? FOR UPDATE', [$woId, $variantId, $locationId]);
        if (!$r || (float)$r['open_qty'] <= 0) return 0.0;
        $take = round(min((float)$r['open_qty'], $qty), 3);
        if ($take <= 0) return 0.0;
        Stock::reserve($variantId, $locationId, -$take);
        Database::execute('UPDATE wo_reservations SET open_qty = open_qty - ? WHERE id = ?', [$take, (int)$r['id']]);
        return $take;
    }

    /** Reassign already-reserved stock without releasing it back to competing transactions. */
    public static function split(int $sourceWo, int $newWo, array $parentNeed, array $childNeed): void
    {
        foreach (Database::fetchAll('SELECT * FROM wo_reservations WHERE wo_id = ? AND open_qty > 0 ORDER BY id FOR UPDATE', [$sourceWo]) as $r) {
            $vid = (int)$r['variant_id'];
            $open = (float)$r['open_qty'];
            $move = min($open, $childNeed[$vid] ?? 0);
            $keep = min($open - $move, $parentNeed[$vid] ?? 0);
            $release = round($open - $move - $keep, 3);
            if ($release > 0) Stock::reserve($vid, (int)$r['location_id'], -$release);
            Database::execute('UPDATE wo_reservations SET qty = qty - ?, open_qty = ? WHERE id = ?', [$move + $release, $keep, $r['id']]);
            if ($move > 0) {
                Database::insert('wo_reservations', ['wo_id' => $newWo, 'variant_id' => $vid, 'location_id' => $r['location_id'],
                    'kind' => $r['kind'], 'qty' => $move, 'open_qty' => $move, 'plan_id' => $r['plan_id']]);
            }
            $parentNeed[$vid] = ($parentNeed[$vid] ?? 0) - $keep;
            $childNeed[$vid] = ($childNeed[$vid] ?? 0) - $move;
        }
    }

    /**
     * The card is cancelled or closed: everything still reserved goes back.
     * @return array<int, array{variant_id:int, location_id:int, kind:string, qty:float, plan_id:?int}>
     */
    public static function releaseAll(int $woId): array
    {
        $out = [];
        foreach (Database::fetchAll('SELECT * FROM wo_reservations WHERE wo_id = ? AND open_qty > 0 FOR UPDATE', [$woId]) as $r) {
            $q = (float)$r['open_qty'];
            Stock::reserve((int)$r['variant_id'], (int)$r['location_id'], -$q);
            Database::execute('UPDATE wo_reservations SET open_qty = 0 WHERE id = ?', [(int)$r['id']]);
            $out[] = ['variant_id' => (int)$r['variant_id'], 'location_id' => (int)$r['location_id'], 'kind' => $r['kind'], 'qty' => $q, 'plan_id' => $r['plan_id'] !== null ? (int)$r['plan_id'] : null];
        }
        return $out;
    }

    /** What is reserved for a card, for its page. */
    public static function forWo(int $woId): array
    {
        return Cast::rows(Database::fetchAll(
            'SELECT r.variant_id, r.location_id, r.kind, r.qty, r.open_qty, l.name AS location_name, ' . Stock::LABEL_SQL . ' AS label
               FROM wo_reservations r JOIN item_variants v ON v.id = r.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = r.location_id
              WHERE r.wo_id = ? ORDER BY r.kind, r.id', [$woId]
        ), ['qty', 'open_qty'], [], ['variant_id', 'location_id']);
    }

    /** Lock the real stock rows before checking a planning hold or moving any of its lots. */
    public static function lockStock(int $variantId, int $locationId): array
    {
        return Database::fetchAll('SELECT lot_no, on_hand, reserved FROM stock_balances WHERE variant_id = ? AND location_id = ? ORDER BY lot_no FOR UPDATE', [$variantId, $locationId]);
    }

    /**
     * Material still belonging to ONE card at its unit, by the lots actually issued to that card.
     * The immutable stock ledger already carries the card id on every issue/receipt/trim/close movement.
     * Looking at the unit's pooled stock here would let one card use another card's fabric or cut kits.
     */
    public static function materialLots(int $woId, int $variantId, int $unit, bool $trim = false): array
    {
        $where = $trim
            ? "source_type = 'wo_trim' AND source_id = ?"
            : "((source_type = 'wo_issue' AND source_line_id = ?)
                OR (source_type = 'wo_receipt' AND source_line_id = ? AND movement_type IN ('wo_consume','wo_scrap','wo_return'))
                OR (source_type = 'work_order' AND source_id = ? AND source_line_id IS NULL AND movement_type IN ('wo_scrap','wo_return')))";
        $ids = $trim ? [$woId] : [$woId, $woId, $woId];
        return Database::fetchAll(
            "SELECT lot_no, SUM(qty) AS qty, MIN(id) AS first_id FROM stock_movements
              WHERE variant_id = ? AND location_id = ? AND bucket = 'on_hand' AND $where
              GROUP BY lot_no HAVING SUM(qty) > 0.0004 ORDER BY first_id, lot_no",
            array_merge([$variantId, $unit], $ids)
        );
    }

    /** Pick only this card's own lots, refusing a quantity beyond its own remaining material. */
    public static function pickMaterial(array $wo, int $variantId, float $qty, bool $trim = false): array
    {
        if ($qty <= 0) return [];
        $unit = (int)$wo['unit_location_id'];
        self::lockStock($variantId, $unit);
        $lots = self::materialLots((int)$wo['id'], $variantId, $unit, $trim);
        $remaining = round(array_sum(array_column($lots, 'qty')), 3);
        $v = Stock::variant($variantId);
        Stock::assertWholeUnits($v, $qty);
        if ($qty > $remaining + 0.0004) {
            throw AppException::businessRule(sprintf('%s holds only %s %s of %s for %s, not %s. Material on another work card cannot be used.',
                Stock::location($unit)['name'], Stock::fmt($remaining), $v['uom'], $v['label'], $wo['wo_no'], Stock::fmt($qty)));
        }
        $out = [];
        $left = round($qty, 3);
        foreach ($lots as $l) {
            $take = round(min($left, (float)$l['qty']), 3);
            if ($take <= 0) continue;
            $out[] = [(string)$l['lot_no'], $take];
            $left = round($left - $take, 3);
        }
        return $out;
    }

    /** Average cost recorded when this card received the material (or one specific roll/lot); legacy issues fall back explicitly. */
    public static function materialCost(array $wo, int $variantId, bool $trim = false, ?string $lotNo = null): float
    {
        $balanceWhere = $trim ? "source_type = 'wo_trim' AND source_id = ?" : "((source_type = 'wo_issue' AND source_line_id = ?)
            OR (source_type = 'wo_receipt' AND source_line_id = ? AND movement_type IN ('wo_consume','wo_scrap','wo_return'))
            OR (source_type = 'work_order' AND source_id = ? AND source_line_id IS NULL AND movement_type IN ('wo_scrap','wo_return')))";
        $ids = $trim ? [(int)$wo['id']] : [(int)$wo['id'], (int)$wo['id'], (int)$wo['id']];
        $lotSql = $lotNo !== null ? ' AND lot_no = ?' : '';
        $lotParam = $lotNo !== null ? [$lotNo] : [];
        $balance = Database::fetch("SELECT SUM(qty) AS qty, SUM(qty * unit_cost) AS value, SUM(IF(unit_cost IS NULL, qty, 0)) AS unpriced
            FROM stock_movements WHERE variant_id = ? AND location_id = ? AND bucket = 'on_hand'$lotSql AND $balanceWhere",
            array_merge([$variantId, (int)$wo['unit_location_id']], $lotParam, $ids));
        if ((float)($balance['qty'] ?? 0) > 0.0004) {
            $fallback = $lotNo !== null ? (Valuation::lotUnitCost($variantId, $lotNo) ?? Costing::unitCost($variantId)) : Costing::unitCost($variantId);
            $legacy = abs((float)$balance['unpriced']) > 0.0004 ? (float)$balance['unpriced'] * $fallback : 0.0;
            return round(((float)$balance['value'] + $legacy) / (float)$balance['qty'], 4);
        }
        $where = $trim ? "source_type = 'wo_trim' AND source_id = ?" : "source_type = 'wo_issue' AND source_line_id = ?";
        $r = Database::fetch("SELECT SUM(qty * unit_cost) AS value, SUM(IF(unit_cost IS NOT NULL, qty, 0)) AS priced
            FROM stock_movements WHERE variant_id = ? AND location_id = ? AND qty > 0 AND movement_type = 'wo_issue'$lotSql AND $where",
            array_merge([$variantId, (int)$wo['unit_location_id']], $lotParam, [(int)$wo['id']]));
        if ((float)($r['priced'] ?? 0) > 0) return round((float)$r['value'] / (float)$r['priced'], 4);
        return $lotNo !== null ? self::materialCost($wo, $variantId, $trim, null) : Costing::unitCost($variantId);
    }

    /** Material already at this unit for work cards is committed WIP, never stock for a second production run. */
    public static function committedAt(int $variantId, int $unit, ?string $lot = null): float
    {
        $lotWhere = $lot === null ? '' : ' AND m.lot_no = ?';
        $params = $lot === null ? [$variantId, $unit] : [$variantId, $unit, $lot];
        return round((float)Database::value("SELECT COALESCE(SUM(GREATEST(t.qty, 0)), 0) FROM (
            SELECT w.id, SUM(m.qty) AS qty FROM work_orders w JOIN stock_movements m ON m.location_id = w.unit_location_id
            WHERE m.variant_id = ? AND m.location_id = ? AND m.bucket = 'on_hand' AND (
                (m.source_type = 'wo_issue' AND m.source_line_id = w.id)
                OR (m.source_type = 'wo_receipt' AND m.source_line_id = w.id AND m.movement_type IN ('wo_consume','wo_scrap','wo_return'))
                OR (m.source_type = 'work_order' AND m.source_id = w.id AND m.source_line_id IS NULL AND m.movement_type IN ('wo_scrap','wo_return'))
                OR (m.source_type = 'wo_trim' AND m.source_id = w.id))$lotWhere GROUP BY w.id) t", $params), 3);
    }

    /** Physical rework WIP, separated from bought goods and good output held at the same unit. */
    public static function reworkAtUnit(int $woId, int $variantId, int $unit): float
    {
        return max(0.0, round((float)Database::value("SELECT COALESCE(SUM(qty), 0) FROM stock_movements
            WHERE variant_id = ? AND location_id = ? AND bucket = 'on_hand'
              AND ((source_type = 'wo_rework_wip' AND source_id = ?)
                OR (source_type = 'work_order' AND source_id = ? AND movement_type = 'rework_out'))", [$variantId, $unit, $woId, $woId]), 3));
    }
}
