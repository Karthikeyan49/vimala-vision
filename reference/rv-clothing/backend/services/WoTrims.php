<?php
declare(strict_types=1);

/**
 * PR-a Trims on the job card. The BOM lists the trims a piece takes (BomController::trimsFor); a job card needs
 * pieces × that, rounded up for trims counted in whole units. The requirement follows the BOM until the first trim
 * is issued, then it is fixed. Issuing moves the trims from the issuing location to the unit (wo_issue); what the
 * unit does not use comes back (wo_return); whatever is left at the unit when the job closes is used up (wo_consume).
 * A unit that belongs to an outside job worker gets the trims on a challan like the fabric (JobworkChallan).
 */
final class WoTrims
{
    /** The requirement of a work order from the BOM as it is now: variant id => quantity. */
    public static function required(int $woId, int $itemId): array
    {
        $lines = [];
        foreach (Database::fetchAll('SELECT v.size, l.planned_qty FROM work_order_lines l JOIN item_variants v ON v.id = l.variant_id WHERE l.wo_id = ?', [$woId]) as $r) {
            $lines[] = ['size' => $r['size'], 'qty' => (float)$r['planned_qty']];
        }
        $ctx = Database::fetch('SELECT school_id, pattern_id FROM work_orders WHERE id = ?', [$woId]);
        $schoolId = $ctx && $ctx['school_id'] !== null ? (int)$ctx['school_id'] : null;
        $patternId = $ctx && $ctx['pattern_id'] !== null ? (int)$ctx['pattern_id'] : null;
        return BomController::trimRequirement($itemId, $lines, $schoolId, $patternId);
    }

    /** Write the requirement of a card (at creation, and again before the first issue). Does nothing once trims are issued. */
    public static function snapshot(int $woId, int $itemId): void
    {
        if ((float)Database::value('SELECT COALESCE(SUM(issued_qty), 0) FROM wo_trim_lines WHERE wo_id = ?', [$woId]) > 0
            || Database::value("SELECT 1 FROM wo_reservations WHERE wo_id = ? AND kind = 'trim' LIMIT 1", [$woId])) return;
        self::refreshRequirement($woId, $itemId);
    }

    /** Update obligations for the remaining sizes without losing issues, returns or usage. */
    public static function refreshRequirement(int $woId, int $itemId): array
    {
        $need = self::required($woId, $itemId);
        Database::execute('DELETE FROM wo_trim_lines WHERE wo_id = ? AND issued_qty = 0', [$woId]);
        Database::execute('UPDATE wo_trim_lines SET required_qty = consumed_qty WHERE wo_id = ?', [$woId]);
        foreach ($need as $vid => $q) {
            Database::execute(
                'INSERT INTO wo_trim_lines (wo_id, variant_id, required_qty) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE required_qty = GREATEST(VALUES(required_qty), consumed_qty)',
                [$woId, $vid, $q]
            );
        }
        return array_column(Database::fetchAll('SELECT variant_id, GREATEST(0, required_qty - issued_qty + returned_qty) AS outstanding
            FROM wo_trim_lines WHERE wo_id = ?', [$woId]), 'outstanding', 'variant_id');
    }

    /**
     * Requirement, issued, returned, used and what the unit holds, per trim, against what the issuing location has free.
     * @return array{lines: array, short: int, outstanding: int}
     */
    public static function status(array $wo): array
    {
        $woId = (int)$wo['id'];
        $stored = Database::fetchAll('SELECT * FROM wo_trim_lines WHERE wo_id = ? ORDER BY id', [$woId]);
        $issuedAny = array_sum(array_map(fn($r) => (float)$r['issued_qty'], $stored)) > 0
            || Database::value("SELECT 1 FROM wo_reservations WHERE wo_id = ? AND kind = 'trim' LIMIT 1", [$woId]);
        $rows = [];
        if ($issuedAny) {
            foreach ($stored as $r) $rows[(int)$r['variant_id']] = $r;
        } else {
            // Nothing issued yet: the requirement still follows the BOM.
            foreach (self::required($woId, (int)$wo['output_item_id']) as $vid => $q) {
                $rows[$vid] = ['variant_id' => $vid, 'required_qty' => $q, 'issued_qty' => 0, 'returned_qty' => 0, 'consumed_qty' => 0];
            }
        }
        $source = (int)$wo['fabric_source_location_id'];
        $out = [];
        $short = 0;
        $outstanding = 0;
        foreach ($rows as $vid => $r) {
            $v = Stock::variant((int)$vid);
            $req = (float)$r['required_qty'];
            $iss = (float)$r['issued_qty'];
            $ret = (float)$r['returned_qty'];
            $con = (float)$r['consumed_qty'];
            $atUnit = round($iss - $ret - $con, 3);
            $toIssue = max(0.0, round($req - ($iss - $ret), 3));
            // What is reserved for this card at the source (a plan's release) is the card's own.
            $avail = round(Stock::available((int)$vid, $source) + (float)(Database::value('SELECT open_qty FROM wo_reservations WHERE wo_id = ? AND variant_id = ? AND location_id = ?', [$woId, (int)$vid, $source]) ?? 0), 3);
            $shortBy = max(0.0, round($toIssue - $avail, 3));
            if ($shortBy > 0) $short++;
            if ($toIssue > 0) $outstanding++;
            $out[] = [
                'variant_id' => (int)$vid, 'label' => $v['label'], 'uom' => $v['uom'], 'required' => $req, 'issued' => $iss, 'returned' => $ret, 'consumed' => $con,
                'at_unit' => max(0.0, $atUnit), 'to_issue' => $toIssue, 'available' => $avail, 'short' => $shortBy,
            ];
        }
        return ['lines' => $out, 'source_location_id' => $source, 'short' => $short, 'outstanding' => $outstanding];
    }

    /**
     * Hand trims to the unit. $lines null = everything the card still needs. Collects the challan lines for the caller.
     * @param ?array<int, array{variant_id:int, qty:float}> $lines
     * @param array<int, array{variant_id:int, qty:float, wo_issue_id:?int}> $challan receives one entry per trim issued
     * @return array<int, array{variant_id:int, qty:float, label:string}> what was issued
     */
    public static function issue(Request $request, array $wo, ?array $lines, string $date, ?int $from, array &$challan): array
    {
        $woId = (int)$wo['id'];
        $source = $from ?? (int)$wo['fabric_source_location_id'];
        $unit = (int)$wo['unit_location_id'];
        Scope::assert($request, $source, 'the trims source location');
        JobworkChallan::assertRoute($source, $unit);
        self::snapshot($woId, (int)$wo['output_item_id']);
        $status = self::status($wo);
        $byVar = array_column($status['lines'], null, 'variant_id');
        if ($lines === null) {
            $lines = [];
            foreach ($status['lines'] as $l) if ($l['to_issue'] > 0) $lines[] = ['variant_id' => $l['variant_id'], 'qty' => $l['to_issue']];
        }
        $uid = (int)$request->user['user_id'];
        $done = [];
        foreach ($lines as $l) {
            $vid = (int)$l['variant_id'];
            $qty = round((float)$l['qty'], 3);
            if ($qty <= 0) continue;
            $v = Stock::variant($vid);
            if ($v['item_type'] !== 'accessory') throw AppException::validation(['trims' => $v['label'] . ' is not a trim (accessory)']);
            Stock::assertWholeUnits($v, $qty);
            WoReservations::consume($woId, $vid, $source, $qty);
            $rate = Costing::unitCost($vid);
            self::recordIssue($wo, $vid, $source, $qty, Stock::pickLots($vid, $source, $qty), $rate, $date, $uid, null, null, $source === $unit);
            if ($source === $unit) JobworkChallan::settleSpare($unit, $vid, $qty, $date, $uid, 'Used for ' . $wo['wo_no'] . ' at the same unit');
            $challan[] = ['variant_id' => $vid, 'qty' => $qty, 'wo_issue_id' => null];
            $done[] = ['variant_id' => $vid, 'qty' => $qty, 'label' => $v['label']];
        }
        if (!$done) throw AppException::businessRule('There are no trims to issue — this work card needs none, or they are all issued.');
        Audit::log($request, 'wo_trims_issued', 'work_orders', $woId, null, ['trims' => array_map(fn($d) => [$d['label'], $d['qty']], $done)]);
        return $done;
    }

    /** Record the exact lots issued. A same-unit issue takes them from the supplier receipt's preparation posting. */
    public static function recordIssue(array $wo, int $vid, int $source, float $qty, array $lots, float $rate, string $date, int $uid, ?string $reference = null, ?string $movedAt = null, bool $spare = false): void
    {
        $woId = (int)$wo['id'];
        $unit = (int)$wo['unit_location_id'];
        $line = Database::fetch('SELECT id FROM wo_trim_lines WHERE wo_id = ? AND variant_id = ? FOR UPDATE', [$woId, $vid]);
        // A trim outside the BOM is issued with no planned requirement.
        $lid = $line ? (int)$line['id'] : Database::insert('wo_trim_lines', ['wo_id' => $woId, 'variant_id' => $vid, 'required_qty' => 0]);
        foreach ($lots as [$lot, $take]) {
            Stock::move($vid, $source, $lot, -$take, 'wo_issue', $spare ? 'unit_spare' : 'wo_trim', $woId, $lid, $uid, $source === $unit && !$spare ? 'preparation' : 'on_hand', $reference ?? 'Trims to ' . $wo['wo_no'], $rate, false, $movedAt);
            Stock::move($vid, $unit, $lot, $take, 'wo_issue', 'wo_trim', $woId, $lid, $uid, 'on_hand', $reference ?? 'Trims for ' . $wo['wo_no'], $rate, false, $movedAt);
        }
        Database::execute('UPDATE wo_trim_lines SET issued_qty = issued_qty + ? WHERE id = ?', [$qty, $lid]);
        Database::insert('wo_trim_events', ['wo_id' => $woId, 'variant_id' => $vid, 'event' => 'issue', 'qty' => $qty, 'location_id' => $source, 'event_date' => $date, 'created_by' => $uid, 'note' => $reference]);
    }

    /** Unused trims come back from the unit to $to (default: where they were issued from). */
    public static function giveBack(Request $request, array $wo, array $lines, string $date, ?int $to, bool $keep = false): array
    {
        $woId = (int)$wo['id'];
        $unit = (int)$wo['unit_location_id'];
        $dest = $keep ? $unit : $to ?? (int)$wo['fabric_source_location_id'];
        if ($dest !== (int)$wo['fabric_source_location_id']) Scope::assert($request, $dest, 'the location the trims go back to');
        if ($dest === $unit && !$keep) throw AppException::businessRule('Choose where the trims go back to.');
        $uid = (int)$request->user['user_id'];
        $done = [];
        foreach ($lines as $l) {
            $vid = (int)$l['variant_id'];
            $qty = round((float)$l['qty'], 3);
            if ($qty <= 0) continue;
            $v = Stock::variant($vid);
            Stock::assertWholeUnits($v, $qty);
            $line = Database::fetch('SELECT * FROM wo_trim_lines WHERE wo_id = ? AND variant_id = ? FOR UPDATE', [$woId, $vid]);
            $atUnit = $line ? round((float)$line['issued_qty'] - (float)$line['returned_qty'] - (float)$line['consumed_qty'], 3) : 0.0;
            if (!$line || $qty > $atUnit + 0.0004) {
                throw AppException::businessRule($v['label'] . ': the unit holds ' . Stock::fmt(max(0.0, $atUnit)) . ' from this work card — it cannot send back ' . Stock::fmt($qty) . '.');
            }
            $rate = WoReservations::materialCost($wo, $vid, true);
            foreach (WoReservations::pickMaterial($wo, $vid, $qty, true) as [$lot, $take]) {
                Stock::move($vid, $unit, $lot, -$take, 'wo_return', 'wo_trim', $woId, (int)$line['id'], $uid, 'on_hand', 'Trims returned from ' . $wo['wo_no'], $rate);
                Stock::move($vid, $dest, $lot, $take, 'wo_return', $keep ? 'unit_spare' : 'wo_trim', $woId, (int)$line['id'], $uid, 'on_hand', 'Trims returned from ' . $wo['wo_no'], $rate);
            }
            Database::execute('UPDATE wo_trim_lines SET returned_qty = returned_qty + ? WHERE id = ?', [$qty, $line['id']]);
            Database::insert('wo_trim_events', ['wo_id' => $woId, 'variant_id' => $vid, 'event' => 'return', 'qty' => $qty, 'location_id' => $dest, 'event_date' => $date, 'created_by' => $uid]);
            if (!$keep) JobworkChallan::settle($woId, $vid, 'returned', $qty, $date, null, $uid);
            $done[] = ['variant_id' => $vid, 'qty' => $qty, 'label' => $v['label']];
        }
        if (!$done) throw AppException::validation(['lines' => 'Enter the quantity of at least one trim']);
        Audit::log($request, 'wo_trims_returned', 'work_orders', $woId, null, ['trims' => array_map(fn($d) => [$d['label'], $d['qty']], $done)]);
        return $done;
    }

    /** At close: what the unit still holds of the card's trims was used up in the pieces. */
    public static function consumeRemaining(Request $request, array $wo, string $date): float
    {
        $lines = Database::fetchAll('SELECT variant_id, issued_qty - returned_qty - consumed_qty AS qty FROM wo_trim_lines WHERE wo_id = ? AND issued_qty > returned_qty + consumed_qty FOR UPDATE', [(int)$wo['id']]);
        return self::consume($request, $wo, $lines, $date);
    }

    /** Record the unit's actual trim use on a partial receipt, instead of assuming all issued trims were used. */
    public static function consume(Request $request, array $wo, array $lines, string $date): float
    {
        $woId = (int)$wo['id'];
        $unit = (int)$wo['unit_location_id'];
        $uid = (int)$request->user['user_id'];
        $total = 0.0;
        foreach ($lines as $r) {
            $vid = (int)$r['variant_id'];
            $line = Database::fetch('SELECT * FROM wo_trim_lines WHERE wo_id = ? AND variant_id = ? FOR UPDATE', [$woId, $vid]);
            $left = round((float)$r['qty'], 3);
            if ($left <= 0) continue;
            if (!$line) throw AppException::validation(['used_trims' => 'Only trims issued to this work card can be consumed']);
            foreach (WoReservations::pickMaterial($wo, $vid, $left, true) as [$lot, $take]) {
                Stock::move($vid, $unit, $lot, -$take, 'wo_consume', 'wo_trim', $woId, (int)$line['id'], $uid, 'on_hand', 'Trims used — ' . $wo['wo_no'], WoReservations::materialCost($wo, $vid, true));
            }
            Database::execute('UPDATE wo_trim_lines SET consumed_qty = consumed_qty + ? WHERE id = ?', [$left, $line['id']]);
            Database::insert('wo_trim_events', ['wo_id' => $woId, 'variant_id' => $vid, 'event' => 'consume', 'qty' => $left, 'location_id' => $unit, 'event_date' => $date, 'created_by' => $uid]);
            JobworkChallan::settle($woId, $vid, 'consumed', $left, $date, null, $uid);
            $total += $left;
        }
        return $total;
    }

    /** Return every trim still owned by this card; already consumed trims stay consumed. */
    /** $keep: they stay at the unit as spare. $limit: no more than this of each. */
    public static function returnRemaining(Request $request, array $wo, string $date, bool $keep = false, ?array $limit = null): void
    {
        $lines = Database::fetchAll('SELECT variant_id, issued_qty - returned_qty - consumed_qty AS qty FROM wo_trim_lines WHERE wo_id = ? AND issued_qty > returned_qty + consumed_qty FOR UPDATE', [(int)$wo['id']]);
        if ($limit !== null) foreach ($lines as &$l) $l['qty'] = min((float)$l['qty'], (float)($limit[(int)$l['variant_id']] ?? 0));
        unset($l);
        if (array_filter(array_column($lines, 'qty'), fn($q) => (float)$q > 0)) self::giveBack($request, $wo, $lines, $date, null, $keep);
    }

    /** The movement log of a card's trims, for the drawer. */
    public static function events(int $woId): array
    {
        return Cast::rows(Database::fetchAll(
            'SELECT e.id, e.variant_id, e.event, e.qty, e.event_date, e.note, l.name AS location_name, u.name AS created_by_name, ' . Stock::LABEL_SQL . ' AS label
               FROM wo_trim_events e JOIN item_variants v ON v.id = e.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN locations l ON l.id = e.location_id LEFT JOIN users u ON u.user_id = e.created_by
              WHERE e.wo_id = ? ORDER BY e.id', [$woId]
        ), ['qty'], [], ['variant_id']);
    }
}
