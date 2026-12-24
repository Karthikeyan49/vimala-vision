<?php
declare(strict_types=1);

/**
 * PR-e Rework, seconds and scrap.
 *
 * At a job-card receipt the rejected pieces get a disposition:
 *   rework   stays with the unit as rework pending on the job card; it comes back later as good pieces (or seconds, or scrap)
 *   seconds  received into the receiving location's quarantine bucket, to be restocked or written off
 *   scrap    only recorded — the pieces never enter stock
 * Rejected pieces with no disposition behave as before (recorded, nothing else). Pieces already in stock that are
 * found defective can be sent back to the unit for rework (movement type rework_out).
 */
final class WoRework
{
    /** The per-line dispositions of a receipt request, checked against the rejected pieces. */
    public static function readLine(Input $li, float $rejected): array
    {
        $d = [
            'rework' => $li->num('rework_qty', false, 0) ?? 0.0,
            'seconds' => $li->num('seconds_qty', false, 0) ?? 0.0,
            'scrap' => $li->num('scrap_qty', false, 0) ?? 0.0,
        ];
        if (array_sum($d) - $rejected > 0.0004) {
            $li->fail('rejected_qty', 'Rework + seconds + scrap (' . Stock::fmt(array_sum($d)) . ') is more than the rejected pieces (' . Stock::fmt($rejected) . ')');
        }
        return $d;
    }

    /**
     * Apply a receipt line's dispositions. Rework stays with the unit (counted on the work-order line), seconds go to
     * quarantine at $dest, scrap is counted.
     */
    public static function applyAtReceipt(Request $request, array $wo, int $variantId, array $d, int $receiptId, int $dest, ?int $uid): void
    {
        $woId = (int)$wo['id'];
        $v = Stock::variant($variantId);
        foreach ($d as $q) Stock::assertWholeUnits($v, (float)$q);
        if ($d['rework'] > 0) {
            Database::execute('UPDATE work_order_lines SET rework_qty = rework_qty + ? WHERE wo_id = ? AND variant_id = ?', [$d['rework'], $woId, $variantId]);
            Stock::move($variantId, (int)$wo['unit_location_id'], '', $d['rework'], 'wo_output', 'wo_rework_wip', $woId, $receiptId, $uid, 'on_hand', 'Kept for rework — ' . $wo['wo_no'], Valuation::outputUnitCost($variantId, $woId));
        }
        if ($d['seconds'] > 0) {
            Database::execute('UPDATE work_order_lines SET seconds_qty = seconds_qty + ? WHERE wo_id = ? AND variant_id = ?', [$d['seconds'], $woId, $variantId]);
            Stock::move($variantId, $dest, '', $d['seconds'], 'wo_output', 'wo_receipt', $receiptId, $woId, $uid, 'quarantine', 'Seconds from ' . $wo['wo_no']);
        }
        if ($d['scrap'] > 0) Database::execute('UPDATE work_order_lines SET scrap_pcs = scrap_pcs + ? WHERE wo_id = ? AND variant_id = ?', [$d['scrap'], $woId, $variantId]);
        Database::execute('UPDATE wo_receipt_lines SET rework_qty = ?, seconds_qty = ?, scrap_pcs = ? WHERE receipt_id = ? AND variant_id = ?', [$d['rework'], $d['seconds'], $d['scrap'], $receiptId, $variantId]);
    }

    /** Pieces still with the unit for rework, per size. */
    public static function pending(int $woId): array
    {
        return Cast::rows(Database::fetchAll(
            'SELECT l.variant_id, v.size, v.variant_sku, (l.rework_qty - l.rework_done) AS pending, l.rework_qty, l.rework_done,
                    l.seconds_qty, l.seconds_cleared, l.scrap_pcs,
                    sv.id AS seconds_variant_id, sv.variant_sku AS seconds_sku, sv.stock_grade AS seconds_grade
               FROM work_order_lines l
               JOIN item_variants v ON v.id = l.variant_id
               LEFT JOIN item_variants sv ON sv.first_quality_variant_id = l.variant_id
              WHERE l.wo_id = ? AND (l.rework_qty > 0 OR l.seconds_qty > 0 OR l.scrap_pcs > 0)
              ORDER BY v.sort_order, v.id', [$woId]
        ), ['pending', 'rework_qty', 'rework_done', 'seconds_qty', 'seconds_cleared', 'scrap_pcs'], [], ['variant_id', 'seconds_variant_id']);
    }

    public static function reworkPending(int $woId): float
    {
        return (float)Database::value('SELECT COALESCE(SUM(rework_qty - rework_done), 0) FROM work_order_lines WHERE wo_id = ?', [$woId]);
    }

    public static function secondsPending(int $woId): float
    {
        return (float)Database::value('SELECT COALESCE(SUM(seconds_qty - seconds_cleared), 0) FROM work_order_lines WHERE wo_id = ?', [$woId]);
    }

    /**
     * Rework comes back: each size says how many are now good, how many only seconds, how many scrap.
     * @param array<int, array{variant_id:int, good:float, seconds:float, scrap:float}> $lines
     * @return array{good: float, seconds: float, scrap: float}
     */
    public static function receiveRework(Request $request, array $wo, array $lines, string $date, int $dest, ?string $note): array
    {
        $woId = (int)$wo['id'];
        $uid = (int)$request->user['user_id'];
        $unit = (int)$wo['unit_location_id'];
        $isJobWork = ($wo['work_type'] ?? '') === 'job_work' && JobworkChallan::party($unit) !== null;
        $jobRate = isset($wo['job_rate']) && $wo['job_rate'] !== null && (float)$wo['job_rate'] > 0 ? round((float)$wo['job_rate'], 2) : null;
        $sum = ['good' => 0.0, 'seconds' => 0.0, 'scrap' => 0.0];
        $newCodes = [];
        foreach ($lines as $l) {
            $vid = (int)$l['variant_id'];
            $total = $l['good'] + $l['seconds'] + $l['scrap'];
            if ($total <= 0) continue;
            $v = Stock::variant($vid);
            foreach ([$l['good'], $l['seconds'], $l['scrap']] as $q) Stock::assertWholeUnits($v, $q);
            $wl = Database::fetch('SELECT * FROM work_order_lines WHERE wo_id = ? AND variant_id = ? FOR UPDATE', [$woId, $vid]);
            $pending = $wl ? round((float)$wl['rework_qty'] - (float)$wl['rework_done'], 3) : 0.0;
            if ($total > $pending + 0.0004) {
                throw AppException::businessRule($v['label'] . ': ' . Stock::fmt($pending) . ' pieces are with the unit for rework — you cannot receive ' . Stock::fmt($total) . '.');
            }
            $sentRow = Database::fetch('SELECT sent_back_pending, untracked_pending FROM wo_rework_sent_pending WHERE wo_id = ? AND variant_id = ? FOR UPDATE', [$woId, $vid]);
            // Rework pending before adjustments were tracked (migration 042) resolves first, with no adjustment:
            // its origin (unpaid receipt reject or paid sent-back piece) is unknown.
            $untracked = $sentRow ? min($pending, max(0.0, round((float)$sentRow['untracked_pending'], 3))) : 0.0;
            $sentPending = $sentRow ? min($pending - $untracked, max(0.0, round((float)$sentRow['sent_back_pending'], 3))) : 0.0;
            $rejectPending = max(0.0, round($pending - $untracked - $sentPending, 3));
            $rejectsBefore = $rejectPending;
            $rejectsGood = 0.0;
            $sentReturned = $sentScrapped = 0.0;
            $goodCodes = $l['good_piece_codes'] ?? [];
            $disposedCodes = $l['disposed_piece_codes'] ?? [];
            $codedPending = (int)Database::value("SELECT COUNT(*) FROM piece_barcodes p WHERE p.wo_id = ? AND p.variant_id = ?
                AND p.status = 'quarantine' AND (SELECT e.event_type FROM piece_barcode_events e WHERE e.piece_barcode_id = p.id
                AND (e.from_status IS NULL OR e.from_status <> e.to_status) ORDER BY e.id DESC LIMIT 1) = 'rework_sent'", [$woId, $vid]);
            $requiredCodes = max(0.0, $total - max(0.0, $pending - $codedPending));
            if (count($goodCodes) + count($disposedCodes) < $requiredCodes || count($goodCodes) > $l['good'] ||
                count($disposedCodes) > $l['scrap'] + $l['seconds'] || array_intersect($goodCodes, $disposedCodes)) {
                throw AppException::validation(['piece_codes' => 'Scan the exact pieces accepted or disposed from this rework before posting.']);
            }
            $transitions = PieceBarcodes::receiveFromRework($request, $woId, $vid, $dest, count($goodCodes), count($disposedCodes), $goodCodes, $disposedCodes);
            $restored = count($transitions['restored']);
            $legacy = ['good' => 0.0, 'seconds' => 0.0, 'scrap' => 0.0];
            $left = $untracked;
            foreach (['good', 'seconds', 'scrap'] as $k) {
                $legacy[$k] = min((float)$l[$k], $left);
                $left = round($left - $legacy[$k], 3);
            }
            $untracked = $left;
            // Only this card's initial rejects / sent-back pieces are WIP; another card's goods are untouched.
            $unitCost = Valuation::outputUnitCost($vid, $woId);
            $fromUnit = min($total, WoReservations::reworkAtUnit($woId, $vid, $unit));
            $unitGood = min($fromUnit, $l['good']);
            $unitSec = min(round($fromUnit - $unitGood, 3), $l['seconds']);
            $unitScrap = round($fromUnit - $unitGood - $unitSec, 3);
            $unitGoodRestored = min($unitGood, $restored);
            $unitGoodNew = round($unitGood - $unitGoodRestored, 3);
            if ($unitGoodRestored > 0) {
                Stock::move($vid, $unit, '', -$unitGoodRestored, 'wo_output', 'wo_rework_wip', $woId, (int)$wl['id'], $uid, 'on_hand', 'Reworked out — ' . $wo['wo_no'], $unitCost);
            }
            if ($unitGoodNew > 0) {
                Stock::move($vid, $unit, '', -$unitGoodNew, 'wo_output', 'wo_rework_wip', $woId, (int)$wl['id'], $uid, 'on_hand', 'Reworked out — ' . $wo['wo_no'], $unitCost);
            }
            if ($unitSec > 0) {
                Stock::move($vid, $unit, '', -$unitSec, 'wo_output', 'wo_rework_wip', $woId, (int)$wl['id'], $uid, 'on_hand', 'Reworked to seconds — ' . $wo['wo_no'], $unitCost);
            }
            if ($unitScrap > 0) {
                Stock::move($vid, $unit, '', -$unitScrap, 'wo_scrap', 'wo_rework_wip', $woId, (int)$wl['id'], $uid, 'on_hand', 'Scrapped in rework — ' . $wo['wo_no'], $unitCost);
            }
            Database::execute('UPDATE work_order_lines SET rework_done = rework_done + ?, good_qty = good_qty + ?, seconds_qty = seconds_qty + ?, scrap_pcs = scrap_pcs + ? WHERE wo_id = ? AND variant_id = ?',
                [$total, $l['good'], $l['seconds'], $l['scrap'], $woId, $vid]);
            // Attribution: good counts against sent-back pieces first; seconds/scrap count against receipt rejects first.
            if ($l['good'] > 0) {
                $new = $l['good'] - $restored;
                if ($restored) Stock::move($vid, $dest, '', $restored, 'wo_output', 'work_order', $woId, (int)$wl['id'], $uid, 'on_hand', 'Reworked, from ' . $wo['wo_no'], $unitCost);
                if ($new > 0) {
                    Stock::move($vid, $dest, '', $new, 'wo_output', 'work_order', $woId, (int)$wl['id'], $uid, ($logo = $wo['issue_kind'] !== 'goods' && LogoStock::needed($vid)) ? 'on_hand' : PurchaseController::acceptBucket($vid), 'Reworked, from ' . $wo['wo_no'], $unitCost);
                    if ($logo) LogoStock::hold($vid, $dest, (float)$new);
                    $newCodes[$vid] = ($newCodes[$vid] ?? 0) + $new;
                }
                $eid = Database::insert('wo_rework_events', ['wo_id' => $woId, 'variant_id' => $vid, 'event' => 'rework_good', 'qty' => $l['good'], 'location_id' => $dest, 'event_date' => $date, 'note' => $note, 'created_by' => $uid]);
                $tracked = round((float)$l['good'] - $legacy['good'], 3);
                $fromSent = min($tracked, $sentPending);
                $sentPending = round($sentPending - $fromSent, 3);
                $fromReject = round($tracked - $fromSent, 3);
                $rejectsGood = $fromReject;
                $sentReturned = $fromSent + $legacy['good'];
                $rejectPending = max(0.0, round($rejectPending - $fromReject, 3));
                if ($isJobWork && $fromReject > 0.0004) self::recordAdjustment($woId, $vid, $eid, $fromReject, $jobRate);
            }
            if ($l['seconds'] > 0) {
                Stock::move($vid, $dest, '', $l['seconds'], 'wo_output', 'work_order', $woId, (int)$wl['id'], $uid, 'quarantine', 'Seconds after rework, from ' . $wo['wo_no']);
            }
            foreach ([['seconds', 'rework_seconds', $dest], ['scrap', 'rework_scrap', null]] as [$key, $evName, $evLoc]) {
                $q = (float)$l[$key];
                if ($q <= 0) continue;
                $eid = Database::insert('wo_rework_events', ['wo_id' => $woId, 'variant_id' => $vid, 'event' => $evName, 'qty' => $q, 'location_id' => $evLoc, 'event_date' => $date, 'note' => $note, 'created_by' => $uid]);
                $q = round($q - $legacy[$key], 3);
                $fromReject = min($q, $rejectPending);
                $rejectPending = max(0.0, round($rejectPending - $fromReject, 3));
                $fromSent = round($q - $fromReject, 3);
                $sentPending = max(0.0, round($sentPending - $fromSent, 3));
                if ($key === 'seconds') $sentReturned += $fromSent + $legacy[$key];
                else $sentScrapped = $fromSent + $legacy[$key];
                if ($isJobWork && $fromSent > 0.0004) self::recordAdjustment($woId, $vid, $eid, -$fromSent, $jobRate);
            }
            if ($sentRow) {
                Database::execute('UPDATE wo_rework_sent_pending SET sent_back_pending = ?, untracked_pending = ? WHERE wo_id = ? AND variant_id = ?', [$sentPending, $untracked, $woId, $vid]);
            }
            // A rework challan (pieces sent back to an outside job worker) is settled by what comes back.
            if ($isJobWork && $rejectsBefore > $rejectPending) {
                self::resolveReceiptRework($woId, $vid, $rejectsBefore, $rejectsGood, $rejectsBefore - $rejectPending - $rejectsGood, $date, $uid);
            }
            JobworkChallan::settle($woId, $vid, 'returned', $sentReturned, $date, null, $uid, 'Reworked pieces received', 'rework');
            JobworkChallan::settle($woId, $vid, 'scrap', $sentScrapped, $date, null, $uid, 'Scrapped after rework', 'rework');
            $sum['good'] += $l['good'];
            $sum['seconds'] += $l['seconds'];
            $sum['scrap'] += $l['scrap'];
        }
        if (array_sum($sum) <= 0) throw AppException::validation(['lines' => 'Enter the pieces that came back, or were scrapped, for at least one size']);
        PieceBarcodes::generateForJobWork($request, $woId, null, $dest, $newCodes);
        Audit::log($request, 'wo_rework_received', 'work_orders', $woId, null, $sum + ['date' => $date]);
        // Pieces back as good may complete the card.
        $good = (float)Database::value('SELECT COALESCE(SUM(good_qty), 0) FROM work_order_lines WHERE wo_id = ?', [$woId]);
        if ($wo['status'] === 'part_received' && $good + 0.0005 >= (float)$wo['planned_pcs'] &&
            !Database::value('SELECT 1 FROM work_order_lines WHERE wo_id = ? AND planned_qty > good_qty + 0.0005 LIMIT 1', [$woId])) {
            Database::execute("UPDATE work_orders SET status = 'completed', version = version + 1 WHERE id = ?", [$woId]);
        }
        else Database::execute('UPDATE work_orders SET version = version + 1 WHERE id = ?', [$woId]);
        return $sum;
    }

    /** Resolve initial rejects in receipt order so recovery retains its original challan. */
    private static function resolveReceiptRework(int $woId, int $vid, float $pending, float $good, float $disposed, string $date, int $uid): void
    {
        $receipts = Database::fetchAll("SELECT l.id, l.receipt_id, l.rework_qty, l.rework_resolved_qty
            FROM wo_receipt_lines l JOIN wo_receipts r ON r.id = l.receipt_id
            WHERE r.wo_id = ? AND l.variant_id = ? AND l.rework_qty > 0 ORDER BY l.id FOR UPDATE", [$woId, $vid]);
        $legacyDone = max(0.0, array_sum(array_column($receipts, 'rework_qty')) - array_sum(array_column($receipts, 'rework_resolved_qty')) - $pending);
        foreach ($receipts as $r) {
            $done = $r['rework_resolved_qty'] === null ? min($legacyDone, (float)$r['rework_qty']) : (float)$r['rework_resolved_qty'];
            if ($r['rework_resolved_qty'] === null) $legacyDone -= $done;
            $room = (float)$r['rework_qty'] - $done;
            $recovered = min($good, $room);
            $lost = min($disposed, $room - $recovered);
            $good -= $recovered;
            $disposed -= $lost;
            if ($recovered > 0) JobworkChallan::finishedRework($woId, (int)$r['receipt_id'], $vid, $recovered, $date, $uid);
            if ($r['rework_resolved_qty'] === null || $recovered + $lost > 0) {
                Database::update('wo_receipt_lines', ['rework_resolved_qty' => $done + $recovered + $lost], ['id' => $r['id']]);
            }
        }
    }

    /**
     * Seconds clear from quarantine into a separately labelled grade or are written off.
     * @param array<int, array{variant_id:int, qty:float}> $lines
     */
    public static function resolveSeconds(Request $request, array $wo, array $lines, string $action, int $locationId, string $date, ?string $reason): float
    {
        $woId = (int)$wo['id'];
        $uid = (int)$request->user['user_id'];
        Scope::assert($request, $locationId, 'the location holding the seconds');
        $total = 0.0;
        $secondsGoods = [];
        foreach ($lines as $l) {
            $vid = (int)$l['variant_id'];
            $qty = round((float)$l['qty'], 3);
            if ($qty <= 0) continue;
            $v = Stock::variant($vid);
            Stock::assertWholeUnits($v, $qty);
            $wl = Database::fetch('SELECT * FROM work_order_lines WHERE wo_id = ? AND variant_id = ? FOR UPDATE', [$woId, $vid]);
            $pending = $wl ? round((float)$wl['seconds_qty'] - (float)$wl['seconds_cleared'], 3) : 0.0;
            if ($qty > $pending + 0.0004) {
                throw AppException::businessRule($v['label'] . ': only ' . Stock::fmt($pending) . ' seconds from this work card are waiting — you cannot clear ' . Stock::fmt($qty) . '.');
            }
            $heldHere = (float)Database::value(
                "SELECT COALESCE(SUM(m.qty), 0) FROM stock_movements m WHERE m.variant_id = ? AND m.location_id = ? AND m.bucket = 'quarantine'
                    AND ((m.source_type = 'wo_receipt' AND m.source_line_id = ?) OR (m.source_type = 'work_order' AND m.source_id = ? AND m.source_line_id = ?))",
                [$vid, $locationId, $woId, $woId, $wl['id']]
            );
            if ($qty > $heldHere + 0.0004) throw AppException::businessRule('The selected location does not hold those seconds from this Work Card.');
            $rate = Valuation::outputUnitCost($vid, $woId);
            if ($action !== 'restock') Stock::assertLossAuthorized($request, $rate === null ? null : $rate * $qty);
            Stock::move($vid, $locationId, '', -$qty, $action === 'restock' ? 'wo_output' : 'wo_scrap', 'work_order', $woId, (int)$wl['id'], $uid, 'quarantine',
                ($action === 'restock' ? 'Seconds restocked' : 'Seconds written off') . ' — ' . $wo['wo_no'] . ($reason ? ': ' . $reason : ''), $rate);
            if ($action === 'restock') {
                $seconds = self::secondsVariant($vid);
                Stock::move($seconds, $locationId, '', $qty, 'wo_output', 'work_order', $woId, (int)$wl['id'], $uid, 'on_hand',
                    'Seconds restocked — ' . $wo['wo_no'], $rate);
                $secondsGoods[$seconds] = ($secondsGoods[$seconds] ?? 0) + $qty;
            }
            Database::execute('UPDATE work_order_lines SET seconds_cleared = seconds_cleared + ? WHERE id = ?', [$qty, $wl['id']]);
            Database::insert('wo_rework_events', ['wo_id' => $woId, 'variant_id' => $vid, 'event' => $action === 'restock' ? 'seconds_restock' : 'seconds_write_off', 'qty' => $qty, 'location_id' => $locationId, 'event_date' => $date, 'note' => $reason, 'created_by' => $uid]);
            $total += $qty;
        }
        if ($total <= 0) throw AppException::validation(['lines' => 'Enter the quantity of at least one size']);
        if ($secondsGoods) PieceBarcodes::resolveWorkCardSeconds($request, $woId, $locationId, $secondsGoods);
        Audit::log($request, $action === 'restock' ? 'wo_seconds_restocked' : 'wo_seconds_written_off', 'work_orders', $woId, null,
            ['qty' => $total, 'reason' => $reason, 'graded_variants' => $secondsGoods]);
        return $total;
    }

    private static function secondsVariant(int $vid): int
    {
        $first = Database::fetch('SELECT v.*, i.name, i.item_type, i.category, i.uom, i.tax_rate, i.hsn_code
            FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ? FOR UPDATE', [$vid]);
        $existing = Database::value('SELECT id FROM item_variants WHERE first_quality_variant_id = ? FOR UPDATE', [$vid]);
        if ($existing) return (int)$existing;
        $sku = 'SECONDS-' . $vid;
        // Keep this grade outside the active first-quality catalogue. POS can opt in with an explicit price.
        $item = Database::insert('items', ['sku' => $sku, 'name' => mb_substr('Seconds · ' . $first['name'], 0, 160),
            'item_type' => $first['item_type'], 'category' => $first['category'], 'uom' => $first['uom'], 'tax_rate' => $first['tax_rate'],
            'hsn_code' => $first['hsn_code'], 'is_active' => 0, 'barcode_per_piece' => 1]);
        return Database::insert('item_variants', ['item_id' => $item, 'variant_sku' => $sku, 'size' => $first['size'],
            'colour' => $first['colour'], 'tier' => $first['tier'], 'stock_grade' => 'seconds', 'first_quality_variant_id' => $vid]);
    }

    /**
     * Finished pieces found defective in stock go back to the unit that made them (movement rework_out).
     * They stop counting as good on the job card and wait there as rework; an outside job worker gets a rework challan.
     * @param array<int, array{variant_id:int, qty:float}> $lines
     */
    public static function sendBack(Request $request, array $wo, array $lines, int $fromLocation, string $date, string $reason): array
    {
        $woId = (int)$wo['id'];
        $uid = (int)$request->user['user_id'];
        $unit = (int)$wo['unit_location_id'];
        Scope::assert($request, $fromLocation, 'the location holding the pieces');
        if ($fromLocation === $unit) throw AppException::businessRule('The pieces are already at the unit.');
        $total = 0.0;
        $challan = [];
        foreach ($lines as $l) {
            $vid = (int)$l['variant_id'];
            $qty = round((float)$l['qty'], 3);
            if ($qty <= 0) continue;
            $v = Stock::variant($vid);
            Stock::assertWholeUnits($v, $qty);
            $wl = Database::fetch('SELECT * FROM work_order_lines WHERE wo_id = ? AND variant_id = ? FOR UPDATE', [$woId, $vid]);
            if (!$wl) throw AppException::validation(['lines' => $v['label'] . ' is not a size of this work card']);
            if ($qty > (float)$wl['good_qty'] + 0.0004) {
                throw AppException::businessRule($v['label'] . ': this work card delivered ' . Stock::fmt((float)$wl['good_qty']) . ' good pieces — you cannot send back ' . Stock::fmt($qty) . '.');
            }
            $codes = $l['piece_codes'] ?? [];
            $labelled = (int)Database::value("SELECT COUNT(*) FROM piece_barcodes WHERE wo_id = ? AND variant_id = ? AND location_id = ? AND status = 'in_stock'",
                [$woId, $vid, $fromLocation]);
            if (!$codes && $labelled > 0) throw AppException::validation(['piece_codes' => 'Scan the exact labelled pieces sent for rework.']);
            PieceBarcodes::sendBackForRework($request, $woId, $vid, $fromLocation, $qty, $codes);
            Stock::move($vid, $fromLocation, '', -$qty, 'rework_out', 'work_order', $woId, (int)$wl['id'], $uid, 'on_hand', 'Back for rework — ' . $wo['wo_no'] . ': ' . $reason);
            Stock::move($vid, $unit, '', $qty, 'rework_out', 'work_order', $woId, (int)$wl['id'], $uid, 'on_hand', 'For rework — ' . $wo['wo_no']);
            Database::execute('UPDATE work_order_lines SET good_qty = good_qty - ?, rework_qty = rework_qty + ? WHERE id = ?', [$qty, $qty, $wl['id']]);
            Database::insert('wo_rework_events', ['wo_id' => $woId, 'variant_id' => $vid, 'event' => 'sent_back', 'qty' => $qty, 'location_id' => $fromLocation, 'event_date' => $date, 'note' => $reason, 'created_by' => $uid]);
            $sentRow = Database::fetch('SELECT sent_back_pending FROM wo_rework_sent_pending WHERE wo_id = ? AND variant_id = ? FOR UPDATE', [$woId, $vid]);
            if ($sentRow) {
                Database::execute('UPDATE wo_rework_sent_pending SET sent_back_pending = sent_back_pending + ? WHERE wo_id = ? AND variant_id = ?', [$qty, $woId, $vid]);
            } else {
                Database::insert('wo_rework_sent_pending', ['wo_id' => $woId, 'variant_id' => $vid, 'sent_back_pending' => $qty]);
            }
            $challan[] = ['variant_id' => $vid, 'qty' => $qty, 'wo_issue_id' => null];
            $total += $qty;
        }
        if ($total <= 0) throw AppException::validation(['lines' => 'Enter the quantity of at least one size']);
        $cid = JobworkChallan::create($request, $wo, $challan, $date, 'rework', $reason);
        if ($cid) Database::execute('UPDATE wo_rework_events SET challan_id = ? WHERE wo_id = ? AND challan_id IS NULL AND event = \'sent_back\' AND event_date = ?', [$cid, $woId, $date]);
        $good = (float)Database::value('SELECT COALESCE(SUM(good_qty), 0) FROM work_order_lines WHERE wo_id = ?', [$woId]);
        if ($wo['status'] === 'completed' && $good + 0.0005 < (float)$wo['planned_pcs']) Database::execute("UPDATE work_orders SET status = 'part_received', version = version + 1 WHERE id = ?", [$woId]);
        else Database::execute('UPDATE work_orders SET version = version + 1 WHERE id = ?', [$woId]);
        Audit::log($request, 'wo_sent_back_for_rework', 'work_orders', $woId, null, ['qty' => $total, 'reason' => $reason, 'from' => $fromLocation, 'challan_id' => $cid]);
        return ['qty' => $total, 'challan_id' => $cid];
    }

    public static function events(int $woId): array
    {
        return Cast::rows(Database::fetchAll(
            'SELECT e.id, e.variant_id, e.event, e.qty, e.event_date, e.note, e.challan_id, l.name AS location_name, u.name AS created_by_name, ' . Stock::LABEL_SQL . ' AS label
               FROM wo_rework_events e JOIN item_variants v ON v.id = e.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN locations l ON l.id = e.location_id LEFT JOIN users u ON u.user_id = e.created_by
              WHERE e.wo_id = ? ORDER BY e.id', [$woId]
        ), ['qty'], [], ['variant_id', 'challan_id']);
    }

    /** Record a signed job-work billing adjustment linked to a rework event. */
    private static function recordAdjustment(int $woId, int $vid, int $eventId, float $pcs, ?float $rate): void
    {
        $pcs = round($pcs, 3);
        if (abs($pcs) <= 0.0004) return;
        Database::insert('job_work_adjustments', [
            'wo_id' => $woId,
            'variant_id' => $vid,
            'rework_event_id' => $eventId,
            'pcs' => $pcs,
            'rate' => $rate,
            'amount' => $rate !== null ? round($pcs * $rate, 2) : null,
        ]);
    }
}
