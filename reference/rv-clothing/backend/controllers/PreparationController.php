<?php
declare(strict_types=1);

/**
 * Goods waiting to be labelled (developer brief v2 I5; PRD-02, FG-02, FG-05, FG-07; database/025_inventory_v2.sql).
 *
 * An item marked "needs labelling" (white-label goods sold under our brand) is received into the **preparation**
 * bucket: it is at the location but not for sale. *Mark ready* moves a quantity from preparation to the shelf with
 * who did it and when — the quantity never changes, so relabelling can never add stock. The supplier stays the
 * source on the receipt; the brand is only how it is sold.
 *
 *   GET  /stock/preparation?location_id=&search=   what waits, per variant and location, and the recent "ready" entries
 *   POST /stock/preparation { location_id, variant_id, lot_no?, label_job_id?, qty, staff_id?, prepared_on?, note? }
 */
class PreparationController
{
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE b.preparation > 0';
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND b.location_id = ?'; $params[] = $loc; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (i.name LIKE ? OR v.variant_sku LIKE ? OR i.brand LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        $where .= Scope::sql($request->user, 'b.location_id', $params);
        $rows = Cast::rows(Database::fetchAll(
            'SELECT b.variant_id, b.location_id, b.lot_no, b.preparation AS qty, l.name AS location_name, i.name AS item_name, i.brand, i.uom, v.variant_sku, v.barcode,
                    ' . Stock::LABEL_SQL . ' AS label,
                    NULL AS waiting_since
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = b.location_id' . $where . '
              ORDER BY i.name', $params), ['qty'], [], ['variant_id', 'location_id']);
        foreach ($rows as &$row) {
            self::originOf($row);
            $job = self::activeJobFor($row);
            $row['label_job'] = $job ? [
                'id' => (int)$job['id'],
                'job_no' => $job['job_no'],
                'status' => $job['status'],
                'labels' => (int)$job['labels'],
                'ready_qty' => $job['ready_qty'] ?? 0,
            ] : null;
        }
        unset($row);
        // Longest waiting first.
        usort($rows, fn($a, $b) => [(string)$a['waiting_since'], (string)$a['item_name']] <=> [(string)$b['waiting_since'], (string)$b['item_name']]);
        $byUom = [];
        foreach ($rows as $row) {
            $u = (string)($row['uom'] ?? 'pc');
            $byUom[$u] = round(($byUom[$u] ?? 0.0) + (float)$row['qty'], 3);
        }
        $totalsByUom = [];
        foreach ($byUom as $u => $q) {
            $totalsByUom[] = ['uom' => $u, 'qty' => $q];
        }
        $rp = [];
        $recent = Cast::rows(Database::fetchAll(
            'SELECT sp.*, i.uom, l.name AS location_name, st.name AS staff_name, u.name AS created_by_name, ' . Stock::LABEL_SQL . ' AS label
               FROM stock_preparations sp JOIN locations l ON l.id = sp.location_id JOIN item_variants v ON v.id = sp.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN staff st ON st.id = sp.staff_id LEFT JOIN users u ON u.user_id = sp.created_by WHERE 1 = 1' . Scope::sql($request->user, 'sp.location_id', $rp) . '
              ORDER BY sp.id DESC LIMIT 30', $rp), ['qty'], [], ['location_id', 'variant_id', 'staff_id', 'created_by']);
        Response::success([
            'waiting' => $rows,
            'logo' => self::logoRows($request, $loc, $search),
            'recent' => $recent,
            'total' => round(array_sum(array_column($rows, 'qty')), 3),
            'totals_by_uom' => $totalsByUom,
        ]);
    }

    /** Stitched pieces held until their logo is done. */
    private static function logoRows(Request $request, int $loc, string $search): array
    {
        $params = [];
        $where = ' WHERE p.qty > 0';
        if ($loc) { $where .= ' AND p.location_id = ?'; $params[] = $loc; }
        if ($search !== '') { $where .= ' AND (i.name LIKE ? OR v.variant_sku LIKE ?)'; array_push($params, "%$search%", "%$search%"); }
        $where .= Scope::sql($request->user, 'p.location_id', $params);
        return Cast::rows(Database::fetchAll('SELECT p.variant_id, p.location_id, p.qty, l.name AS location_name, i.uom, v.variant_sku, ' . Stock::LABEL_SQL . ' AS label
            FROM logo_pending p JOIN item_variants v ON v.id = p.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = p.location_id' . $where . ' ORDER BY i.name, v.sort_order', $params), ['qty'], [], ['variant_id', 'location_id']);
    }

    /** POST /stock/logo-done { variant_id, location_id, qty } — the logo was put on here: the pieces can be sold (or go to labelling). */
    public function logoDone(Request $request): void
    {
        $in = new Input($request->body());
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $qty = $in->qty('qty', true, false, 'Pieces');
        $in->done();
        Scope::assert($request, $loc);
        Idempotency::run($request, 'stock.logo_done', function () use ($request, $vid, $loc, $qty) {
            $v = Stock::variant($vid);
            Stock::assertWholeUnits($v, $qty);
            $have = LogoStock::waiting($vid, $loc);
            if ($qty > $have + 0.0005) throw AppException::businessRule('Only ' . Stock::fmt($have) . ' of ' . $v['label'] . ' wait for a logo here.');
            LogoStock::release($vid, $loc, $qty);
            $uid = (int)$request->user['user_id'];
            if (PurchaseController::acceptBucket($vid) === 'preparation') {
                foreach (Stock::pickLots($vid, $loc, $qty) as [$lot, $take]) {
                    Stock::move($vid, $loc, $lot, -$take, 'prep_ready', 'logo_done', $vid, null, $uid, 'on_hand', 'Logo done, now to label');
                    Stock::move($vid, $loc, $lot, $take, 'prep_ready', 'logo_done', $vid, null, $uid, 'preparation', 'Logo done, now to label');
                }
            } else {
                Database::beforeCommit("waiting-orders:$vid:$loc", fn() => OrderFlow::allocate($vid, $loc, null, [], $uid));
            }
            Audit::log($request, 'logo_done', 'item_variants', $vid, null, ['location_id' => $loc, 'qty' => $qty]);
            return [['waiting' => LogoStock::waiting($vid, $loc)], Stock::fmt($qty) . ' of ' . $v['label'] . ' ready', 201];
        }, true);
    }

    /**
     * What is waiting here came from the NEWEST arrivals into preparation (stock is labelled oldest first), so the
     * date and the source belong to those arrivals — not to the item's whole history. A purchase shows its supplier;
     * a work card's finished goods or reworked pieces show the card.
     */
    private static function originOf(array &$row): void
    {
        $row['supplier_name'] = null;
        $row['source_label'] = null;
        $row['source_type'] = null;
        $row['source_id'] = null;
        $row['source_ref'] = null;
        $row['waiting_since'] = null;
        $moves = Database::fetchAll(
            "SELECT qty, moved_at, source_type, source_id FROM stock_movements
              WHERE variant_id = ? AND location_id = ? AND lot_no = ? AND bucket = 'preparation' AND qty > 0 ORDER BY id DESC",
            [$row['variant_id'], $row['location_id'], $row['lot_no']]);
        $left = (float)$row['qty'];
        $newest = true;
        foreach ($moves as $m) {
            if ($left <= 0.0004) break;
            $left -= (float)$m['qty'];
            $row['waiting_since'] = $m['moved_at'];
            if (!$newest) continue;
            $newest = false;
            $id = (int)$m['source_id'];
            if ($m['source_type'] === 'goods_receipt') {
                $gr = Database::fetch('SELECT g.id, g.grn_no, p.name AS supplier_name FROM goods_receipts g JOIN parties p ON p.id = g.supplier_id WHERE g.id = ?', [$id]);
                if ($gr) {
                    $row['supplier_name'] = $gr['supplier_name'];
                    $row['source_type'] = 'goods_receipt';
                    $row['source_id'] = (int)$gr['id'];
                    $row['source_ref'] = (string)$gr['grn_no'];
                }
            } elseif ($m['source_type'] === 'wo_receipt') {
                $wr = Database::fetch('SELECT w.id, w.wo_no FROM wo_receipts r JOIN work_orders w ON w.id = r.wo_id WHERE r.id = ?', [$id]);
                if ($wr) {
                    $row['source_label'] = 'work card ' . $wr['wo_no'];
                    $row['source_type'] = 'work_order';
                    $row['source_id'] = (int)$wr['id'];
                    $row['source_ref'] = (string)$wr['wo_no'];
                }
            } elseif ($m['source_type'] === 'work_order') {
                $wo = Database::fetch('SELECT id, wo_no FROM work_orders WHERE id = ?', [$id]);
                if ($wo) {
                    $row['source_label'] = 'work card ' . $wo['wo_no'];
                    $row['source_type'] = 'work_order';
                    $row['source_id'] = (int)$wo['id'];
                    $row['source_ref'] = (string)$wo['wo_no'];
                }
            }
        }
    }

    /**
     * Latest label job covering currently-waiting preparation stock:
     * - Any unfinished job ('requested','printed','attached') for this variant & location, OR
     * - A 'checked' job that still has unreleased quantity for this variant AND was not checked before this stock arrived.
     */
    private static function activeJobFor(array $stock): ?array
    {
        $vid = (int)$stock['variant_id'];
        $jobs = Database::fetchAll(
            "SELECT j.*,
                    (SELECT COALESCE(SUM(jl2.qty), 0) FROM label_job_lines jl2 WHERE jl2.job_id = j.id) AS labels,
                    LEAST(jl.qty, jl.printed_qty) - COALESCE((
                        SELECT SUM(sm.qty) FROM stock_movements sm
                         WHERE sm.source_type = 'stock_prep' AND sm.source_line_id = j.id
                           AND sm.variant_id = jl.variant_id AND sm.bucket = 'on_hand' AND sm.movement_type = 'prep_ready'
                    ), 0) AS remaining
               FROM label_jobs j
               JOIN label_job_lines jl ON jl.job_id = j.id
              WHERE jl.variant_id = ? AND j.goods_location_id = ? AND j.status <> 'cancelled'
              HAVING j.status <> 'checked' OR remaining > 0.0004
              ORDER BY FIELD(j.status, 'checked', 'attached', 'printed', 'requested'), j.id DESC",
            [$vid, (int)$stock['location_id']]
        );
        $origin = match ($stock['source_type']) {
            'goods_receipt' => 'receipt:' . $stock['source_id'],
            'work_order' => 'job_card:' . $stock['source_id'],
            default => null,
        };
        foreach ($jobs as $job) {
            if ($job['status'] === 'checked') {
                $lots = PreparationStock::coveredLots($job, $vid, (float)$job['remaining'], $stock['lot_no']);
                if ($lots) return $job + ['ready_qty' => round(array_sum(array_column($lots, 'qty')), 3)];
            } elseif (PreparationStock::source($job) === null || PreparationStock::source($job) === $origin) {
                return $job;
            }
        }
        return null;
    }

    public function ready(Request $request): void
    {
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
        $lot = (string)($in->str('lot_no', false, 40) ?? '');
        $qty = $in->qty('qty', true, false, 'Qty ready');
        $jobId = $in->int('label_job_id', false, 1);
        $staff = $in->int('staff_id', false, 1);
        $on = $in->date('prepared_on', false, 'Date') ?? date('Y-m-d');
        $note = $in->str('note', false, 255);
        $in->done();
        Scope::assert($request, $loc);
        Idempotency::run($request, 'stock.preparation', function () use ($request, $loc, $vid, $lot, $qty, $jobId, $staff, $on, $note) {
            $v = Stock::variant($vid);
            Stock::assertWholeUnits($v, $qty);
            // BC-3: Marking preparation stock ready always requires checked label job(s) covering the quantity.
            $jobFilter = $jobId === null ? '' : ' AND j.id = ?';
            $checkedJobs = Database::fetchAll(
                "SELECT j.*, jl.qty, jl.printed_qty
                   FROM label_jobs j
                   JOIN label_job_lines jl ON jl.job_id = j.id
                  WHERE jl.variant_id = ? AND j.goods_location_id = ? AND j.status = 'checked'$jobFilter
                  ORDER BY j.id ASC
                  FOR UPDATE",
                $jobId === null ? [$vid, $loc] : [$vid, $loc, $jobId]
            );
            WoReservations::lockStock($vid, $loc);
            $waiting = Stock::bucket($vid, $loc, $lot, 'preparation');
            if ($qty > $waiting + 0.0005) {
                throw AppException::businessRule(sprintf('Only %s %s of %s is waiting to be prepared here.', Stock::fmt($waiting), $v['uom'], $v['label']));
            }
            $leftToMove = $qty;
            $lastResult = null;
            foreach ($checkedJobs as $cj) {
                $moved = (float)Database::value(
                    "SELECT COALESCE(SUM(sm.qty), 0) FROM stock_movements sm
                      WHERE sm.source_type = 'stock_prep' AND sm.source_line_id = ?
                        AND sm.variant_id = ? AND sm.bucket = 'on_hand' AND sm.movement_type = 'prep_ready' FOR UPDATE",
                    [(int)$cj['id'], $vid]
                );
                $rem = min($leftToMove, round(min((float)$cj['qty'], (float)$cj['printed_qty']) - $moved, 3));
                foreach (PreparationStock::coveredLots($cj, $vid, $rem, $lot, true) as $allocation) {
                    $take = $allocation['qty'];
                    $lastResult = self::markReadyLine($request, $vid, $loc, $allocation, (int)$cj['id'], $staff, $on, $note);
                    $leftToMove = round($leftToMove - $take, 3);
                }
                if ($leftToMove <= 0.0004) break;
            }
            if ($leftToMove > 0.0004) {
                $covered = round($qty - $leftToMove, 3);
                $unchecked = Database::fetch(
                    "SELECT j.id, j.job_no, j.status
                       FROM label_jobs j
                       JOIN label_job_lines jl ON jl.job_id = j.id
                      WHERE jl.variant_id = ? AND j.goods_location_id = ? AND j.status IN ('requested','printed','attached')
                      ORDER BY j.id DESC LIMIT 1",
                    [$vid, $loc]
                );
                if ($unchecked) {
                    throw AppException::invalidState(sprintf('Check label job %s before marking this stock ready.', $unchecked['job_no']));
                }
                throw AppException::invalidState(
                    $covered > 0.0004
                        ? sprintf('Only %s %s covered by a checked label job — queue, print, attach and check labels for the rest first.', Stock::fmt($covered), $v['uom'])
                        : 'Queue a label job, print, attach and check the labels before marking this stock ready.'
                );
            }
            return $lastResult;
        }, true);
    }

    /** Move a prepared quantity from preparation -> on_hand (shared by /stock/preparation and /label-jobs/{id}/mark-ready D-30). */
    public static function markReadyLine(
        Request $request,
        int $vid,
        int $loc,
        array $allocation,
        int $jobId,
        ?int $staff = null,
        ?string $on = null,
        ?string $note = null
    ): array {
        ['lot_no' => $lot, 'qty' => $qty, 'piece_ids' => $pieceIds, 'work_orders' => $workOrders] = $allocation;
        $v = Stock::variant($vid);
        Stock::assertWholeUnits($v, $qty);
        if ($staff && !Database::value('SELECT 1 FROM staff WHERE id = ?', [$staff])) throw AppException::validation(['staff_id' => 'Staff member not found']);
        $waiting = Stock::bucket($vid, $loc, $lot, 'preparation');
        if ($qty > $waiting + 0.0005) throw AppException::businessRule(sprintf('Only %s %s of %s is waiting to be prepared here.', Stock::fmt($waiting), $v['uom'], $v['label']));
        $no = Sequence::next('stock_prep');
        $uid = (int)$request->user['user_id'];
        $id = Database::insert('stock_preparations', [
            'prep_no' => $no,
            'location_id' => $loc,
            'variant_id' => $vid,
            'lot_no' => $lot,
            'qty' => $qty,
            'staff_id' => $staff,
            'prepared_on' => $on ?? date('Y-m-d'),
            'note' => $note,
            'created_by' => $uid,
        ]);
        // Out of preparation, onto the shelf: the same quantity both ways.
        Stock::move($vid, $loc, $lot, -$qty, 'prep_ready', 'stock_prep', $id, $jobId, $uid, 'preparation', "Labelled ($no)");
        Stock::move($vid, $loc, $lot, $qty, 'prep_ready', 'stock_prep', $id, $jobId, $uid, 'on_hand', "Labelled ($no)");
        PieceBarcodes::markPrepared($pieceIds, $loc, $id, $uid);
        foreach ($workOrders as $woId => $released) {
            SalesOrderService::reserveReleasedOutput($request, (int)$woId, $vid, $loc, $released);
        }
        Audit::log($request, 'stock_prepared', 'stock_preparations', $id, null, ['variant_id' => $vid, 'location_id' => $loc, 'qty' => $qty, 'job_id' => $jobId]);
        return [['id' => $id, 'prep_no' => $no, 'qty' => $qty, 'left' => round($waiting - $qty, 3)], sprintf('%s %s of %s ready to sell', Stock::fmt($qty), $v['uom'], $v['label']), 201];
    }

    /** POST /stock/preparation/write-off { location_id, variant_id, lot_no?, qty, reason, piece_codes? } */
    public function writeOff(Request $request): void
    {
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
        $lot = (string)($in->str('lot_no', false, 40) ?? '');
        $qty = $in->qty('qty', true, false, 'Write-off qty');
        $reason = $in->str('reason', true, 255, 'Reason');
        $pieceCodes = PieceBarcodes::parseCodes($in->raw('piece_codes'));
        $in->done();
        Scope::assert($request, $loc);
        Idempotency::run($request, 'preparation.write_off', function () use ($request, $loc, $vid, $lot, $qty, $reason, $pieceCodes) {
            $v = Stock::variant($vid);
            Stock::assertWholeUnits($v, $qty);
            WoReservations::lockStock($vid, $loc);
            $waiting = Stock::bucket($vid, $loc, $lot, 'preparation');
            if ($qty > $waiting + 0.0005) {
                throw AppException::businessRule(sprintf('Only %s %s of %s is in preparation here.', Stock::fmt($waiting), $v['uom'], $v['label']));
            }
            $unitCost = Valuation::bookUnitCost($vid);
            $value = $unitCost !== null ? round($unitCost * $qty, 2) : null;
            $qtyExceeds = $value === null && $qty > Settings::num('adjustment_approval_qty', 50);
            Stock::assertLossAuthorized($request, $value, $qtyExceeds);

            $uid = (int)$request->user['user_id'];
            Stock::move($vid, $loc, $lot, -$qty, 'write_off', 'stock_prep_writeoff', $vid, null, $uid, 'preparation', $reason, $unitCost);
            $voided = PieceBarcodes::voidForPreparationWriteOff($request, $vid, $loc, $qty, $pieceCodes, $reason);
            Audit::log($request, 'preparation_written_off', 'stock_balances', $vid, null, [
                'location_id' => $loc,
                'lot_no' => $lot,
                'qty' => $qty,
                'value' => $value,
                'reason' => $reason,
                'voided_pieces' => $voided,
            ]);
            return [
                ['variant_id' => $vid, 'location_id' => $loc, 'qty' => $qty, 'left' => round($waiting - $qty, 3), 'voided_pieces' => $voided],
                sprintf('%s %s written off from preparation', Stock::fmt($qty), $v['uom']),
            ];
        }, true);
    }
}
