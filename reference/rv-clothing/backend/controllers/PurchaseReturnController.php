<?php
declare(strict_types=1);

/**
 * PU-f Purchase returns — goods going back to a vendor, as a document of its own.
 *
 *   draft → dispatched → credited          cancelled (a draft only)
 *
 * Made from a goods receipt (lines pre-filled with the rejected quantity still held and the accepted quantity
 * still in stock) or by vendor from the stock at a location. Dispatching takes the quantities out of the right
 * bucket (`supplier_return` movements — the ledger refuses metres already cut or sent away) and raises the
 * GST debit note (DebitNoteController). The return becomes `credited` once its debit note is fully adjusted.
 * Transport details (transporter, LR no., vehicle, e-way bill) go on the challan.
 */
class PurchaseReturnController
{
    private const SORT = ['return_no' => 'pr.return_no', 'date' => 'pr.return_date', 'supplier' => 's.name', 'status' => 'pr.status', 'value' => 'value'];
    private const REASONS = ['defect' => 'Defect', 'wrong_item' => 'Wrong item', 'excess' => 'Excess supplied', 'quality' => 'Quality', 'other' => 'Other'];

    // GET /purchase-returns?tab=draft|awaiting_replacement|awaiting_money|settled|any&status=&supplier_id=&grn_id=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $tab = (string)$request->query('tab', '');
        $status = (string)$request->query('status', '');
        if ($tab === 'draft') {
            $where .= " AND pr.status = 'draft'";
        } elseif ($tab === 'awaiting_replacement') {
            $where .= " AND pr.status = 'awaiting_replacement'";
        } elseif ($tab === 'awaiting_money') {
            $where .= " AND pr.status = 'dispatched' AND COALESCE(dn.status, 'open') IN ('open', 'part_adjusted')";
        } elseif ($tab === 'settled') {
            $where .= " AND pr.status IN ('credited', 'replaced')";
        } elseif ($tab === '' && in_array($status, ['draft', 'dispatched', 'awaiting_replacement', 'replaced', 'credited', 'cancelled'], true)) {
            $where .= ' AND pr.status = ?';
            $params[] = $status;
        }
        if ($sid = (int)$request->query('supplier_id', 0)) { $where .= ' AND pr.supplier_id = ?'; $params[] = $sid; }
        if ($gid = (int)$request->query('grn_id', 0)) { $where .= ' AND pr.grn_id = ?'; $params[] = $gid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (pr.return_no LIKE ? OR s.name LIKE ? OR g.grn_no LIKE ? OR dn.dn_no LIKE ? OR pr.lr_no LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $where .= Scope::sql($request->user, 'pr.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "pr.id, pr.return_no, pr.supplier_id, pr.grn_id, pr.return_date, pr.reason, pr.settlement, pr.status, pr.transporter, pr.lr_no, pr.debit_note_id, s.name AS supplier_name, l.name AS location_name,
             g.grn_no, dn.dn_no, dn.total AS dn_total, dn.adjusted AS dn_adjusted, dn.status AS dn_status,
             (SELECT COUNT(*) FROM purchase_return_lines x WHERE x.return_id = pr.id) AS line_count,
             (SELECT GROUP_CONCAT(DISTINCT i.uom) FROM purchase_return_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.return_id = pr.id) AS uoms,
             (SELECT COALESCE(SUM(x.qty),0) FROM purchase_return_lines x WHERE x.return_id = pr.id) AS total_qty,
             (SELECT COALESCE(SUM(x.replaced_qty),0) FROM purchase_return_lines x WHERE x.return_id = pr.id) AS replaced_qty,
             (SELECT COALESCE(SUM(x.qty * x.rate * (1 + x.tax_rate / 100)),0) FROM purchase_return_lines x WHERE x.return_id = pr.id) AS value",
            'FROM purchase_returns pr JOIN parties s ON s.id = pr.supplier_id JOIN locations l ON l.id = pr.location_id LEFT JOIN goods_receipts g ON g.id = pr.grn_id LEFT JOIN debit_notes dn ON dn.id = pr.debit_note_id' . $where,
            $params, self::SORT, 'date', 'desc');
        $cp = [];
        $cScope = Scope::sql($request->user, 'pr.location_id', $cp);
        $c = Cast::counts('SELECT pr.status AS k, COUNT(*) AS c FROM purchase_returns pr WHERE 1 = 1' . $cScope . ' GROUP BY pr.status', $cp);
        $ap = [];
        $aScope = Scope::sql($request->user, 'pr.location_id', $ap);
        $awaitingMoney = (int)Database::value("SELECT COUNT(*) FROM purchase_returns pr LEFT JOIN debit_notes dn ON dn.id = pr.debit_note_id WHERE pr.status = 'dispatched' AND COALESCE(dn.status, 'open') IN ('open', 'part_adjusted'){$aScope}", $ap);
        $settled = ($c['credited'] ?? 0) + ($c['replaced'] ?? 0);
        if (Scope::locations($request->user) === null) {
            $dnCount = (int)Database::value('SELECT COUNT(*) FROM debit_notes');
            $openDnCount = (int)Database::value("SELECT COUNT(*) FROM debit_notes WHERE status IN ('open','part_adjusted')");
        } else {
            $dp = [];
            $dScope = Scope::sql($request->user, 'pr.location_id', $dp);
            $dnCount = (int)Database::value("SELECT COUNT(DISTINCT dn.id) FROM debit_notes dn JOIN purchase_returns pr ON pr.id = dn.purchase_return_id WHERE 1 = 1{$dScope}", $dp);
            $openDnCount = (int)Database::value("SELECT COUNT(DISTINCT dn.id) FROM debit_notes dn JOIN purchase_returns pr ON pr.id = dn.purchase_return_id WHERE dn.status IN ('open','part_adjusted'){$dScope}", $dp);
        }
        Response::paginated(Cast::rows($rows, ['dn_total', 'dn_adjusted', 'total_qty', 'replaced_qty', 'value'], [], ['supplier_id', 'grn_id', 'debit_note_id', 'line_count']), $pg, 200, ['summary' => ['counts' => [
            'all' => array_sum($c), 'any' => array_sum($c),
            'draft' => $c['draft'] ?? 0,
            'awaiting_replacement' => $c['awaiting_replacement'] ?? 0,
            'awaiting_money' => $awaitingMoney,
            'settled' => $settled,
            'dispatched' => $c['dispatched'] ?? 0,
            'replaced' => $c['replaced'] ?? 0,
            'credited' => $c['credited'] ?? 0,
            'cancelled' => $c['cancelled'] ?? 0,
            'debit_notes' => $dnCount, 'open_debit_notes' => $openDnCount,
        ]]]);
    }

    // GET /purchase-returns/{id}
    public function show(Request $request): void
    {
        $r = self::load((int)$request->param('id'));
        Scope::assert($request, (int)$r['location_id']);
        Response::success($r);
    }

    /**
     * GET /purchase-returns/candidates?grn_id=            lines of a goods receipt that can still go back
     * GET /purchase-returns/candidates?supplier_id=&location_id=   stock at a location of items this vendor supplied
     */
    public function candidates(Request $request): void
    {
        $grnId = (int)$request->query('grn_id', 0);
        if ($grnId) {
            $g = Database::fetch('SELECT * FROM goods_receipts WHERE id = ?', [$grnId]);
            if (!$g) throw AppException::notFound('Goods receipt');
            Scope::assert($request, (int)$g['location_id']);
            if ($g['status'] === 'cancelled') throw AppException::invalidState('This goods receipt was cancelled.');
            $out = [];
            foreach (Database::fetchAll('SELECT gl.*, ' . Stock::LABEL_SQL . ' AS label, i.uom FROM goods_receipt_lines gl JOIN item_variants v ON v.id = gl.variant_id JOIN items i ON i.id = v.item_id WHERE gl.grn_id = ? ORDER BY gl.id', [$grnId]) as $gl) {
                $rej = self::returnable($gl, 'rejected', null);
                $acc = self::returnable($gl, 'accepted', null);
                $receivedToPrep = self::grnLineReceivedToPrep((int)$gl['id']);
                $prepStock = $receivedToPrep ? Stock::bucket((int)$gl['variant_id'], (int)$g['location_id'], (string)$gl['lot_no'], 'preparation') : 0.0;
                $prepLeft = round(min(max(0.0, $acc), $prepStock), 3);
                $usableLeft = round(max(0.0, $acc - $prepLeft), 3);
                if ($rej <= 0.0004 && $acc <= 0.0004) continue;
                $out[] = ['grn_line_id' => (int)$gl['id'], 'variant_id' => (int)$gl['variant_id'], 'label' => $gl['label'], 'uom' => $gl['uom'], 'lot_no' => $gl['lot_no'], 'rate' => (float)$gl['rate'], 'tax_rate' => (float)$gl['tax_rate'],
                    'rejected_left' => max(0.0, $rej), 'accepted_left' => max(0.0, $acc), 'preparation_left' => $prepLeft, 'usable_left' => $usableLeft, 'received' => (float)$gl['qty_received']];
            }
            Response::success(['grn' => ['id' => (int)$g['id'], 'grn_no' => $g['grn_no'], 'supplier_id' => (int)$g['supplier_id'], 'location_id' => (int)$g['location_id']], 'lines' => $out]);
        }
        $sid = (int)$request->query('supplier_id', 0);
        $loc = (int)$request->query('location_id', 0);
        if (!$sid || !$loc) throw AppException::validation(['grn_id' => 'Choose a goods receipt, or a supplier and a location']);
        Scope::assert($request, $loc);
        Stock::location($loc);
        $rows = Database::fetchAll(
            'SELECT b.variant_id, b.lot_no, ' . Stock::LABEL_SQL . ' AS label, i.uom, gl.rate, gl.tax_rate
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id
               JOIN goods_receipt_lines gl ON gl.id = (
                    SELECT x.id FROM goods_receipt_lines x JOIN goods_receipts g ON g.id = x.grn_id
                     WHERE g.supplier_id = ? AND g.status <> \'cancelled\' AND x.variant_id = b.variant_id
                       AND x.lot_no = b.lot_no AND (g.location_id = b.location_id OR b.lot_no <> \'\')
                     ORDER BY g.receipt_date DESC, x.id DESC LIMIT 1)
              WHERE b.location_id = ? AND (b.on_hand > 0 OR b.quarantine > 0 OR b.preparation > 0)
              ORDER BY i.name, v.sort_order, b.lot_no', [$sid, $loc]
        );
        $out = [];
        foreach ($rows as $b) {
            $stock = self::vendorLotStock($sid, $loc, (int)$b['variant_id'], $b['lot_no']);
            if (array_sum($stock) <= 0.0004) continue;
            $out[] = Cast::row($b, ['rate', 'tax_rate'], [], ['variant_id']) + $stock;
        }
        Response::success(['lines' => $out]);
    }

    /**
     * POST /purchase-returns  (Idempotency-Key required)
     * { grn_id? | (supplier_id, location_id), return_date?, reason, transporter?, lr_no?, vehicle_no?, ewb_no?, notes?, dispatch?: bool,
     *   lines: [{ grn_line_id? | (variant_id, lot_no?, rate), qty, from_bucket?, tax_rate? }] }
     */
    public function store(Request $request): void
    {
        $d = $this->read($request);
        Scope::assert($request, $d['head']['location_id']);
        Idempotency::run($request, 'purchase_returns.create', function () use ($request, $d) {
            $id = self::insertDraft($request, $d['head'], $d['lines']);
            $no = Database::value('SELECT return_no FROM purchase_returns WHERE id = ?', [$id]);
            if ($d['dispatch']) self::dispatchLocked($request, $id);
            $dispMsg = $d['head']['settlement'] === 'replacement' ? "Return $no dispatched; awaiting replacement" : "Return $no dispatched with its debit note";
            return [self::load($id), $d['dispatch'] ? $dispMsg : "Return $no saved as draft", 201];
        }, true);
    }

    // PUT /purchase-returns/{id} — a draft only.
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->read($request);
        $loaded = EditVersion::from($request->body());
        Idempotency::run($request, 'purchase_returns.update', function () use ($request, $id, $d, $loaded) {
            $row = $this->lock($request, $id);
            if ($loaded !== null && (int)$row['version'] !== $loaded) throw EditVersion::conflict('Return ' . $row['return_no']);
            if ($row['status'] !== 'draft') throw AppException::invalidState('Only a draft return can be edited (this one is ' . $row['status'] . ').');
            Scope::assert($request, $d['head']['location_id']);
            $lines = self::resolveLines($d['head'], $d['lines'], $id);
            $beforeLines = Database::fetchAll('SELECT * FROM purchase_return_lines WHERE return_id = ? ORDER BY id', [$id]);
            Database::update('purchase_returns', $d['head'] + ['version' => (int)$row['version'] + 1], ['id' => $id]);
            Database::execute('DELETE FROM purchase_return_lines WHERE return_id = ?', [$id]);
            foreach ($lines as $l) Database::insert('purchase_return_lines', ['return_id' => $id] + $l);
            Audit::log($request, 'purchase_return_updated', 'purchase_returns', $id, ['header' => $row, 'lines' => $beforeLines], ['header' => $d['head'], 'lines' => $lines]);
            if ($d['dispatch']) self::dispatchLocked($request, $id);
            $dispMsg = $d['head']['settlement'] === 'replacement' ? 'Return dispatched; awaiting replacement' : 'Return dispatched with its debit note';
            return [self::load($id), $d['dispatch'] ? $dispMsg : 'Return saved'];
        });
    }

    // POST /purchase-returns/{id}/dispatch  (Idempotency-Key required)
    public function dispatch(Request $request): void
    {
        $id = (int)$request->param('id');
        Idempotency::run($request, 'purchase_returns.dispatch', function () use ($request, $id) {
            $row = $this->lock($request, $id);
            $no = self::dispatchLocked($request, $id);
            $msg = ($row['settlement'] ?? 'credit') === 'replacement' ? "Return $no dispatched; awaiting replacement" : (Database::value('SELECT debit_note_id FROM purchase_returns WHERE id = ?', [$id]) ? "Return $no dispatched; debit note raised" : "Return $no dispatched. The supplier had not billed these pieces, so there is no debit note");
            return [self::load($id), $msg];
        }, true);
    }

    /**
     * POST /purchase-returns/{id}/convert-to-debit-note  (Idempotency-Key required)
     * { reason } — turns the unreplaced part of an awaiting_replacement return into a debit note.
     */
    public function convertToDebitNote(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Idempotency::run($request, 'purchase_returns.convert_dn', function () use ($request, $id, $reason) {
            $row = $this->lock($request, $id);
            if (($row['settlement'] ?? 'credit') !== 'replacement' || $row['status'] !== 'awaiting_replacement') {
                throw AppException::invalidState('Only an awaiting replacement return can be converted to a debit note.');
            }
            $lines = Database::fetchAll('SELECT * FROM purchase_return_lines WHERE return_id = ? ORDER BY id FOR UPDATE', [$id]);
            $dnLines = [];
            $poIds = [];
            foreach ($lines as $l) {
                $out = round((float)$l['qty'] - (float)$l['replaced_qty'], 3);
                if ($out <= 0.0004) continue;
                $dnLines[] = ['qty' => $out] + $l;
                if ($l['grn_line_id'] !== null) {
                    $glPo = Database::fetch('SELECT gl.po_line_id, pl.po_id FROM goods_receipt_lines gl JOIN purchase_order_lines pl ON pl.id = gl.po_line_id WHERE gl.id = ? FOR UPDATE', [(int)$l['grn_line_id']]);
                    if ($glPo) {
                        if ($l['from_bucket'] === 'accepted') {
                            Database::execute('UPDATE purchase_order_lines SET received_qty = received_qty + ? WHERE id = ?', [$out, (int)$glPo['po_line_id']]);
                        }
                        $poIds[] = (int)$glPo['po_id'];
                    }
                }
            }
            if (!$dnLines) {
                throw AppException::invalidState('All lines on this return have already been replaced.');
            }
            $dnId = DebitNoteController::createForReturn($request, $row, $dnLines);
            if (!$dnId) throw AppException::businessRule('The supplier has not billed these pieces, so there is nothing to charge back.');
            $dnNo = (string)Database::value('SELECT dn_no FROM debit_notes WHERE id = ?', [$dnId]);
            Database::execute('UPDATE supplier_returns SET debit_note_ref = COALESCE(debit_note_ref, ?) WHERE purchase_return_id = ?', [$dnNo, $id]);
            Database::execute("UPDATE purchase_returns SET status = 'dispatched', debit_note_id = ?, version = version + 1 WHERE id = ?", [$dnId, $id]);
            foreach (array_values(array_unique($poIds)) as $poId) {
                PurchaseController::b2SyncPoStatus($poId);
            }
            Audit::log($request, 'purchase_return_converted_dn', 'purchase_returns', $id, ['status' => 'awaiting_replacement'], ['status' => 'dispatched', 'debit_note' => $dnNo, 'reason' => $reason]);
            return [self::load($id), "Converted remaining quantity on {$row['return_no']} to debit note $dnNo"];
        }, true);
    }

    // POST /purchase-returns/{id}/cancel { reason } — a draft only.
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        $r = Database::transaction(function () use ($request, $id, $reason) {
            $row = $this->lock($request, $id);
            if ($row['status'] !== 'draft') {
                throw AppException::invalidState($row['status'] === 'cancelled' ? 'This return is already cancelled.' : 'Goods have already gone back to the supplier. Adjust or cancel its debit note instead.');
            }
            Database::execute("UPDATE purchase_returns SET status = 'cancelled', cancel_reason = ?, version = version + 1 WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'purchase_return_cancelled', 'purchase_returns', $id, null, ['reason' => $reason]);
            return self::load($id);
        });
        Response::success($r, 'Return cancelled');
    }

    // ── Shared with the goods-receipt return endpoint ───────────────────────

    /** A draft from a goods receipt row (legacy single-line return). Returns the new return's id. */
    public static function createFromGrn(Request $request, array $grn, array $data): int
    {
        $head = [
            'supplier_id' => (int)$grn['supplier_id'], 'grn_id' => (int)$grn['id'], 'location_id' => (int)$grn['location_id'], 'return_date' => $data['return_date'],
            'reason' => $data['reason'] ?? 'other', 'notes' => isset($data['notes']) ? mb_substr((string)$data['notes'], 0, 2000) : null,
            'transporter' => null, 'lr_no' => null, 'vehicle_no' => null, 'ewb_no' => null,
        ];
        return self::insertDraft($request, $head, $data['lines']);
    }

    /** @return int id */
    private static function insertDraft(Request $request, array $head, array $lines): int
    {
        $resolved = self::resolveLines($head, $lines, null);
        $head += ['return_no' => Sequence::next('purchase_return'), 'status' => 'draft', 'created_by' => (int)$request->user['user_id']];
        $id = Database::insert('purchase_returns', $head);
        foreach ($resolved as $l) Database::insert('purchase_return_lines', ['return_id' => $id] + $l);
        Audit::log($request, 'purchase_return_created', 'purchase_returns', $id, null, ['return_no' => $head['return_no'], 'lines' => count($resolved)]);
        return $id;
    }

    /**
     * Check each line against what can still go back and fill variant / lot / rate / tax.
     * @return array<int,array> rows for purchase_return_lines
     */
    private static function resolveLines(array $head, array $lines, ?int $exceptReturnId): array
    {
        if (!$lines) throw AppException::validation(['lines' => 'Add at least one item to return']);
        $out = [];
        $seen = [];
        $grn = null;
        if ($head['grn_id'] !== null) {
            $grn = Database::fetch('SELECT * FROM goods_receipts WHERE id = ?', [(int)$head['grn_id']]);
            if (!$grn) throw AppException::validation(['grn_id' => 'Goods receipt not found']);
            if ($grn['status'] === 'cancelled') throw AppException::invalidState('That goods receipt was cancelled, so nothing can be returned from it.');
            if ((int)$grn['supplier_id'] !== (int)$head['supplier_id']) throw AppException::validation(['grn_id' => 'That goods receipt is from a different supplier']);
        }
        foreach ($lines as $i => $l) {
            $bucket = $l['from_bucket'];
            if ($grn) {
                $gl = Database::fetch('SELECT * FROM goods_receipt_lines WHERE id = ? AND grn_id = ?', [$l['grn_line_id'], (int)$grn['id']]);
                if (!$gl) throw AppException::validation(["lines.$i.grn_line_id" => 'That line is not on this goods receipt']);
                $v = Stock::variant((int)$gl['variant_id']);
                $left = self::returnable($gl, $bucket, $exceptReturnId);
                if ($l['qty'] > $left + 0.0005) {
                    throw AppException::businessRule(sprintf('Only %s of the %s quantity on this line can still be returned (%s).', Stock::fmt(max(0.0, $left)), $bucket, $v['label']));
                }
                // The goods must still be where the return leaves from.
                $here = Stock::bucket((int)$gl['variant_id'], (int)$head['location_id'], (string)$gl['lot_no'], match ($bucket) { 'rejected' => 'quarantine', 'preparation' => 'preparation', default => 'on_hand' })
                    + ($bucket === 'accepted' ? Stock::bucket((int)$gl['variant_id'], (int)$head['location_id'], (string)$gl['lot_no'], 'preparation') : 0.0);
                if ($l['qty'] > $here + 0.0005) {
                    $at = Database::fetchAll('SELECT l.name, SUM(b.on_hand) AS q FROM stock_balances b JOIN locations l ON l.id = b.location_id WHERE b.variant_id = ? AND b.lot_no = ? AND b.on_hand > 0 AND b.location_id <> ? GROUP BY l.id, l.name', [(int)$gl['variant_id'], (string)$gl['lot_no'], (int)$head['location_id']]);
                    throw AppException::businessRule($v['label'] . ': only ' . Stock::fmt(max(0.0, $here)) . ' is at ' . Stock::location((int)$head['location_id'])['name'] . ($at ? '. The rest is at ' . implode(', ', array_map(fn($x) => $x['name'] . ' (' . Stock::fmt((float)$x['q']) . ')', $at)) . ': transfer it back first' : '') . '.');
                }
                if (isset($seen[$l['grn_line_id'] . $bucket])) throw AppException::validation(["lines.$i.grn_line_id" => $v['label'] . ' is listed twice for the same stock']);
                $seen[$l['grn_line_id'] . $bucket] = true;
                $out[] = ['grn_line_id' => (int)$gl['id'], 'variant_id' => (int)$gl['variant_id'], 'lot_no' => (string)$gl['lot_no'], 'qty' => $l['qty'],
                    'rate' => $l['rate'] ?? (float)$gl['rate'], 'tax_rate' => $l['tax_rate'] ?? (float)$gl['tax_rate'], 'from_bucket' => $bucket,
                    'piece_codes' => !empty($l['piece_codes']) ? json_encode(PieceBarcodes::parseCodes($l['piece_codes'])) : null];
            } else {
                if (empty($l['variant_id'])) throw AppException::validation(["lines.$i.variant_id" => 'Choose the item']);
                $v = Stock::variant((int)$l['variant_id']);
                Stock::assertWholeUnits($v, $l['qty']);
                if ($l['rate'] === null) throw AppException::validation(["lines.$i.rate" => $v['label'] . ': enter the rate to credit']);
                $key = $l['variant_id'] . '|' . $l['lot_no'] . '|' . $bucket;
                if (isset($seen[$key])) throw AppException::validation(["lines.$i.variant_id" => $v['label'] . ' is listed twice for the same lot']);
                $seen[$key] = true;
                self::assertVendorLotStock($head, $l);
                $tax = $l['tax_rate'] ?? (float)(Database::value('SELECT i.tax_rate FROM items i JOIN item_variants x ON x.item_id = i.id WHERE x.id = ?', [(int)$l['variant_id']]) ?? 0);
                $out[] = ['grn_line_id' => null, 'variant_id' => (int)$l['variant_id'], 'lot_no' => $l['lot_no'], 'qty' => $l['qty'], 'rate' => $l['rate'], 'tax_rate' => $tax, 'from_bucket' => $bucket,
                    'piece_codes' => !empty($l['piece_codes']) ? json_encode(PieceBarcodes::parseCodes($l['piece_codes'])) : null];
            }
        }
        return $out;
    }

    private static function grnLineReceivedToPrep(int $grnLineId): bool
    {
        return (bool)Database::value(
            "SELECT 1 FROM stock_movements WHERE source_type = 'goods_receipt' AND source_line_id = ? AND bucket = 'preparation' AND qty > 0 LIMIT 1",
            [$grnLineId]
        );
    }

    /** What of a GRN line's rejected / accepted (incl. preparation) quantity can still be returned (other drafts count as taken). */
    private static function returnable(array $gl, string $bucket, ?int $exceptReturnId): float
    {
        if ($bucket === 'rejected') {
            $base = (float)$gl['qty_rejected'];
            $returned = (float)Database::value("SELECT COALESCE(SUM(qty),0) FROM supplier_returns WHERE grn_line_id = ? AND from_bucket = 'rejected'", [(int)$gl['id']]);
            $drafted = (float)Database::value(
                "SELECT COALESCE(SUM(x.qty),0) FROM purchase_return_lines x JOIN purchase_returns r ON r.id = x.return_id
                  WHERE x.grn_line_id = ? AND x.from_bucket = 'rejected' AND r.status = 'draft' AND r.id <> ?", [(int)$gl['id'], $exceptReturnId ?? 0]
            );
            return round($base - $returned - $drafted, 3);
        }
        if (Database::value('SELECT work_order_id FROM goods_receipts WHERE id = ?', [(int)$gl['grn_id']])) return 0.0;
        $base = (float)$gl['qty_accepted'];
        $returned = (float)Database::value("SELECT COALESCE(SUM(qty),0) FROM supplier_returns WHERE grn_line_id = ? AND from_bucket IN ('accepted','preparation')", [(int)$gl['id']]);
        $drafted = (float)Database::value(
            "SELECT COALESCE(SUM(x.qty),0) FROM purchase_return_lines x JOIN purchase_returns r ON r.id = x.return_id
              WHERE x.grn_line_id = ? AND x.from_bucket IN ('accepted','preparation') AND r.status = 'draft' AND r.id <> ?", [(int)$gl['id'], $exceptReturnId ?? 0]
        );
        return round($base - $returned - $drafted, 3);
    }

    private static function returnableOnHand(int $variant, int $location, string $lot): float
    {
        $lotQty = Stock::bucket($variant, $location, $lot, 'on_hand');
        $available = Stock::available($variant, $location);
        if (Stock::location($location)['type'] === 'unit') {
            $lotQty -= WoReservations::committedAt($variant, $location, $lot);
            $available -= WoReservations::committedAt($variant, $location);
        }
        return max(0.0, round(min($lotQty, $available), 3));
    }

    /** A by-vendor return needs a stock pool whose remaining goods can all be traced to that vendor. */
    private static function vendorLotStock(int $supplier, int $location, int $variant, string $lot, bool $lock = false): array
    {
        if ($lock) WoReservations::lockStock($variant, $location);
        $movements = Database::fetchAll(
            "SELECT m.bucket, m.qty, m.movement_type, m.source_id, g.supplier_id, gl.qc_status
               FROM stock_movements m
               LEFT JOIN goods_receipts g ON m.source_type = 'goods_receipt' AND g.id = m.source_id
               LEFT JOIN goods_receipt_lines gl ON gl.id = m.source_line_id AND gl.grn_id = g.id
              WHERE m.variant_id = ? AND m.location_id = ? AND m.lot_no = ? AND (g.id IS NULL OR g.status <> 'cancelled')
              ORDER BY m.id" . ($lock ? ' FOR UPDATE' : ''),
            [$variant, $location, $lot]
        );
        $remaining = ['on_hand' => 0.0, 'quarantine' => 0.0, 'preparation' => 0.0];
        $verified = array_fill_keys(array_keys($remaining), false);
        $prepared = [];
        $namedLotVerified = null;
        foreach ($movements as $move) {
            $bucket = $move['bucket'];
            if (!array_key_exists($bucket, $remaining)) continue;
            $qty = (float)$move['qty'];
            if ($qty > 0) {
                $fromVendor = (int)$move['supplier_id'] === $supplier
                    && $move['qc_status'] !== null && $move['qc_status'] !== 'pending';
                if ($move['movement_type'] === 'prep_ready') {
                    $fromVendor = $prepared[$move['source_id']] ?? false;
                } elseif ($bucket === 'on_hand' && $lot !== '' && in_array($move['movement_type'], ['transfer_in', 'transfer_out'], true)) {
                    $namedLotVerified ??= self::verifiedNamedLot($supplier, $variant, $lot, $lock);
                    $fromVendor = $namedLotVerified;
                }
                // Once mixed, a pool stays unverified until its movements take it back to zero.
                $verified[$bucket] = $fromVendor && ($remaining[$bucket] <= 0.0004 || $verified[$bucket]);
            } elseif ($move['movement_type'] === 'prep_ready' && $bucket === 'preparation') {
                $prepared[$move['source_id']] = $verified[$bucket];
            }
            $remaining[$bucket] = round($remaining[$bucket] + $qty, 3);
        }
        foreach ($remaining as $bucket => &$qty) {
            $physical = $bucket === 'on_hand'
                ? self::returnableOnHand($variant, $location, $lot)
                : Stock::bucket($variant, $location, $lot, $bucket);
            $qty = $verified[$bucket] ? max(0.0, min($qty, $physical)) : 0.0;
        }
        return $remaining;
    }

    /** A numbered lot keeps its source through transfers when every stock addition traces to one vendor. */
    private static function verifiedNamedLot(int $supplier, int $variant, string $lot, bool $lock): bool
    {
        $origins = Database::fetchColumn(
            "SELECT IF(gl.id IS NOT NULL, g.supplier_id, NULL) FROM stock_movements m
               LEFT JOIN goods_receipts g ON m.source_type = 'goods_receipt' AND g.id = m.source_id
               LEFT JOIN goods_receipt_lines gl ON gl.id = m.source_line_id AND gl.grn_id = g.id
              WHERE m.variant_id = ? AND m.lot_no = ? AND m.qty > 0 AND (g.id IS NULL OR g.status <> 'cancelled')
                AND m.movement_type NOT IN ('transfer_in', 'transfer_out', 'prep_ready')" . ($lock ? ' FOR UPDATE' : ''),
            [$variant, $lot]
        );
        return $origins && array_unique(array_map('intval', $origins)) === [$supplier];
    }

    private static function assertVendorLotStock(array $head, array $line): void
    {
        $variant = (int)$line['variant_id'];
        $stock = self::vendorLotStock((int)$head['supplier_id'], (int)$head['location_id'], $variant, (string)$line['lot_no'], true);
        $bucket = match ($line['from_bucket']) { 'rejected' => 'quarantine', 'preparation' => 'preparation', default => 'on_hand' };
        if ((float)$line['qty'] > $stock[$bucket] + 0.0005) {
            $v = Stock::variant($variant);
            throw AppException::businessRule(sprintf('Only %s %s of %s can be traced to this supplier in this stock.', Stock::fmt($stock[$bucket]), $v['uom'], $v['label']));
        }
    }

    /**
     * Dispatch a draft inside the caller's transaction: stock out, movement records, debit note. Returns the return number.
     * $debitNoteRef: a reference the vendor quoted, kept on the movement record.
     */
    public static function dispatchLocked(Request $request, int $id, ?string $debitNoteRef = null): string
    {
        $row = Database::fetch('SELECT * FROM purchase_returns WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Purchase return');
        Scope::assert($request, (int)$row['location_id']);
        if ($row['status'] !== 'draft') throw AppException::invalidState('This return is already ' . $row['status'] . '.');
        $lines = Database::fetchAll('SELECT * FROM purchase_return_lines WHERE return_id = ? ORDER BY id FOR UPDATE', [$id]);
        if (!$lines) throw AppException::validation(['lines' => 'There is nothing in this return']);
        $uid = (int)$request->user['user_id'];
        $loc = (int)$row['location_id'];
        $label = self::REASONS[$row['reason']] ?? 'Return';
        $reasonText = ($row['reason'] === 'other' && trim((string)$row['notes']) !== '') ? mb_substr(trim((string)$row['notes']), 0, 60) : $label;
        $n = 0;
        $dnLines = [];
        $poIds = [];
        $isReplacement = ($row['settlement'] ?? 'credit') === 'replacement';
        foreach ($lines as $l) {
            $n++;
            $bucket = $l['from_bucket'];
            if ($row['grn_id'] === null) self::assertVendorLotStock($row, $l);
            $grnLine = $l['grn_line_id'] !== null ? Database::fetch('SELECT * FROM goods_receipt_lines WHERE id = ? FOR UPDATE', [(int)$l['grn_line_id']]) : null;
            if ($grnLine) {
                $left = self::returnable($grnLine, $bucket, $id);
                if ((float)$l['qty'] > $left + 0.0005) {
                    throw AppException::businessRule('Only ' . Stock::fmt(max(0.0, $left)) . ' of the ' . $bucket . ' quantity on ' . Stock::variant((int)$l['variant_id'])['label'] . ' can still be returned.');
                }
            }
            $srId = Database::insert('supplier_returns', [
                'return_no' => $row['return_no'] . '/' . $n, 'grn_id' => $row['grn_id'], 'grn_line_id' => $l['grn_line_id'], 'qty' => $l['qty'], 'from_bucket' => $bucket,
                'reason' => $reasonText, 'condition_note' => null, 'debit_note_ref' => $debitNoteRef, 'return_date' => $row['return_date'], 'created_by' => $uid, 'purchase_return_id' => $id,
            ]);
            // From accepted/preparation stock the ledger refuses metres already consumed or transferred away; always record unitCost (GA2-13).
            $unitCost = (float)$l['rate'];
            $lineQty = (float)$l['qty'];
            $srcLineId = $l['grn_line_id'] !== null ? (int)$l['grn_line_id'] : null;
            if ($bucket === 'rejected') {
                Stock::move((int)$l['variant_id'], $loc, (string)$l['lot_no'], -$lineQty, 'supplier_return', 'supplier_return', $srId, $srcLineId, $uid, 'quarantine', $reasonText, $unitCost);
            } elseif ($bucket === 'preparation') {
                Stock::move((int)$l['variant_id'], $loc, (string)$l['lot_no'], -$lineQty, 'supplier_return', 'supplier_return', $srId, $srcLineId, $uid, 'preparation', $reasonText, $unitCost);
            } else {
                // For accepted stock on needs_labelling items, stock may sit in preparation before labelling completes.
                if (Stock::location($loc)['type'] === 'unit') WoReservations::lockStock((int)$l['variant_id'], $loc);
                $onHandAvail = self::returnableOnHand((int)$l['variant_id'], $loc, (string)$l['lot_no']);
                $prepAvail = Stock::bucket((int)$l['variant_id'], $loc, (string)$l['lot_no'], 'preparation');
                $preferPrep = $grnLine && self::grnLineReceivedToPrep((int)$grnLine['id']) && $prepAvail > 0.0004;
                if ($preferPrep && $prepAvail + 0.0005 >= $lineQty) {
                    Stock::move((int)$l['variant_id'], $loc, (string)$l['lot_no'], -$lineQty, 'supplier_return', 'supplier_return', $srId, $srcLineId, $uid, 'preparation', $reasonText, $unitCost);
                } elseif ($preferPrep && $prepAvail + $onHandAvail + 0.0005 >= $lineQty) {
                    Stock::move((int)$l['variant_id'], $loc, (string)$l['lot_no'], -$prepAvail, 'supplier_return', 'supplier_return', $srId, $srcLineId, $uid, 'preparation', $reasonText, $unitCost);
                    $remOnHand = round($lineQty - $prepAvail, 3);
                    if ($remOnHand > 0.0004) {
                        Stock::move((int)$l['variant_id'], $loc, (string)$l['lot_no'], -$remOnHand, 'supplier_return', 'supplier_return', $srId, $srcLineId, $uid, 'on_hand', $reasonText, $unitCost);
                    }
                } elseif ($onHandAvail + 0.0005 >= $lineQty) {
                    Stock::move((int)$l['variant_id'], $loc, (string)$l['lot_no'], -$lineQty, 'supplier_return', 'supplier_return', $srId, $srcLineId, $uid, 'on_hand', $reasonText, $unitCost);
                } elseif ($prepAvail + 0.0005 >= $lineQty && $grnLine) {
                    Stock::move((int)$l['variant_id'], $loc, (string)$l['lot_no'], -$lineQty, 'supplier_return', 'supplier_return', $srId, $srcLineId, $uid, 'preparation', $reasonText, $unitCost);
                } elseif ($onHandAvail + $prepAvail + 0.0005 >= $lineQty && $grnLine) {
                    if ($onHandAvail > 0.0004) {
                        Stock::move((int)$l['variant_id'], $loc, (string)$l['lot_no'], -$onHandAvail, 'supplier_return', 'supplier_return', $srId, $srcLineId, $uid, 'on_hand', $reasonText, $unitCost);
                    }
                    $remPrep = round($lineQty - $onHandAvail, 3);
                    if ($remPrep > 0.0004) {
                        Stock::move((int)$l['variant_id'], $loc, (string)$l['lot_no'], -$remPrep, 'supplier_return', 'supplier_return', $srId, $srcLineId, $uid, 'preparation', $reasonText, $unitCost);
                    }
                } else {
                    Stock::move((int)$l['variant_id'], $loc, (string)$l['lot_no'], -$lineQty, 'supplier_return', 'supplier_return', $srId, $srcLineId, $uid, 'on_hand', $reasonText, $unitCost);
                }
            }
            Database::execute('UPDATE purchase_return_lines SET supplier_return_id = ? WHERE id = ?', [$srId, (int)$l['id']]);
            PieceBarcodes::returnToSupplier(
                $request,
                $id,
                (int)$l['id'],
                (int)$l['variant_id'],
                $loc,
                $srcLineId,
                $lineQty,
                PieceBarcodes::parseCodes(!empty($l['piece_codes']) ? json_decode((string)$l['piece_codes'], true) : []),
                $reasonText,
                $row['grn_id'] === null ? [
                    'supplier_id' => (int)$row['supplier_id'],
                    'lot_no' => (string)$l['lot_no'],
                    'status' => match ($bucket) { 'rejected' => 'quarantine', 'preparation' => 'preparation', default => 'in_stock' },
                ] : null
            );
            if ($grnLine) {
                Database::execute('UPDATE goods_receipt_lines SET qty_returned = qty_returned + ? WHERE id = ?', [$l['qty'], (int)$l['grn_line_id']]);
                if ($isReplacement && $grnLine['po_line_id'] !== null) {
                    $poLine = Database::fetch('SELECT id, po_id FROM purchase_order_lines WHERE id = ? FOR UPDATE', [(int)$grnLine['po_line_id']]);
                    if ($poLine) {
                        if (in_array($bucket, ['accepted', 'preparation'], true)) {
                            Database::execute('UPDATE purchase_order_lines SET received_qty = GREATEST(received_qty - ?, 0) WHERE id = ?', [(float)$l['qty'], (int)$poLine['id']]);
                        }
                        $poIds[] = (int)$poLine['po_id'];
                    }
                }
            }
            $dnLines[] = $l;
        }
        // GA2-13: only mark the GRN as 'returned' once every accepted quantity across its lines has been returned.
        if ($row['grn_id'] !== null) {
            $hasUnreturnedAccepted = (bool)Database::value(
                "SELECT 1 FROM goods_receipt_lines gl
                  WHERE gl.grn_id = ?
                    AND (gl.qty_accepted - COALESCE((SELECT SUM(sr.qty) FROM supplier_returns sr WHERE sr.grn_line_id = gl.id AND sr.from_bucket IN ('accepted','preparation')), 0)) > 0.0004
                  LIMIT 1",
                [(int)$row['grn_id']]
            );
            $hasAnyAccepted = (bool)Database::value('SELECT 1 FROM goods_receipt_lines WHERE grn_id = ? AND qty_accepted > 0.0004 LIMIT 1', [(int)$row['grn_id']]);
            if ($hasAnyAccepted && !$hasUnreturnedAccepted) {
                Database::execute("UPDATE goods_receipts SET status = 'returned' WHERE id = ? AND status = 'accepted'", [(int)$row['grn_id']]);
            }
        }
        if ($isReplacement) {
            foreach (array_values(array_unique($poIds)) as $poId) {
                Database::execute("UPDATE purchase_orders SET status = 'part_received', version = version + 1 WHERE id = ? AND status IN ('received', 'closed')", [$poId]);
            }
            Database::execute("UPDATE purchase_returns SET status = 'awaiting_replacement', dispatched_at = NOW(), dispatched_by = ?, version = version + 1 WHERE id = ?", [$uid, $id]);
            Audit::log($request, 'purchase_return_dispatched', 'purchase_returns', $id, ['status' => 'draft'], ['status' => 'awaiting_replacement', 'settlement' => 'replacement', 'lines' => count($lines)]);
            return (string)$row['return_no'];
        }
        $dnId = DebitNoteController::createForReturn($request, $row, $dnLines);
        $dnNo = $dnId ? (string)Database::value('SELECT dn_no FROM debit_notes WHERE id = ?', [$dnId]) : null;
        Database::execute('UPDATE supplier_returns SET debit_note_ref = COALESCE(debit_note_ref, ?) WHERE purchase_return_id = ?', [$dnNo, $id]);
        Database::execute("UPDATE purchase_returns SET status = ?, debit_note_id = ?, dispatched_at = NOW(), dispatched_by = ?, version = version + 1 WHERE id = ?", [$dnId ? 'dispatched' : 'credited', $dnId ?: null, $uid, $id]);
        Audit::log($request, 'purchase_return_dispatched', 'purchase_returns', $id, ['status' => 'draft'], ['status' => 'dispatched', 'debit_note' => $dnNo, 'lines' => count($lines)]);
        return (string)$row['return_no'];
    }

    public static function load(int $id): array
    {
        $r = Database::fetch(
            'SELECT pr.*, s.name AS supplier_name, s.code AS supplier_code, s.gstin AS supplier_gstin, s.address AS supplier_address, s.city AS supplier_city, s.pin AS supplier_pin,
                    s.mobile AS supplier_mobile, s.state_code AS supplier_state_code, l.name AS location_name, l.address AS location_address, g.grn_no, g.supplier_bill_no,
                    u.name AS created_by_name, du.name AS dispatched_by_name
               FROM purchase_returns pr JOIN parties s ON s.id = pr.supplier_id JOIN locations l ON l.id = pr.location_id LEFT JOIN goods_receipts g ON g.id = pr.grn_id
               LEFT JOIN users u ON u.user_id = pr.created_by LEFT JOIN users du ON du.user_id = pr.dispatched_by WHERE pr.id = ?', [$id]
        );
        if (!$r) throw AppException::notFound('Purchase return');
        $r = Cast::row($r, [], [], ['supplier_id', 'grn_id', 'location_id', 'debit_note_id', 'version']);
        $lines = Database::fetchAll(
            'SELECT x.*, ' . Stock::LABEL_SQL . ' AS label, v.variant_sku, i.uom, i.hsn_code FROM purchase_return_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.return_id = ? ORDER BY x.id', [$id]
        );
        $taxable = 0.0; $tax = 0.0;
        foreach ($lines as &$l) {
            $l['piece_codes'] = !empty($l['piece_codes']) ? (json_decode((string)$l['piece_codes'], true) ?: []) : [];
            $l['taxable'] = round((float)$l['qty'] * (float)$l['rate'], 2);
            $l['tax_amount'] = round($l['taxable'] * (float)$l['tax_rate'] / 100, 2);
            $l['total'] = round($l['taxable'] + $l['tax_amount'], 2);
            $out = max(0.0, round((float)$l['qty'] - (float)($l['replaced_qty'] ?? 0), 3));
            $l['outstanding'] = $out;
            $l['outstanding_qty'] = $out;
            $taxable += $l['taxable'];
            $tax += $l['tax_amount'];
        }
        unset($l);
        $r['lines'] = Cast::rows($lines, ['qty', 'replaced_qty', 'outstanding', 'outstanding_qty', 'rate', 'tax_rate', 'taxable', 'tax_amount', 'total'], [], ['variant_id', 'grn_line_id']);
        $r['taxable'] = round($taxable, 2);
        $r['tax_amount'] = round($tax, 2);
        $r['total'] = round($taxable + $tax, 2);
        $r['place_of_supply'] = Gst::placeOfSupply($r['supplier_state_code'], $r['supplier_gstin']);
        $r['gst'] = Gst::split($r['tax_amount'], $r['place_of_supply']);
        $r['place_of_supply_label'] = Gst::stateLabel($r['place_of_supply']);
        $r['debit_note'] = $r['debit_note_id'] ? Cast::row(Database::fetch('SELECT id, dn_no, dn_date, total, adjusted, status FROM debit_notes WHERE id = ?', [$r['debit_note_id']]), ['total', 'adjusted'], [], ['id']) : null;
        $r['replacement_grns'] = Cast::rows(Database::fetchAll(
            "SELECT g.id, g.grn_no, g.receipt_date, g.status, l.name AS location_name,
                    COALESCE(SUM(CASE WHEN prl.return_id = ? THEN gl.replaces_qty ELSE 0 END), 0) AS replaced_qty
               FROM goods_receipts g
               JOIN locations l ON l.id = g.location_id
               LEFT JOIN goods_receipt_lines gl ON gl.grn_id = g.id
               LEFT JOIN purchase_return_lines prl ON prl.id = gl.replaces_return_line_id
              WHERE g.status <> 'cancelled'
                AND (g.replaces_return_id = ? OR prl.return_id = ?)
              GROUP BY g.id, g.grn_no, g.receipt_date, g.status, l.name
              ORDER BY g.receipt_date DESC, g.id DESC",
            [$id, $id, $id]
        ), ['replaced_qty'], [], ['id']);
        $r['money_summary'] = null;
        if ($r['debit_note']) {
            $dnId = (int)$r['debit_note']['id'];
            $refunded = round((float)Database::value("SELECT COALESCE(SUM(amount),0) FROM debit_note_refunds WHERE debit_note_id = ? AND status = 'active'", [$dnId]), 2);
            $adjusted = round((float)Database::value("SELECT COALESCE(SUM(amount),0) FROM doc_settlements WHERE source_type = 'debit_note' AND source_id = ? AND status = 'active'", [$dnId]), 2);
            $dnTotal = (float)$r['debit_note']['total'];
            $r['money_summary'] = [
                'total' => $dnTotal,
                'refunded' => $refunded,
                'adjusted' => $adjusted,
                'pending' => max(0.0, round($dnTotal - $refunded - $adjusted, 2)),
            ];
        }
        $r['warnings'] = [];
        if ($r['total'] > Gst::EWAY_BILL_THRESHOLD && !$r['ewb_no'] && $r['status'] !== 'cancelled') {
            $r['warnings'][] = 'The value is above ₹' . number_format(Gst::EWAY_BILL_THRESHOLD) . ', so an e-way bill is needed to send the goods. Add its number when you have it.';
        }
        return $r;
    }

    /** @return array{head: array, lines: array, dispatch: bool} */
    private function read(Request $request): array
    {
        $in = new Input($request->body());
        $grnId = $in->int('grn_id', false, 1);
        $supplier = $in->int('supplier_id', false, 1);
        $loc = $in->int('location_id', false, 1);
        $head = [
            'return_date' => $in->date('return_date', false, 'Return date') ?? date('Y-m-d'),
            'reason'      => $in->enum('reason', array_keys(self::REASONS), false, 'defect'),
            'settlement'  => $in->enum('settlement', ['credit', 'replacement'], false, 'credit', 'Settlement'),
            'transporter' => $in->str('transporter', false, 120),
            'lr_no'       => $in->str('lr_no', false, 40, 'LR number'),
            'vehicle_no'  => ($v = $in->str('vehicle_no', false, 20, 'Vehicle number')) ? strtoupper($v) : null,
            'ewb_no'      => $in->str('ewb_no', false, 20, 'E-way bill number'),
            'notes'       => $in->str('notes', false, 2000),
        ];
        $dispatch = $in->bool('dispatch');
        if ($head['ewb_no'] !== null && !preg_match('/^\d{12}$/', $head['ewb_no'])) $in->fail('ewb_no', 'An e-way bill number has 12 digits');
        $lines = [];
        foreach ($in->rows('lines', true, 200, 'item') as $i => $raw) {
            $li = new Input($raw);
            $lines[] = [
                'grn_line_id' => $li->int('grn_line_id', false, 1), 'variant_id' => $li->int('variant_id', false, 1), 'lot_no' => (string)($li->str('lot_no', false, 40) ?? ''),
                'qty' => $li->qty('qty', true, false, 'Return qty'), 'from_bucket' => $li->enum('from_bucket', ['rejected', 'accepted', 'preparation'], false, 'rejected'),
                'rate' => $li->money('rate', false, true), 'tax_rate' => $li->num('tax_rate', false, 0, 28),
                'piece_codes' => PieceBarcodes::parseCodes($li->raw('piece_codes') ?? $li->raw('piece_code')),
            ];
            if ($grnId !== null && $lines[count($lines) - 1]['grn_line_id'] === null) $li->fail('grn_line_id', 'Choose the goods receipt line');
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        if ($head['settlement'] === 'replacement' && $grnId === null) {
            throw AppException::validation(['settlement' => 'A replacement return must be linked to a goods receipt']);
        }
        if ($grnId !== null) {
            $g = Database::fetch('SELECT supplier_id, location_id, po_id FROM goods_receipts WHERE id = ?', [$grnId]);
            if (!$g) throw AppException::validation(['grn_id' => 'Goods receipt not found']);
            if ($head['settlement'] === 'replacement' && empty($g['po_id'])) {
                throw AppException::validation(['settlement' => 'A replacement return requires a goods receipt linked to a purchase order']);
            }
            $supplier = (int)$g['supplier_id'];
            $loc = (int)$g['location_id'];
        } else {
            if ($supplier === null) throw AppException::validation(['supplier_id' => 'Choose the supplier']);
            if ($loc === null) throw AppException::validation(['location_id' => 'Choose where the goods are sent from']);
            Stock::location($loc);
        }
        $p = Database::fetch('SELECT is_supplier, is_job_worker FROM parties WHERE id = ?', [$supplier]);
        if (!$p || (!(int)$p['is_supplier'] && !(int)$p['is_job_worker'])) throw AppException::validation(['supplier_id' => 'Choose a supplier']);
        return ['head' => $head + ['supplier_id' => $supplier, 'grn_id' => $grnId, 'location_id' => $loc], 'lines' => $lines, 'dispatch' => $dispatch];
    }

    private function lock(Request $request, int $id): array
    {
        $row = Database::fetch('SELECT * FROM purchase_returns WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Purchase return');
        Scope::assert($request, (int)$row['location_id']);
        return $row;
    }
}
