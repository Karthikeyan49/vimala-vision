<?php
declare(strict_types=1);

/**
 * IN-02 Stock Transfers — one movement workflow from request to receipt:
 *   Requested → Dispatched (source on-hand −, destination in-transit +)
 *             → Part/Full Received (destination in-transit −, on-hand +)
 *             → Resolve (missing written off as transit loss), or Cancelled.
 * Checks (blueprint IN-02, BR-09, UAT-04):
 *   • in-transit quantity is available to neither site
 *   • a part receipt and a transit loss need explicit exception resolution
 *   • the same goods are never received twice on a retry (Idempotency-Key)
 *   • origin and destination differ
 */
class TransferController
{
    private const SORT = [
        'no' => 't.transfer_no',
        'date' => 't.created_at',
        'required' => '(t.required_date IS NULL) ASC, t.required_date',
        'dispatched' => '(t.dispatched_at IS NULL) ASC, t.dispatched_at',
        'received' => '(t.received_at IS NULL) ASC, t.received_at',
        'status' => 't.status',
    ];

    // GET /transfers?status=requested|in_transit|received|cancelled&location_id=&from_location_id=&to_location_id=&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $status = (string)$request->query('status', '');
        $map = ['requested' => "('requested','approved')", 'in_transit' => "('dispatched','part_received')", 'received' => "('received')", 'cancelled' => "('cancelled')"];
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND (t.from_location_id = ? OR t.to_location_id = ?)'; array_push($params, $loc, $loc); }
        if ($fromLoc = (int)$request->query('from_location_id', 0)) { $where .= ' AND t.from_location_id = ?'; $params[] = $fromLoc; }
        if ($toLoc = (int)$request->query('to_location_id', 0)) { $where .= ' AND t.to_location_id = ?'; $params[] = $toLoc; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (t.transfer_no LIKE ? OR fl.name LIKE ? OR tl.name LIKE ? OR EXISTS (SELECT 1 FROM stock_transfer_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.transfer_id = t.id AND (i.name LIKE ? OR v.variant_sku LIKE ?)))';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $where .= Scope::sqlEither($request->user, 't.from_location_id', 't.to_location_id', $params);
        $from = 'FROM stock_transfers t JOIN locations fl ON fl.id = t.from_location_id JOIN locations tl ON tl.id = t.to_location_id' . $where;
        $statusFilter = isset($map[$status]) ? ' AND t.status IN ' . $map[$status] : '';
        [$rows, $pg] = ListQuery::run($request,
            "t.id, t.transfer_no, t.status, t.priority, t.required_date, t.created_at, t.dispatched_at, t.received_at,
             t.transporter, t.vehicle_no, t.ewb_no, t.ewb_date,
             t.from_location_id, t.to_location_id, fl.name AS from_name, tl.name AS to_name,
             (SELECT GROUP_CONCAT(DISTINCT i.name SEPARATOR ', ') FROM stock_transfer_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.transfer_id = t.id) AS items,
             (SELECT COUNT(*) FROM stock_transfer_lines x WHERE x.transfer_id = t.id) AS line_count,
             (SELECT SUM(requested_qty) FROM stock_transfer_lines x WHERE x.transfer_id = t.id) AS requested,
             (SELECT SUM(dispatched_qty) FROM stock_transfer_lines x WHERE x.transfer_id = t.id) AS dispatched,
             (SELECT SUM(received_qty) FROM stock_transfer_lines x WHERE x.transfer_id = t.id) AS received,
             (SELECT SUM(damaged_qty) FROM stock_transfer_lines x WHERE x.transfer_id = t.id) AS damaged,
             (SELECT SUM(lost_qty) FROM stock_transfer_lines x WHERE x.transfer_id = t.id) AS lost,
             (SELECT SUM(returned_qty) FROM stock_transfer_lines x WHERE x.transfer_id = t.id) AS returned,
             (SELECT SUM(GREATEST(damaged_qty - damaged_cleared_qty, 0)) FROM stock_transfer_lines x WHERE x.transfer_id = t.id) AS open_damaged",
            $from . $statusFilter,
            $params, self::SORT, 'date', 'desc');
        $rows = Cast::rows($rows, ['requested', 'dispatched', 'received', 'damaged', 'lost', 'returned', 'open_damaged'], [], ['from_location_id', 'to_location_id', 'line_count']);
        self::attachUomTotals($rows);
        $c = Database::fetch("SELECT COUNT(*) AS a, SUM(t.status IN ('requested','approved')) AS r, SUM(t.status IN ('dispatched','part_received')) AS it,
                                    SUM(t.status = 'received') AS rc, SUM(t.status = 'cancelled') AS cn $from", $params);
        Response::paginated($rows, $pg, 200, ['summary' => ['counts' => [
            'all' => (int)$c['a'], 'requested' => (int)$c['r'], 'in_transit' => (int)$c['it'], 'received' => (int)$c['rc'], 'cancelled' => (int)$c['cn'],
        ]]]);
    }

    // GET /transfers/{id}
    public function show(Request $request): void
    {
        $t = self::load((int)$request->param('id'));
        $this->assertEitherSide($request, $t);
        Response::success($t);
    }

    // POST /transfers { from_location_id, to_location_id, required_date?, priority?, remarks?, lines:[{variant_id, lot_no?, requested_qty}] }
    private static function readTransfer(Request $request): array
    {
        $in = new Input($request->body());
        $from = $in->int('from_location_id', true, 1, PHP_INT_MAX, 'From location');
        $to = $in->int('to_location_id', true, 1, PHP_INT_MAX, 'To location');
        $req = $in->date('required_date', false);
        $prio = $in->enum('priority', ['normal', 'high', 'urgent'], false, 'normal');
        $remarks = $in->str('remarks', false, 2000);
        $rows = $in->rows('lines', true, 200, 'item');
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $lines[] = ['variant_id' => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item / SKU'), 'lot_no' => (string)($li->str('lot_no', false, 40) ?? ''), 'requested_qty' => $li->qty('requested_qty', true, false, 'Requested qty'), 'unlabelled' => $li->bool('unlabelled', false) ? 1 : 0];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        if ($from === $to) throw AppException::validation(['to_location_id' => 'Transfer origin and destination must differ']);
        // Either end may raise it: the shop requests, the warehouse pushes.
        if (!Scope::allows($request->user, $from) && !Scope::allows($request->user, $to)) throw AppException::forbidden('You do not have access to either location.');
        foreach ([$from, $to] as $l) {
            $loc = Stock::location($l);
            if (!(int)$loc['tracks_stock'] || !(int)$loc['is_active']) throw AppException::validation(['to_location_id' => $loc['name'] . ' is not an active stock location']);
        }
        return compact('from', 'to', 'req', 'prio', 'remarks', 'lines');
    }

    private static function writeLines(int $id, array $lines): void
    {
        $seen = [];
        foreach ($lines as $l) {
            $v = Stock::variant($l['variant_id']);
            Stock::assertWholeUnits($v, $l['requested_qty']);
            if ($l['unlabelled'] && PieceBarcodes::isPieceTracked($l['variant_id'])) {
                throw AppException::validation(['lines' => $v['label'] . ' has its own barcode on every piece, so label it before sending it.']);
            }
            $key = $l['variant_id'] . '|' . $l['lot_no'] . '|' . $l['unlabelled'];
            if (isset($seen[$key])) throw AppException::validation(['lines' => $v['label'] . ' is listed twice']);
            $seen[$key] = true;
            Database::insert('stock_transfer_lines', ['transfer_id' => $id] + $l);
        }
    }

    public function store(Request $request): void
    {
        ['from' => $from, 'to' => $to, 'req' => $req, 'prio' => $prio, 'remarks' => $remarks, 'lines' => $lines] = self::readTransfer($request);
        Idempotency::run($request, 'transfers.create', function () use ($request, $from, $to, $req, $prio, $remarks, $lines) {
            StallController::assertNotClosing($from);
            StallController::assertNotClosing($to);
            $no = Sequence::next('stock_transfer');
            $id = Database::insert('stock_transfers', [
                'transfer_no' => $no, 'from_location_id' => $from, 'to_location_id' => $to, 'required_date' => $req, 'priority' => $prio,
                'remarks' => $remarks, 'status' => 'requested', 'requested_by' => (int)$request->user['user_id'],
            ]);
            self::writeLines($id, $lines);
            Audit::log($request, 'transfer_requested', 'stock_transfers', $id, null, ['transfer_no' => $no, 'lines' => count($lines)]);
            // FR-023: Requested → Approved (if configured) → Dispatched. With the rule on, the transfer waits in Approvals.
            if (Settings::bool('transfer_approval')) {
                $names = Database::fetch('SELECT (SELECT name FROM locations WHERE id = ?) AS f, (SELECT name FROM locations WHERE id = ?) AS t', [$from, $to]);
                Approvals::request($request, 'transfer', 'stock_transfer', $id, null, "Transfer $no: {$names['f']} → {$names['t']}", [], $from);
                return [self::load($id), "Transfer $no requested — waiting for approval before dispatch", 201];
            }
            return [self::load($id), "Transfer $no requested", 201];
        }, true);
    }

    public function update(Request $request): void
    {
        $d = self::readTransfer($request);
        $id = (int)$request->param('id');
        Idempotency::run($request, 'transfers.update', function () use ($request, $id, $d) {
            $old = Database::fetch('SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Transfer');
            if (!Scope::allows($request->user, (int)$old['from_location_id']) && !Scope::allows($request->user, (int)$old['to_location_id'])) throw AppException::forbidden('You do not have access to either location.');
            if (!in_array($old['status'], ['requested', 'approved'], true)) throw AppException::invalidState('Dispatched transfers cannot be edited. Use receipt and discrepancy correction actions; transport details remain editable.');
            $before = Database::fetchAll('SELECT * FROM stock_transfer_lines WHERE transfer_id = ?', [$id]);
            RecordEdit::save($request, 'stock_transfers', $old, ['from_location_id' => $d['from'], 'to_location_id' => $d['to'], 'required_date' => $d['req'], 'priority' => $d['prio'], 'remarks' => $d['remarks'], 'status' => 'requested'], 'transfer_updated');
            Database::execute('DELETE FROM stock_transfer_lines WHERE transfer_id = ?', [$id]);
            self::writeLines($id, $d['lines']);
            RequisitionController::resyncTransfer($id);
            Database::execute("UPDATE approval_requests SET status = 'cancelled', decision_note = 'Transfer edited; approval renewed' WHERE kind = 'transfer' AND ref_type = 'stock_transfer' AND ref_id = ? AND status = 'pending_approval'", [$id]);
            if (Settings::bool('transfer_approval')) Approvals::request($request, 'transfer', 'stock_transfer', $id, null, 'Transfer ' . $old['transfer_no'] . ' edited', [], $d['from']);
            Audit::log($request, 'transfer_lines_updated', 'stock_transfers', $id, ['lines' => $before], ['lines' => $d['lines']]);
            return [self::load($id), 'Transfer saved'];
        }, true);
    }

    /**
     * POST /transfers/{id}/dispatch  (Idempotency-Key required)
     * { lines: [{ line_id, dispatched_qty, lot_no?, splits?: [{ lot_no, qty }], piece_codes? }], note? }
     */
    public function dispatch(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $rows = $in->rows('lines', true, 200);
        $note = $in->str('note', false, 255);
        $transport = self::transportInput($in);
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $splits = [];
            $rawSplits = $li->raw('splits');
            if (is_array($rawSplits)) {
                foreach ($rawSplits as $si => $sp) {
                    if (!is_array($sp)) throw AppException::validation(["lines.$i.splits.$si" => 'Invalid lot split row']);
                    $lotName = trim((string)($sp['lot_no'] ?? ''));
                    $spQty = round((float)($sp['qty'] ?? 0), 3);
                    if ($spQty <= 0) continue;
                    $splits[] = ['lot_no' => $lotName, 'qty' => $spQty];
                }
            }
            $lines[] = [
                'line_id' => $li->int('line_id', true, 1),
                'qty' => $li->num('dispatched_qty', false, 0, 99999999, 'Qty dispatched'),
                'lot_no' => $li->str('lot_no', false, 40),
                'splits' => $splits,
                'piece_codes' => PieceBarcodes::parseCodes($li->raw('piece_codes') ?? $li->raw('piece_code')),
                'bulk_assign' => $li->bool('bulk_assign', false),
            ];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        Idempotency::run($request, 'transfers.dispatch', function () use ($request, $id, $lines, $note, $transport) {
            $t = Database::fetch('SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE', [$id]);
            if (!$t) throw AppException::notFound('Transfer');
            Scope::assert($request, (int)$t['from_location_id'], 'the dispatching location');
            StallController::assertNotClosing((int)$t['from_location_id']);
            $hasOpenRequest = (bool)Database::value(
                'SELECT 1 FROM stock_transfer_lines WHERE transfer_id = ? AND dispatched_qty + 0.0005 < requested_qty LIMIT 1',
                [$id]
            );
            $canDispatch = in_array($t['status'], ['requested', 'approved'], true)
                || (in_array($t['status'], ['dispatched', 'part_received', 'received'], true) && $hasOpenRequest);
            if (!$canDispatch) {
                throw AppException::invalidState('This transfer is already ' . str_replace('_', ' ', $t['status']) . '.');
            }
            if (self::pendingApprovalId($id)) throw AppException::invalidState('This transfer is waiting for approval. It can be dispatched once it is approved.');
            $uid = (int)$request->user['user_id'];
            $fromLoc = (int)$t['from_location_id'];
            $toLoc = (int)$t['to_location_id'];
            $total = 0.0;
            foreach ($lines as $l) {
                $tl = Database::fetch('SELECT * FROM stock_transfer_lines WHERE id = ? AND transfer_id = ? FOR UPDATE', [$l['line_id'], $id]);
                if (!$tl) throw AppException::validation(['lines' => 'A line does not belong to this transfer']);
                $vid = (int)$tl['variant_id'];
                $v = Stock::variant($vid);
                $splitSum = round(array_sum(array_column($l['splits'], 'qty')), 3);
                $qty = $l['qty'] !== null ? round((float)$l['qty'], 3) : $splitSum;
                if ($l['splits'] !== [] && $l['qty'] !== null && abs($qty - $splitSum) > 0.001) {
                    throw AppException::validation(['lines' => $v['label'] . ': split quantities must add up to dispatched quantity.']);
                }
                if ($qty <= 0) continue;
                if ($l['piece_codes'] !== [] && abs(count($l['piece_codes']) - $qty) > 0.0005) {
                    throw AppException::validation(['piece_codes' => 'Scan one piece barcode per dispatched piece.']);
                }

                $remainingReq = round((float)$tl['requested_qty'] - (float)$tl['dispatched_qty'], 3);
                if ($qty > $remainingReq + 0.0005) {
                    throw AppException::businessRule($v['label'] . ': only ' . Stock::fmt(max(0.0, $remainingReq)) . ' more can be dispatched on this line.');
                }

                $balances = WoReservations::lockStock($vid, $fromLoc);
                if ($v['item_type'] === 'fabric') {
                    $freeFabric = ProductionPlans::freeForPlan(0, $vid, $fromLoc);
                    if ($qty > $freeFabric + 0.0005) {
                        throw AppException::businessRule(sprintf(
                            '%s: only %s %s is free to transfer at source (rest is held for school production plans).',
                            $v['label'],
                            Stock::fmt(max(0.0, $freeFabric)),
                            $v['uom']
                        ));
                    }
                }

                $available = $tl['unlabelled']
                    ? round((float)Database::value('SELECT COALESCE(SUM(preparation), 0) FROM stock_balances WHERE variant_id = ? AND location_id = ?', [$vid, $fromLoc]), 3)
                    : round(array_sum(array_column($balances, 'on_hand')) - array_sum(array_column($balances, 'reserved')), 3);
                if ($tl['unlabelled'] && $qty > $available + 0.0005) {
                    throw AppException::businessRule(sprintf('Only %s %s of %s is waiting for labels at %s.', Stock::fmt($available), $v['uom'], $v['label'], Stock::location($fromLoc)['name']));
                }
                if ($qty > $available + 0.0005) {
                    throw AppException::businessRule(sprintf(
                        'Not enough stock of %s at %s: %s %s available.',
                        $v['label'], Stock::location($fromLoc)['name'], Stock::fmt(max(0.0, $available)), $v['uom']
                    ));
                }

                // Resolve which lots to dispatch: explicit splits -> named lot -> D-02 Stock::pickLots fallback when unlotted '' lacks balance.
                $chunks = [];
                if ($l['splits'] !== []) {
                    foreach ($l['splits'] as $sp) {
                        $chunks[] = [$sp['lot_no'], $sp['qty']];
                    }
                } else {
                    $namedLot = $l['lot_no'] ?? (string)$tl['lot_no'];
                    if ($tl['unlabelled']) {
                        $left = $qty;
                        foreach (Database::fetchAll('SELECT lot_no, preparation FROM stock_balances WHERE variant_id = ? AND location_id = ? AND preparation > 0 ORDER BY lot_no', [$vid, $fromLoc]) as $b) {
                            $take = min($left, (float)$b['preparation']);
                            if ($take > 0) $chunks[] = [(string)$b['lot_no'], $take];
                            $left = round($left - $take, 3);
                        }
                    } elseif ($namedLot !== '' || Stock::bucket($vid, $fromLoc, '', 'on_hand') + 0.0005 >= $qty) {
                        $chunks[] = [$namedLot, $qty];
                    } else {
                        $chunks = Stock::pickLots($vid, $fromLoc, $qty);
                    }
                }

                $alreadyDispatched = (float)$tl['dispatched_qty'];
                $tlId = (int)$tl['id'];
                if (count($chunks) === 1 && $alreadyDispatched <= 0.0004) {
                    [$lotUsed, $chunkQty] = $chunks[0];
                    Database::execute('UPDATE stock_transfer_lines SET dispatched_qty = ?, lot_no = ? WHERE id = ?', [$chunkQty, $lotUsed, $tlId]);
                    self::dispatchLot($request, $id, $tlId, $vid, $fromLoc, $toLoc, $lotUsed, $chunkQty, $l['piece_codes'], $l['bulk_assign'], (bool)$tl['unlabelled']);
                } else {
                    // Split into per-lot lines so in_transit/quarantine balances on receive/resolve/return match each lot_no 1:1.
                    $remainingReqTotal = (float)$tl['requested_qty'];
                    $pieceOffset = 0;
                    foreach ($chunks as $ci => [$lotUsed, $chunkQty]) {
                        if ($ci === 0 && $alreadyDispatched <= 0.0004) {
                            $targetLineId = $tlId;
                            $firstReq = count($chunks) === 1 ? $remainingReqTotal : min($remainingReqTotal, $chunkQty);
                            Database::execute(
                                'UPDATE stock_transfer_lines SET requested_qty = ?, dispatched_qty = ?, lot_no = ? WHERE id = ?',
                                [$firstReq, $chunkQty, $lotUsed, $targetLineId]
                            );
                            $remainingReqTotal = max(0.0, round($remainingReqTotal - $firstReq, 3));
                        } else {
                            // If adding onto an existing single-lot partial dispatch with the SAME lot, accumulate cleanly on $tlId.
                            if (count($chunks) === 1 && $lotUsed === (string)$tl['lot_no']) {
                                $targetLineId = $tlId;
                                Database::execute('UPDATE stock_transfer_lines SET dispatched_qty = dispatched_qty + ? WHERE id = ?', [$chunkQty, $targetLineId]);
                            } else {
                                $newReq = ($ci === count($chunks) - 1 && $remainingReqTotal > $chunkQty) ? $remainingReqTotal : min(max($chunkQty, $remainingReqTotal), $chunkQty);
                                if ($alreadyDispatched > 0.0004) {
                                    // Carve dispatched qty out of original line's requested remainder so SUM(requested_qty) stays unchanged.
                                    Database::execute('UPDATE stock_transfer_lines SET requested_qty = GREATEST(dispatched_qty, requested_qty - ?) WHERE id = ?', [$chunkQty, $tlId]);
                                    $newReq = $chunkQty;
                                } else {
                                    $remainingReqTotal = max(0.0, round($remainingReqTotal - $newReq, 3));
                                }
                                $targetLineId = Database::insert('stock_transfer_lines', [
                                    'transfer_id' => $id,
                                    'variant_id' => $vid,
                                    'lot_no' => $lotUsed,
                                    'requested_qty' => $newReq,
                                    'dispatched_qty' => $chunkQty,
                                    'received_qty' => 0,
                                    'damaged_qty' => 0,
                                    'lost_qty' => 0,
                                    'damaged_cleared_qty' => 0,
                                    'returned_qty' => 0,
                                    'unlabelled' => (int)$tl['unlabelled'],
                                ]);
                            }
                        }
                        $sliceNeed = (int)floor($chunkQty + 0.0005);
                        $sliceCodes = $l['piece_codes'] !== [] ? array_slice($l['piece_codes'], $pieceOffset, $sliceNeed) : [];
                        $pieceOffset += $sliceNeed;
                        self::dispatchLot($request, $id, $targetLineId, $vid, $fromLoc, $toLoc, $lotUsed, $chunkQty, $sliceCodes, $l['bulk_assign'], (bool)$tl['unlabelled']);
                    }
                    if ($alreadyDispatched <= 0.0004 && count($chunks) > 1 && $remainingReqTotal > 0.0004) {
                        // Preserve any unshipped requested remainder on line 1 so partial multi-batch remains open.
                        Database::execute('UPDATE stock_transfer_lines SET requested_qty = requested_qty + ? WHERE id = ?', [$remainingReqTotal, $tlId]);
                    }
                }
                $total += $qty;
            }
            if ($total <= 0) throw AppException::validation(['lines' => 'Dispatch at least one item']);
            $newStatus = in_array($t['status'], ['part_received', 'received'], true) ? 'part_received' : 'dispatched';
            Database::execute(
                "UPDATE stock_transfers SET status = ?, dispatched_by = COALESCE(dispatched_by, ?), dispatched_at = COALESCE(dispatched_at, NOW()), proof_note = COALESCE(?, proof_note),
                                transporter = COALESCE(?, transporter), vehicle_no = COALESCE(?, vehicle_no), ewb_no = COALESCE(?, ewb_no), ewb_date = COALESCE(?, ewb_date), version = version + 1 WHERE id = ?",
                [$newStatus, $uid, $note, $transport['transporter'], $transport['vehicle_no'], $transport['ewb_no'], $transport['ewb_date'], $id]
            );
            RequisitionController::resyncTransfer($id);
            Audit::log($request, 'transfer_dispatched', 'stock_transfers', $id, null, ['lines' => $lines, 'transport' => $transport]);
            return [self::load($id), 'Dispatched — now in transit'];
        }, true);
    }

    /** Dispatch a single transfer line lot, including every piece identity. */
    public static function dispatchLot(Request $request, int $id, int $lineId, int $vid, int $from, int $to, string $lot, float $qty, array $codes, bool $bulkAssign = false, bool $unlabelled = false): void
    {
        $uid = (int)$request->user['user_id'];
        if (Stock::location($to)['type'] === 'unit') JobworkChallan::assertRoute($from, $to);
        Stock::move($vid, $from, $lot, -$qty, 'transfer_out', 'stock_transfer', $id, $lineId, $uid, $unlabelled ? 'preparation' : 'on_hand');
        JobworkChallan::settleSpare($from, $vid, $qty, date('Y-m-d'), $uid, 'Came back from the job worker by transfer');
        Stock::move($vid, $to, $lot, $qty, 'transfer_out', 'stock_transfer', $id, $lineId, $uid, 'in_transit');
        PieceBarcodes::dispatchForTransfer($request, $id, $lineId, $vid, $from, $qty, $codes, $bulkAssign);
    }

    /**
     * POST /transfers/{id}/receive  (Idempotency-Key required)
     * { lines: [{ line_id, received_qty, damaged_qty?, piece_codes?, damaged_piece_codes? }], proof_note? }
     */
    public function receive(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $rows = $in->rows('lines', true, 200);
        $proof = $in->str('proof_note', false, 255);
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $lines[] = [
                'line_id' => $li->int('line_id', true, 1),
                'received' => $li->num('received_qty', true, 0, 99999999, 'Qty received'),
                'damaged' => $li->num('damaged_qty', false, 0) ?? 0.0,
                'piece_codes' => PieceBarcodes::parseCodes($li->raw('piece_codes')),
                'damaged_piece_codes' => PieceBarcodes::parseCodes($li->raw('damaged_piece_codes')),
            ];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        Idempotency::run($request, 'transfers.receive', function () use ($request, $id, $lines, $proof) {
            $t = Database::fetch('SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE', [$id]);
            if (!$t) throw AppException::notFound('Transfer');
            Scope::assert($request, (int)$t['to_location_id'], 'the receiving location');
            StallController::assertNotClosing((int)$t['to_location_id']);
            if (!in_array($t['status'], ['dispatched', 'part_received'], true)) {
                throw AppException::invalidState('Only a dispatched transfer can be received (this one is ' . str_replace('_', ' ', $t['status']) . ').');
            }
            $uid = (int)$request->user['user_id'];
            $fromLoc = (int)$t['from_location_id'];
            $dest = (int)$t['to_location_id'];
            $extra = [];
            foreach ($lines as $l) {
                $tl = Database::fetch('SELECT * FROM stock_transfer_lines WHERE id = ? AND transfer_id = ? FOR UPDATE', [$l['line_id'], $id]);
                if (!$tl) throw AppException::validation(['lines' => 'A line does not belong to this transfer']);
                $outstanding = self::lineOpenInTransit($tl);
                $label = Stock::variant((int)$tl['variant_id'])['label'];
                // More came than was sent: what was sent is received, the rest is noted for the sender to count.
                if ($l['damaged'] <= 0 && $l['received'] > $outstanding + 0.0005 && $outstanding > 0 && !PieceBarcodes::isPieceTracked((int)$tl['variant_id'])) {
                    $extra[] = [$tl, round($l['received'] - $outstanding, 3)];
                    $l['received'] = $outstanding;
                }
                if ($l['received'] + $l['damaged'] > $outstanding + 0.0005) {
                    throw AppException::businessRule("$label: only " . Stock::fmt($outstanding) . ' is still in transit.');
                }
                PieceBarcodes::receiveForTransfer(
                    $request,
                    $id,
                    (int)$tl['id'],
                    (int)$tl['variant_id'],
                    $fromLoc,
                    $dest,
                    (float)$l['received'],
                    (float)$l['damaged'],
                    $l['piece_codes'],
                    $l['damaged_piece_codes']
                );
                if ($l['received'] > 0) {
                    Stock::move((int)$tl['variant_id'], $dest, $tl['lot_no'], -$l['received'], 'transfer_in', 'stock_transfer', $id, (int)$tl['id'], $uid, 'in_transit');
                    Stock::move((int)$tl['variant_id'], $dest, $tl['lot_no'], $l['received'], 'transfer_in', 'stock_transfer', $id, (int)$tl['id'], $uid, $tl['unlabelled'] ? 'preparation' : 'on_hand');
                }
                if ($l['damaged'] > 0) {
                    Stock::move((int)$tl['variant_id'], $dest, $tl['lot_no'], -$l['damaged'], 'transfer_loss', 'stock_transfer', $id, (int)$tl['id'], $uid, 'in_transit', 'Arrived damaged');
                    Stock::move((int)$tl['variant_id'], $dest, $tl['lot_no'], $l['damaged'], 'transfer_loss', 'stock_transfer', $id, (int)$tl['id'], $uid, 'quarantine', 'Arrived damaged');
                }
                Database::execute('UPDATE stock_transfer_lines SET received_qty = received_qty + ?, damaged_qty = damaged_qty + ? WHERE id = ?', [$l['received'], $l['damaged'], (int)$tl['id']]);
            }
            // Labels printed for goods that came without them: the job goes on where the goods are now, nothing is printed twice.
            foreach (Database::fetchColumn('SELECT DISTINCT variant_id FROM stock_transfer_lines WHERE transfer_id = ? AND unlabelled = 1', [$id]) as $vid) {
                if (Stock::totals((int)$vid, $fromLoc)['preparation'] > 0.0005) continue;
                Database::execute("UPDATE label_jobs j SET j.goods_location_id = ?, j.source_type = 'transfer', j.source_id = ?, j.work_order_id = NULL, j.preparation_checked_through = NULL, j.status = IF(j.status = 'requested', 'requested', 'printed')
                    WHERE j.goods_location_id = ? AND j.status IN ('requested','printed','attached','checked') AND (SELECT COUNT(*) FROM label_job_lines l WHERE l.job_id = j.id) = 1
                      AND EXISTS (SELECT 1 FROM label_job_lines l WHERE l.job_id = j.id AND l.variant_id = ?)
                      AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.source_type = 'stock_prep' AND m.source_line_id = j.id)", [$dest, $id, $fromLoc, (int)$vid]);
            }
            foreach ($extra as [$tl, $more]) {
                Database::insert('sync_issues', ['source' => 'stock', 'issue_type' => 'transfer', 'ref_type' => 'stock_transfer', 'ref_id' => $id, 'location_id' => $fromLoc, 'status' => 'open',
                    'details' => $t['transfer_no'] . ': ' . Stock::fmt($more) . ' more of ' . Stock::variant((int)$tl['variant_id'])['label'] . ' came than was sent. Count it at ' . Stock::location($fromLoc)['name'] . ' and send a transfer for the extra.']);
            }
            $left = self::transferOpenInTransit($id);
            $status = $left > 0.0005 ? 'part_received' : 'received';
            Database::execute('UPDATE stock_transfers SET status = ?, received_by = ?, received_at = NOW(), proof_note = COALESCE(?, proof_note), version = version + 1 WHERE id = ?', [$status, $uid, $proof, $id]);
            RequisitionController::resyncTransfer($id);
            Audit::log($request, 'transfer_received', 'stock_transfers', $id, null, ['lines' => $lines, 'status' => $status]);
            return [self::load($id), $extra ? 'Received. More came than was sent: the sender has been asked to count it and send a transfer for the extra' : ($status === 'received' ? 'Received in full' : 'Part received — the rest is still in transit')];
        }, true);
    }

    /**
     * POST /transfers/{id}/resolve { reason, lines?: [{ line_id, piece_codes? }] } — write off missing in-transit stock
     * as lost_qty (not damaged_qty!), gated by D-13 approval threshold when over limit.
     */
    public function resolve(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $rawLines = $in->raw('lines');
        $in->done();
        $codesByLine = [];
        if (is_array($rawLines)) {
            foreach ($rawLines as $rl) {
                if (!empty($rl['line_id'])) {
                    $codesByLine[(int)$rl['line_id']] = PieceBarcodes::parseCodes($rl['piece_codes'] ?? null);
                }
            }
        }
        Idempotency::run($request, 'transfers.resolve', function () use ($request, $id, $reason, $codesByLine) {
            $t = Database::fetch('SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE', [$id]);
            if (!$t) throw AppException::notFound('Transfer');
            Scope::assert($request, (int)$t['to_location_id']);
            if ($t['status'] !== 'part_received' && $t['status'] !== 'dispatched') {
                throw AppException::invalidState('Nothing is waiting in transit on this transfer.');
            }
            $lines = Database::fetchAll('SELECT * FROM stock_transfer_lines WHERE transfer_id = ? ORDER BY id FOR UPDATE', [$id]);
            $missingPayload = [];
            $knownValue = 0.0;
            $unknownByUom = [];
            foreach ($lines as $tl) {
                $missing = self::lineOpenInTransit($tl);
                if ($missing <= 0) continue;
                $vid = (int)$tl['variant_id'];
                $v = Stock::variant($vid);
                $cost = Valuation::bookUnitCost($vid);
                if ($cost !== null) {
                    $knownValue = round($knownValue + $cost * $missing, 2);
                } else {
                    $u = (string)$v['uom'];
                    $unknownByUom[$u] = round(($unknownByUom[$u] ?? 0.0) + $missing, 3);
                }
                $missingPayload[] = [
                    'line_id' => (int)$tl['id'],
                    'qty' => $missing,
                    'piece_codes' => $codesByLine[(int)$tl['id']] ?? [],
                ];
            }
            if ($missingPayload === []) throw AppException::invalidState('Nothing is waiting in transit on this transfer.');

            $maxUnknownQty = $unknownByUom ? max($unknownByUom) : 0.0;
            $needsApproval = ($knownValue > 0 && Stock::lossNeedsApproval($knownValue))
                || ($maxUnknownQty > Settings::num('adjustment_approval_qty', 50));
            if ($needsApproval) {
                $aid = Approvals::request(
                    $request,
                    'transfer_loss',
                    'stock_transfer',
                    $id,
                    $knownValue > 0 ? round($knownValue, 2) : null,
                    $reason,
                    ['transfer_id' => $id, 'reason' => $reason, 'lines' => $missingPayload],
                    (int)$t['to_location_id']
                );
                return [
                    ['transfer' => self::load($id), 'approval_id' => $aid, 'status' => 'pending_approval'],
                    'Transit loss sent for approval (above the direct write-off limit)',
                    202,
                ];
            }
            self::postTransitLoss($request, $t, $missingPayload, $reason);
            return [self::load($id), 'Transit discrepancy recorded as lost'];
        }, true);
    }

    /** POST /transfers/{id}/return-to-source { reason, lines?: [{ line_id, qty, piece_codes? }] } */
    public function returnToSource(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $reqLines = [];
        foreach ($in->rows('lines', false, 200) as $i => $rl) {
            $li = new Input($rl);
            $lineId = $li->int('line_id', true, 1);
            if (isset($reqLines[$lineId])) $li->fail('line_id', 'List each transfer line only once.');
            $reqLines[$lineId] = [
                'line_id' => $lineId,
                'qty' => $li->num('qty', true, 0, 99999999, 'Qty'),
                'piece_codes' => PieceBarcodes::parseCodes($li->raw('piece_codes')),
            ];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        Idempotency::run($request, 'transfers.return_to_source', function () use ($request, $id, $reason, $reqLines) {
            $t = Database::fetch('SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE', [$id]);
            if (!$t) throw AppException::notFound('Transfer');
            $this->assertEitherSide($request, $t);
            if (!in_array($t['status'], ['dispatched', 'part_received'], true)) {
                throw AppException::invalidState('Only an in-transit or part-received transfer can be returned to source.');
            }
            $allLines = Database::fetchAll('SELECT * FROM stock_transfer_lines WHERE transfer_id = ? ORDER BY id FOR UPDATE', [$id]);
            $byId = [];
            foreach ($allLines as $tl) $byId[(int)$tl['id']] = $tl;
            if ($reqLines === []) {
                foreach ($allLines as $tl) {
                    $open = self::lineOpenInTransit($tl);
                    if ($open > 0) $reqLines[] = ['line_id' => (int)$tl['id'], 'qty' => $open, 'piece_codes' => []];
                }
            }
            $uid = (int)$request->user['user_id'];
            $fromLoc = (int)$t['from_location_id'];
            $toLoc = (int)$t['to_location_id'];
            $returnedAny = 0.0;
            foreach ($reqLines as $rl) {
                if ($rl['qty'] <= 0) continue;
                $tl = $byId[$rl['line_id']] ?? null;
                if (!$tl) throw AppException::validation(['lines' => 'A line does not belong to this transfer']);
                $open = self::lineOpenInTransit($tl);
                $label = Stock::variant((int)$tl['variant_id'])['label'];
                if ($rl['qty'] > $open + 0.0005) {
                    throw AppException::businessRule("$label: only " . Stock::fmt($open) . ' is still in transit.');
                }
                PieceBarcodes::returnToSourceForTransfer($id, (int)$tl['id'], $fromLoc, (float)$rl['qty'], $rl['piece_codes'], $reason, $uid);
                // 'transfer_out' carries the return legs too (a positive transfer_out is stock coming back, as the stall reports read it);
                // the movement-type list is a shared contract, so no new type is added here.
                Stock::move((int)$tl['variant_id'], $toLoc, $tl['lot_no'], -$rl['qty'], 'transfer_out', 'stock_transfer', $id, (int)$tl['id'], $uid, 'in_transit', 'Returned to source: ' . $reason);
                Stock::move((int)$tl['variant_id'], $fromLoc, $tl['lot_no'], $rl['qty'], 'transfer_out', 'stock_transfer', $id, (int)$tl['id'], $uid, $tl['unlabelled'] ? 'preparation' : 'on_hand', 'Returned to source: ' . $reason);
                Database::execute('UPDATE stock_transfer_lines SET returned_qty = returned_qty + ? WHERE id = ?', [$rl['qty'], (int)$tl['id']]);
                $returnedAny += $rl['qty'];
            }
            if ($returnedAny <= 0) throw AppException::invalidState('Nothing is waiting in transit on this transfer.');
            $left = self::transferOpenInTransit($id);
            $kept = (float)Database::value('SELECT COALESCE(SUM(received_qty + damaged_qty + lost_qty), 0) FROM stock_transfer_lines WHERE transfer_id = ?', [$id]);
            $newStatus = $left <= 0.0005 ? ($kept <= 0.0005 ? 'cancelled' : 'received') : $t['status'];
            Database::execute(
                "UPDATE stock_transfers SET status = ?, proof_note = ?, version = version + 1 WHERE id = ?",
                [$newStatus, 'Returned to source: ' . $reason, $id]
            );
            RequisitionController::resyncTransfer($id);
            Audit::log($request, 'transfer_returned_to_source', 'stock_transfers', $id, ['status' => $t['status']], ['status' => $newStatus, 'returned_qty' => $returnedAny, 'reason' => $reason]);
            return [self::load($id), 'In-transit stock returned to source'];
        }, true);
    }

    /** POST /transfers/{id}/dispose-damaged  { line_id, action: restock|write_off|return_to_source, qty, reason, piece_codes? } */
    public function disposeDamaged(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $lineId = $in->int('line_id', true, 1, PHP_INT_MAX, 'Transfer line');
        $action = $in->enum('action', ['restock', 'write_off', 'return_to_source'], true, null, 'Disposition action');
        $qty = $in->qty('qty', true, false, 'Qty');
        $reason = $in->str('reason', true, 255, 'Reason');
        $pieceCodes = PieceBarcodes::parseCodes($in->raw('piece_codes'));
        $in->done();
        Idempotency::run($request, 'transfers.dispose_damaged', function () use ($request, $id, $lineId, $action, $qty, $reason, $pieceCodes) {
            $t = Database::fetch('SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE', [$id]);
            if (!$t) throw AppException::notFound('Transfer');
            $dest = (int)$t['to_location_id'];
            Scope::assert($request, $dest, 'the receiving location');
            $tl = Database::fetch('SELECT * FROM stock_transfer_lines WHERE id = ? AND transfer_id = ? FOR UPDATE', [$lineId, $id]);
            if (!$tl) throw AppException::notFound('Transfer line');
            $pending = Database::fetchAll(
                "SELECT qty, piece_codes FROM transfer_damage_dispositions WHERE transfer_line_id = ? AND status = 'pending_approval'",
                [$lineId]
            );
            $pendingQty = array_sum(array_column($pending, 'qty'));
            $openDamaged = round((float)$tl['damaged_qty'] - (float)$tl['damaged_cleared_qty'] - $pendingQty, 3);
            $v = Stock::variant((int)$tl['variant_id']);
            Stock::assertWholeUnits($v, $qty);
            if ($qty > $openDamaged + 0.0005) {
                throw AppException::businessRule($v['label'] . ': only ' . Stock::fmt(max(0.0, $openDamaged)) . ' damaged stock is waiting to be resolved.');
            }
            $heldCodes = Database::fetchColumn(
                "SELECT code FROM piece_barcodes WHERE transfer_id = ? AND transfer_line_id = ? AND location_id = ? AND status = 'quarantine'",
                [$id, $lineId, $dest]
            );
            if ($heldCodes !== [] || $pieceCodes !== []) {
                if (count($pieceCodes) !== (int)$qty || array_diff($pieceCodes, $heldCodes) !== []) {
                    throw AppException::validation(['piece_codes' => 'Scan the exact damaged piece barcodes held at this location.']);
                }
                foreach ($pending as $p) {
                    if (array_intersect($pieceCodes, json_decode((string)$p['piece_codes'], true) ?: []) !== []) {
                        throw AppException::conflict('A scanned piece is already awaiting write-off approval.');
                    }
                }
            }
            $unitCost = Valuation::bookUnitCost((int)$tl['variant_id']);
            $val = $unitCost !== null ? round($unitCost * $qty, 2) : null;
            $needsApproval = ($action === 'write_off')
                && (($val !== null && Stock::lossNeedsApproval($val)) || ($val === null && $qty > Settings::num('adjustment_approval_qty', 50)));
            $uid = (int)$request->user['user_id'];
            if ($needsApproval) {
                $dispId = Database::insert('transfer_damage_dispositions', [
                    'transfer_id' => $id,
                    'transfer_line_id' => $lineId,
                    'variant_id' => (int)$tl['variant_id'],
                    'lot_no' => (string)$tl['lot_no'],
                    'location_id' => $dest,
                    'action' => 'write_off',
                    'qty' => $qty,
                    'piece_codes' => $pieceCodes ? json_encode($pieceCodes) : null,
                    'reason' => $reason,
                    'status' => 'pending_approval',
                    'created_by' => $uid,
                ]);
                $aid = Approvals::request(
                    $request,
                    'transfer_damage_writeoff',
                    'transfer_damage_disposition',
                    $dispId,
                    $val,
                    $reason,
                    ['disposition_id' => $dispId, 'transfer_id' => $id],
                    $dest
                );
                Database::execute('UPDATE transfer_damage_dispositions SET approval_id = ? WHERE id = ?', [$aid, $dispId]);
                return [
                    ['transfer' => self::load($id), 'disposition_id' => $dispId, 'approval_id' => $aid, 'status' => 'pending_approval'],
                    'Damaged stock write-off sent for approval',
                    202,
                ];
            }
            $dispId = self::postDamageDisposition($request, $t, $tl, $action, $qty, $pieceCodes, $reason, $unitCost, null);
            return [
                ['transfer' => self::load($id), 'disposition_id' => $dispId, 'status' => 'posted'],
                match ($action) {
                    'restock' => 'Damaged stock restocked as sellable',
                    'return_to_source' => 'Damaged stock returned to source',
                    default => 'Damaged stock written off',
                },
            ];
        }, true);
    }

    /** POST /transfers/{id}/damage-photo  (multipart: file, caption?) */
    public function uploadDamagePhoto(Request $request): void
    {
        $id = (int)$request->param('id');
        $t = Database::fetch('SELECT * FROM stock_transfers WHERE id = ?', [$id]);
        if (!$t) throw AppException::notFound('Transfer');
        $this->assertEitherSide($request, $t);
        $in = new Input($request->body());
        $caption = $in->str('caption', false, 255) ?? 'Damaged in transit';
        $in->done();
        $upload = $_FILES['file'] ?? null;
        if (!is_array($upload) || is_array($upload['name'] ?? null)) {
            throw AppException::validation(['file' => 'Choose a damage photo to upload']);
        }
        $stored = FileStore::store($upload, 'photo', null, FileStore::MAX_UPLOAD_BYTES);
        $fileId = Database::transaction(function () use ($request, $id, $caption, $stored) {
            $fid = Database::insert('files', [
                'entity_type' => 'stock_transfer',
                'entity_id' => $id,
                'kind' => 'photo',
                'stored_path' => $stored['stored_path'],
                'thumb_path' => $stored['thumb_path'],
                'original_name' => $stored['original_name'],
                'mime_type' => $stored['mime_type'],
                'size_bytes' => $stored['size_bytes'],
                'caption' => $caption,
                'uploaded_by' => (int)$request->user['user_id'],
            ]);
            Audit::log($request, 'transfer_damage_photo_uploaded', 'stock_transfers', $id, null, ['file_id' => $fid, 'caption' => $caption]);
            return $fid;
        });
        $row = Database::fetch('SELECT id, entity_type, entity_id, kind, original_name, mime_type, size_bytes, caption, created_at FROM files WHERE id = ?', [$fileId]);
        $row['id'] = (int)$row['id'];
        $row['entity_id'] = (int)$row['entity_id'];
        $row['size_bytes'] = (int)$row['size_bytes'];
        $row['url'] = '/api/files/' . $fileId;
        $row['thumb_url'] = '/api/files/' . $fileId . '?variant=thumb';
        Response::success($row, 'Damage photo uploaded', 201);
    }

    // POST /transfers/{id}/cancel { reason }
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        $t = Database::transaction(function () use ($request, $id, $reason) {
            $t = Database::fetch('SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE', [$id]);
            if (!$t) throw AppException::notFound('Transfer');
            $this->assertEitherSide($request, $t);
            if (!in_array($t['status'], ['requested', 'approved'], true)) throw AppException::invalidState('A dispatched transfer cannot be cancelled — receive it, or resolve the discrepancy.');
            Database::execute("UPDATE stock_transfers SET status = 'cancelled', remarks = CONCAT(COALESCE(remarks,''), ?), version = version + 1 WHERE id = ?", ["\nCancelled: $reason", $id]);
            RequisitionController::resyncTransfer($id);
            Database::execute("UPDATE approval_requests SET status = 'cancelled', decision_note = ? WHERE kind = 'transfer' AND ref_type = 'stock_transfer' AND ref_id = ? AND status = 'pending_approval'", ['Transfer cancelled', $id]);
            Audit::log($request, 'transfer_cancelled', 'stock_transfers', $id, null, ['reason' => $reason]);
            return self::load($id);
        });
        Response::success($t, 'Transfer cancelled');
    }

    /**
     * PUT /transfers/{id}/transport { transporter?, vehicle_no?, ewb_no?, ewb_date? }
     * How the goods travel — entered at dispatch, and corrected or completed (the e-way bill is often made after
     * the vehicle is loaded) until the transfer is received in full.
     */
    public function transport(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $transport = self::transportInput($in);
        $in->done();
        $t = Database::transaction(function () use ($request, $id, $transport) {
            $t = Database::fetch('SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE', [$id]);
            if (!$t) throw AppException::notFound('Transfer');
            if (!Scope::allows($request->user, (int)$t['from_location_id'])) throw AppException::forbidden('Only the dispatching location can change the transport details.');
            if (in_array($t['status'], ['received', 'cancelled'], true)) throw AppException::invalidState('This transfer is already ' . $t['status'] . '.');
            EditVersion::claim('stock_transfers', $id, EditVersion::from($request->body()), 'This transfer');
            Database::execute('UPDATE stock_transfers SET transporter = ?, vehicle_no = ?, ewb_no = ?, ewb_date = ? WHERE id = ?',
                [$transport['transporter'], $transport['vehicle_no'], $transport['ewb_no'], $transport['ewb_date'], $id]);
            Audit::log($request, 'transfer_transport', 'stock_transfers', $id, ['transporter' => $t['transporter'], 'vehicle_no' => $t['vehicle_no'], 'ewb_no' => $t['ewb_no']], $transport);
            return self::load($id);
        });
        Response::success($t, 'Transport details saved');
    }

    /**
     * GET /transfers/{id}/print — the transfer note (a delivery challan between our own locations, not a sale): both
     * addresses, the items with HSN, quantity and value at average cost, the transport and the e-way bill.
     */
    public function printData(Request $request): void
    {
        $t = self::load((int)$request->param('id'));
        $this->assertEitherSide($request, $t);
        $loc = fn(int $id) => Database::fetch('SELECT id, code, name, type, address, phone FROM locations WHERE id = ?', [$id]);
        $lines = [];
        $total = 0.0;
        $noCost = 0;
        foreach ($t['lines'] as $l) {
            $qty = $l['dispatched_qty'] > 0 ? $l['dispatched_qty'] : $l['requested_qty'];
            if ($qty <= 0) continue;
            $item = Database::fetch('SELECT i.hsn_code, i.tax_rate FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?', [(int)$l['variant_id']]);
            $cost = Valuation::avgCost((int)$l['variant_id']);
            if ($cost === null) $noCost++;
            $value = round($qty * ($cost ?? 0.0), 2);
            $total += $value;
            $lines[] = ['sku' => $l['variant_sku'], 'label' => $l['item_name'] . ($l['size'] ? ' · ' . $l['size'] : ''), 'lot_no' => $l['lot_no'], 'hsn' => $item['hsn_code'] ?? null, 'uom' => $l['uom'],
                'qty' => $qty, 'rate' => $cost, 'value' => $value];
        }
        $total = round($total, 2);
        $threshold = Gst::EWAY_BILL_THRESHOLD;
        $over = $total > $threshold;
        Response::success([
            'transfer' => $t, 'from' => $loc((int)$t['from_location_id']), 'to' => $loc((int)$t['to_location_id']), 'lines' => $lines,
            'total_value' => $total, 'no_cost_lines' => $noCost, 'dispatched' => in_array($t['status'], ['dispatched', 'part_received', 'received'], true),
            'eway' => ['threshold' => $threshold, 'over_threshold' => $over, 'ewb_no' => $t['ewb_no'], 'ewb_date' => $t['ewb_date'], 'missing' => $over && !$t['ewb_no']],
            'business' => ['name' => Settings::get('business_legal_name', '') ?: Settings::get('business_name', ''), 'gstin' => Settings::get('business_gstin', ''), 'address' => Settings::get('business_address', ''),
                'state_code' => Settings::get('business_state_code', '33'), 'state' => Gst::stateLabel(Settings::get('business_state_code', '33') ?: '33')],
        ]);
    }

    /** transporter, vehicle number and e-way bill from a request body (all optional). */
    private static function transportInput(Input $in): array
    {
        $transporter = $in->str('transporter', false, 120, 'Transporter');
        $vehicle = $in->str('vehicle_no', false, 20, 'Vehicle number');
        $ewb = $in->str('ewb_no', false, 20, 'E-way bill number');
        $ewbDate = $in->date('ewb_date', false, 'E-way bill date');
        if ($vehicle !== null) {
            $vehicle = strtoupper(preg_replace('/\s+/', ' ', $vehicle));
            if (!preg_match('/^[A-Z0-9][A-Z0-9 -]{3,19}$/', $vehicle)) $in->fail('vehicle_no', 'Vehicle number is letters and digits, like TN 47 AB 1234');
        }
        if ($ewb !== null) {
            $ewb = preg_replace('/[\s-]+/', '', $ewb);
            if (!preg_match('/^\d{12}$/', $ewb)) $in->fail('ewb_no', 'An e-way bill number has 12 digits');
        }
        if ($ewbDate !== null && $ewb === null) $in->fail('ewb_date', 'Enter the e-way bill number with its date');
        return ['transporter' => $transporter, 'vehicle_no' => $vehicle, 'ewb_no' => $ewb, 'ewb_date' => $ewb !== null ? ($ewbDate ?? date('Y-m-d')) : null];
    }

    /** The open approval request of a transfer (FR-023), if it is waiting for one. */
    private static function pendingApprovalId(int $id): ?int
    {
        $a = Database::value("SELECT id FROM approval_requests WHERE kind = 'transfer' AND ref_type = 'stock_transfer' AND ref_id = ? AND status = 'pending_approval'", [$id]);
        return $a ? (int)$a : null;
    }

    /** Approvals handler: the approver agreed, the warehouse may dispatch. */
    public static function onApproved(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        $t = Database::fetch('SELECT status FROM stock_transfers WHERE id = ? FOR UPDATE', [$id]);
        if (!$t || $t['status'] !== 'requested') return;
        Database::execute("UPDATE stock_transfers SET status = 'approved', version = version + 1 WHERE id = ?", [$id]);
        RequisitionController::resyncTransfer($id);
        Audit::log($request, 'transfer_approved', 'stock_transfers', $id, ['status' => 'requested'], ['status' => 'approved']);
    }

    /** Approvals handler: not approved — the transfer is cancelled with the approver's note; no stock had moved. */
    public static function onRejected(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        $t = Database::fetch('SELECT status FROM stock_transfers WHERE id = ? FOR UPDATE', [$id]);
        if (!$t || $t['status'] !== 'requested') return;
        $note = trim((string)(Database::value('SELECT decision_note FROM approval_requests WHERE id = ?', [(int)$row['id']]) ?? ''));
        Database::execute("UPDATE stock_transfers SET status = 'cancelled', remarks = CONCAT(COALESCE(remarks,''), ?), version = version + 1 WHERE id = ?", ["\nNot approved" . ($note !== '' ? ": $note" : ''), $id]);
        RequisitionController::resyncTransfer($id);
        Audit::log($request, 'transfer_rejected', 'stock_transfers', $id, ['status' => 'requested'], ['status' => 'cancelled', 'note' => $note]);
    }

    /** D-13 Approvals handler: transit loss approved -> deduct from in_transit and increment lost_qty. */
    public static function onLossApproved(Request $request, array $row): void
    {
        $payload = is_array($row['payload']) ? $row['payload'] : [];
        $id = (int)($payload['transfer_id'] ?? $row['ref_id']);
        $t = Database::fetch('SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE', [$id]);
        if (!$t || !in_array($t['status'], ['dispatched', 'part_received'], true)) return;
        self::postTransitLoss($request, $t, $payload['lines'] ?? [], (string)($payload['reason'] ?? 'Approved transit loss'));
    }

    /** D-13 Approvals handler: transit loss rejected -> leave transfer open in transit for physical recheck/return. */
    public static function onLossRejected(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        Audit::log($request, 'transfer_loss_rejected', 'stock_transfers', $id, null, ['approval_id' => (int)$row['id']]);
    }

    /** D-13 Approvals handler: damaged-in-transit write-off approved. */
    public static function onDamageWriteOffApproved(Request $request, array $row): void
    {
        $payload = is_array($row['payload']) ? $row['payload'] : [];
        $dispId = (int)($payload['disposition_id'] ?? $row['ref_id']);
        $disp = Database::fetch('SELECT * FROM transfer_damage_dispositions WHERE id = ? FOR UPDATE', [$dispId]);
        if (!$disp || $disp['status'] !== 'pending_approval') return;
        $t = Database::fetch('SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE', [(int)$disp['transfer_id']]);
        $tl = Database::fetch('SELECT * FROM stock_transfer_lines WHERE id = ? FOR UPDATE', [(int)$disp['transfer_line_id']]);
        if (!$t || !$tl) return;
        $codes = !empty($disp['piece_codes']) ? (json_decode((string)$disp['piece_codes'], true) ?: []) : [];
        $unitCost = Valuation::bookUnitCost((int)$tl['variant_id']);
        self::postDamageDisposition($request, $t, $tl, 'write_off', (float)$disp['qty'], $codes, (string)($disp['reason'] ?? 'Approved damaged stock write-off'), $unitCost, $dispId);
    }

    /** D-13 Approvals handler: damaged-in-transit write-off rejected -> keep in quarantine for restock/return. */
    public static function onDamageWriteOffRejected(Request $request, array $row): void
    {
        $dispId = (int)$row['ref_id'];
        $uid = (int)$request->user['user_id'];
        Database::execute(
            "UPDATE transfer_damage_dispositions SET status = 'rejected', resolved_by = ?, resolved_at = NOW() WHERE id = ? AND status = 'pending_approval'",
            [$uid, $dispId]
        );
        Audit::log($request, 'transfer_damage_writeoff_rejected', 'transfer_damage_dispositions', $dispId, null, ['approval_id' => (int)$row['id']]);
    }

    private static function postTransitLoss(Request $request, array $t, array $missingPayload, string $reason): void
    {
        $id = (int)$t['id'];
        $dest = (int)$t['to_location_id'];
        $fromLoc = (int)$t['from_location_id'];
        $uid = (int)$request->user['user_id'];
        $piecesByLine = [];
        foreach ($missingPayload as $mp) {
            if (!empty($mp['line_id'])) $piecesByLine[(int)$mp['line_id']] = PieceBarcodes::parseCodes($mp['piece_codes'] ?? []);
        }
        $lines = Database::fetchAll('SELECT * FROM stock_transfer_lines WHERE transfer_id = ? FOR UPDATE', [$id]);
        foreach ($lines as $tl) {
            $missing = self::lineOpenInTransit($tl);
            if ($missing <= 0) continue;
            $unitCost = Valuation::bookUnitCost((int)$tl['variant_id']);
            Stock::move((int)$tl['variant_id'], $dest, $tl['lot_no'], -$missing, 'transfer_loss', 'stock_transfer', $id, (int)$tl['id'], $uid, 'in_transit', "Missing in transit: $reason", $unitCost);
            Database::execute('UPDATE stock_transfer_lines SET lost_qty = lost_qty + ? WHERE id = ?', [$missing, (int)$tl['id']]);
            PieceBarcodes::resolveLostForTransfer($id, (int)$tl['id'], $fromLoc, $missing, $piecesByLine[(int)$tl['id']] ?? [], $reason, $uid);
        }
        $left = self::transferOpenInTransit($id);
        $newStatus = $left <= 0.0005 ? 'received' : $t['status'];
        Database::execute("UPDATE stock_transfers SET status = ?, proof_note = ?, version = version + 1 WHERE id = ?", [$newStatus, 'Resolved: ' . $reason, $id]);
        RequisitionController::resyncTransfer($id);
        Audit::log($request, 'transfer_resolved', 'stock_transfers', $id, null, ['reason' => $reason]);
    }

    private static function postDamageDisposition(
        Request $request,
        array $t,
        array $tl,
        string $action,
        float $qty,
        array $pieceCodes,
        string $reason,
        ?float $unitCost,
        ?int $existingDispId
    ): int {
        $id = (int)$t['id'];
        $lineId = (int)$tl['id'];
        $vid = (int)$tl['variant_id'];
        $lot = (string)$tl['lot_no'];
        $fromLoc = (int)$t['from_location_id'];
        $dest = (int)$t['to_location_id'];
        $uid = (int)$request->user['user_id'];
        $returnTransferId = null;
        $returnLineId = null;
        WoReservations::lockStock($vid, $dest);
        if ($action === 'restock') {
            Stock::move($vid, $dest, $lot, -$qty, 'restock', 'stock_transfer', $id, $lineId, $uid, 'quarantine', $reason);
            Stock::move($vid, $dest, $lot, $qty, 'restock', 'stock_transfer', $id, $lineId, $uid, Database::value('SELECT unlabelled FROM stock_transfer_lines WHERE id = ?', [$lineId]) ? 'preparation' : 'on_hand', $reason);
        } elseif ($action === 'return_to_source') {
            $returnNo = Sequence::next('stock_transfer');
            $returnTransferId = Database::insert('stock_transfers', [
                'transfer_no' => $returnNo, 'from_location_id' => $dest, 'to_location_id' => $fromLoc,
                'status' => 'received', 'requested_by' => $uid, 'dispatched_by' => $uid, 'received_by' => $uid,
                'dispatched_at' => date('Y-m-d H:i:s'), 'received_at' => date('Y-m-d H:i:s'),
                'remarks' => 'Damaged stock returned from ' . $t['transfer_no'], 'proof_note' => $reason,
            ]);
            $returnLineId = Database::insert('stock_transfer_lines', [
                'transfer_id' => $returnTransferId, 'variant_id' => $vid, 'lot_no' => $lot,
                'requested_qty' => $qty, 'dispatched_qty' => $qty, 'damaged_qty' => $qty,
            ]);
            Stock::move($vid, $dest, $lot, -$qty, 'transfer_out', 'stock_transfer', $id, $lineId, $uid, 'quarantine', 'Damaged, returned to source: ' . $reason);
            Stock::move($vid, $fromLoc, $lot, $qty, 'transfer_loss', 'stock_transfer', $returnTransferId, $returnLineId, $uid, 'quarantine', $reason);
        } else {
            Stock::move($vid, $dest, $lot, -$qty, 'write_off', 'stock_transfer', $id, $lineId, $uid, 'quarantine', $reason, $unitCost);
        }
        Database::execute('UPDATE stock_transfer_lines SET damaged_cleared_qty = damaged_cleared_qty + ? WHERE id = ?', [$qty, $lineId]);
        $codesMoved = PieceBarcodes::disposeQuarantinedForTransfer($id, $lineId, $dest, $fromLoc, $action, $qty, $pieceCodes, $reason, $uid, $returnTransferId, $returnLineId);
        if ($existingDispId !== null) {
            Database::execute(
                "UPDATE transfer_damage_dispositions SET status = 'posted', resolved_by = ?, resolved_at = NOW() WHERE id = ?",
                [$uid, $existingDispId]
            );
            $dispId = $existingDispId;
        } else {
            $dispId = Database::insert('transfer_damage_dispositions', [
                'transfer_id' => $id,
                'transfer_line_id' => $lineId,
                'variant_id' => $vid,
                'lot_no' => $lot,
                'location_id' => $dest,
                'action' => $action,
                'qty' => $qty,
                'piece_codes' => ($codesMoved ?: $pieceCodes) ? json_encode($codesMoved ?: $pieceCodes) : null,
                'reason' => $reason,
                'return_transfer_id' => $returnTransferId,
                'status' => 'posted',
                'created_by' => $uid,
                'resolved_by' => $uid,
                'resolved_at' => date('Y-m-d H:i:s'),
            ]);
        }
        if ($action === 'restock') RequisitionController::resyncTransfer($id);
        Audit::log($request, 'transfer_damage_' . $action, 'stock_transfers', $id, null, ['line_id' => $lineId, 'qty' => $qty, 'reason' => $reason, 'pieces' => $codesMoved]);
        return $dispId;
    }

    private static function lineOpenInTransit(array $tl): float
    {
        return max(0.0, round(
            (float)$tl['dispatched_qty'] - (float)$tl['received_qty'] - (float)$tl['damaged_qty'] - (float)($tl['lost_qty'] ?? 0) - (float)($tl['returned_qty'] ?? 0),
            3
        ));
    }

    private static function transferOpenInTransit(int $id): float
    {
        return (float)Database::value(
            'SELECT COALESCE(SUM(GREATEST(dispatched_qty - received_qty - damaged_qty - lost_qty - returned_qty, 0)), 0) FROM stock_transfer_lines WHERE transfer_id = ?',
            [$id]
        );
    }

    private static function attachUomTotals(array &$rows): void
    {
        if (!$rows) return;
        $ids = array_values(array_unique(array_map(fn($r) => (int)$r['id'], $rows)));
        $byT = [];
        $agg = Database::fetchAll(
            'SELECT x.transfer_id, i.uom, SUM(x.requested_qty) AS requested, SUM(x.dispatched_qty) AS dispatched,
                    SUM(x.received_qty) AS received, SUM(x.damaged_qty) AS damaged, SUM(x.lost_qty) AS lost, SUM(x.returned_qty) AS returned
               FROM stock_transfer_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id
              WHERE x.transfer_id IN (' . Database::placeholders($ids) . ')
              GROUP BY x.transfer_id, i.uom',
            $ids
        );
        foreach ($agg as $a) {
            $tid = (int)$a['transfer_id'];
            $byT[$tid][] = [
                'uom' => $a['uom'],
                'requested' => round((float)$a['requested'], 3),
                'dispatched' => round((float)$a['dispatched'], 3),
                'received' => round((float)$a['received'], 3),
                'damaged' => round((float)$a['damaged'], 3),
                'lost' => round((float)$a['lost'], 3),
                'returned' => round((float)$a['returned'], 3),
            ];
        }
        foreach ($rows as &$r) {
            $uoms = $byT[(int)$r['id']] ?? [];
            $r['qty_by_uom'] = $uoms;
            $r['mixed_uom'] = count($uoms) > 1;
        }
        unset($r);
    }

    public static function load(int $id): array
    {
        $t = Database::fetch(
            'SELECT t.*, fl.name AS from_name, fl.type AS from_type, tl.name AS to_name, ru.name AS requested_by_name, du.name AS dispatched_by_name, cu.name AS received_by_name
               FROM stock_transfers t JOIN locations fl ON fl.id = t.from_location_id JOIN locations tl ON tl.id = t.to_location_id
               LEFT JOIN users ru ON ru.user_id = t.requested_by LEFT JOIN users du ON du.user_id = t.dispatched_by LEFT JOIN users cu ON cu.user_id = t.received_by
              WHERE t.id = ?', [$id]
        );
        if (!$t) throw AppException::notFound('Transfer');
        $t = Cast::row($t, [], [], ['from_location_id', 'to_location_id', 'version']);
        $t['lines'] = Cast::rows(Database::fetchAll(
            'SELECT x.*, v.variant_sku, v.size, i.name AS item_name, i.uom, i.hsn_code, i.barcode_per_piece,
                    GREATEST(x.dispatched_qty - x.received_qty - x.damaged_qty - x.lost_qty - x.returned_qty, 0) AS in_transit_qty,
                    GREATEST(x.damaged_qty - x.damaged_cleared_qty, 0) AS open_damaged_qty,
                    (SELECT COALESCE(SUM(b.on_hand - b.reserved),0) FROM stock_balances b WHERE b.variant_id = x.variant_id AND b.location_id = ?) AS source_available
               FROM stock_transfer_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id
              WHERE x.transfer_id = ? ORDER BY x.id', [(int)$t['from_location_id'], $id]
        ), ['requested_qty', 'dispatched_qty', 'received_qty', 'damaged_qty', 'lost_qty', 'damaged_cleared_qty', 'returned_qty', 'in_transit_qty', 'open_damaged_qty', 'source_available'], ['barcode_per_piece'], ['variant_id']);
        $piecesByLine = [];
        foreach (Database::fetchAll('SELECT id, transfer_line_id, code, status, location_id FROM piece_barcodes WHERE transfer_id = ? ORDER BY id', [$id]) as $pb) {
            $piecesByLine[(int)$pb['transfer_line_id']][] = ['id' => (int)$pb['id'], 'code' => $pb['code'], 'status' => $pb['status'], 'location_id' => (int)$pb['location_id']];
        }
        $totalValue = 0.0;
        $byUom = [];
        foreach ($t['lines'] as &$line) {
            $cost = Valuation::avgCost((int)$line['variant_id']);
            $qty = $line['dispatched_qty'] > 0 ? $line['dispatched_qty'] : $line['requested_qty'];
            $line['unit_cost'] = $cost;
            $line['line_value'] = round($qty * ($cost ?? 0.0), 2);
            $line['pieces'] = $piecesByLine[(int)$line['id']] ?? [];
            $totalValue += $line['line_value'];
            $u = (string)$line['uom'];
            if (!isset($byUom[$u])) $byUom[$u] = ['uom' => $u, 'requested' => 0.0, 'dispatched' => 0.0, 'received' => 0.0, 'damaged' => 0.0, 'lost' => 0.0, 'returned' => 0.0];
            $byUom[$u]['requested'] = round($byUom[$u]['requested'] + $line['requested_qty'], 3);
            $byUom[$u]['dispatched'] = round($byUom[$u]['dispatched'] + $line['dispatched_qty'], 3);
            $byUom[$u]['received'] = round($byUom[$u]['received'] + $line['received_qty'], 3);
            $byUom[$u]['damaged'] = round($byUom[$u]['damaged'] + $line['damaged_qty'], 3);
            $byUom[$u]['lost'] = round($byUom[$u]['lost'] + $line['lost_qty'], 3);
            $byUom[$u]['returned'] = round($byUom[$u]['returned'] + $line['returned_qty'], 3);
        }
        unset($line);
        $t['qty_by_uom'] = array_values($byUom);
        $t['mixed_uom'] = count($t['qty_by_uom']) > 1;
        $t['total_value'] = round($totalValue, 2);
        $t['eway_threshold'] = Gst::EWAY_BILL_THRESHOLD;
        $t['eway_missing'] = $t['total_value'] > Gst::EWAY_BILL_THRESHOLD && empty($t['ewb_no']);
        $a = Database::fetch("SELECT a.id, a.request_no, a.status, a.decision_note, du.name AS decided_by_name, a.decided_at FROM approval_requests a LEFT JOIN users du ON du.user_id = a.decided_by
                               WHERE a.kind = 'transfer' AND a.ref_type = 'stock_transfer' AND a.ref_id = ? ORDER BY a.id DESC LIMIT 1", [$id]);
        $t['approval'] = $a ? Cast::row($a, [], [], ['id']) : null;
        $la = Database::fetch("SELECT a.id, a.request_no, a.status, a.amount, a.reason, a.decision_note, du.name AS decided_by_name, a.decided_at FROM approval_requests a LEFT JOIN users du ON du.user_id = a.decided_by
                                WHERE a.kind = 'transfer_loss' AND a.ref_type = 'stock_transfer' AND a.ref_id = ? ORDER BY a.id DESC LIMIT 1", [$id]);
        $t['loss_approval'] = $la ? Cast::row($la, ['amount'], [], ['id']) : null;
        $t['damage_dispositions'] = Cast::rows(Database::fetchAll(
            'SELECT d.*, v.variant_sku, i.name AS item_name, i.uom, u.name AS created_by_name, ru.name AS resolved_by_name, rt.transfer_no AS return_transfer_no
               FROM transfer_damage_dispositions d JOIN item_variants v ON v.id = d.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN stock_transfers rt ON rt.id = d.return_transfer_id
               LEFT JOIN users u ON u.user_id = d.created_by LEFT JOIN users ru ON ru.user_id = d.resolved_by
              WHERE d.transfer_id = ? ORDER BY d.id DESC',
            [$id]
        ), ['qty'], [], ['id', 'transfer_id', 'transfer_line_id', 'variant_id', 'location_id', 'approval_id', 'return_transfer_id', 'created_by', 'resolved_by']);
        $t['photos'] = array_map(fn($f) => [
            'id' => (int)$f['id'],
            'kind' => $f['kind'],
            'original_name' => $f['original_name'],
            'caption' => $f['caption'],
            'created_at' => $f['created_at'],
            'url' => '/api/files/' . (int)$f['id'],
            'thumb_url' => '/api/files/' . (int)$f['id'] . '?variant=thumb',
        ], Database::fetchAll(
            "SELECT id, kind, original_name, caption, created_at FROM files WHERE entity_type = 'stock_transfer' AND entity_id = ? AND deleted_at IS NULL ORDER BY id DESC",
            [$id]
        ));
        return $t;
    }

    private function assertEitherSide(Request $request, array $t): void
    {
        if (!Scope::allows($request->user, (int)$t['from_location_id']) && !Scope::allows($request->user, (int)$t['to_location_id'])) {
            throw AppException::forbidden('You do not have access to this transfer.');
        }
    }
}
