<?php
declare(strict_types=1);

/**
 * PU-b Purchase requisitions — a shop, the warehouse or a unit asks for items with a need-by date.
 *
 *   draft → pending_approval → approved → part_converted → converted        (rejected: edit and ask again)
 *                                       ↘ closed (the rest short-closed)   cancelled (nothing ordered yet)
 *
 * Someone other than the asker approves (Approvals kind `requisition`); the owner may approve their own. An approved requisition becomes
 * PO(s) — one call per vendor, with the rates pre-filled from the vendor's last or quoted rate — or an RFQ,
 * or part of it is met by a stock transfer from another location. Each line tracks asked, ordered, closed and
 * covered quantities; what is left is "pending".
 *
 * Material Planning (Manufacturing) raises requisitions through POST /requisitions with `submit: true`.
 */
class RequisitionController
{
    private const SORT = ['req_no' => 'r.req_no', 'date' => 'r.created_at', 'needed' => '(r.needed_by IS NULL) ASC, r.needed_by', 'location' => 'l.name', 'status' => 'r.status'];
    private const TABS = [
        'approval' => ['pending_approval'],
        'approved' => ['approved', 'part_converted'],
        'ordered'  => ['converted'],
        'draft'    => ['draft', 'rejected'],
        'closed'   => ['closed', 'cancelled'],
    ];
    private const TRANSFER_COVERAGE = "
        CASE
          WHEN t.status = 'cancelled' THEN 0
          WHEN t.status = 'received' THEN stl.received_qty
          WHEN t.status IN ('dispatched', 'part_received') THEN
            GREATEST(stl.received_qty, stl.dispatched_qty - stl.damaged_qty - stl.lost_qty - stl.returned_qty)
          ELSE stl.requested_qty
        END + COALESCE((SELECT SUM(d.qty) FROM transfer_damage_dispositions d
                         WHERE d.transfer_line_id = stl.id AND d.action = 'restock' AND d.status = 'posted'), 0)";

    // GET /requisitions?status=approval|approved|ordered|draft|closed&location_id=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $tab = (string)$request->query('status', '');
        if (isset(self::TABS[$tab])) {
            $where .= ' AND r.status IN (' . Database::placeholders(self::TABS[$tab]) . ')';
            array_push($params, ...self::TABS[$tab]);
        } elseif (in_array($tab, ['closed', 'cancelled'], true)) {
            $where .= ' AND r.status = ?';
            $params[] = $tab;
        }
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND r.location_id = ?'; $params[] = $loc; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (r.req_no LIKE ? OR l.name LIKE ? OR EXISTS (SELECT 1 FROM purchase_requisition_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.requisition_id = r.id AND (i.name LIKE ? OR v.variant_sku LIKE ?)))';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $where .= Scope::sql($request->user, 'r.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "r.id, r.req_no, r.location_id, r.needed_by, r.priority, r.status, r.approval_id, r.source, r.created_at, l.name AS location_name, u.name AS requested_by_name,
             (SELECT COUNT(*) FROM purchase_requisition_lines x WHERE x.requisition_id = r.id) AS line_count,
             (SELECT GROUP_CONCAT(DISTINCT i.uom) FROM purchase_requisition_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.requisition_id = r.id) AS uoms,
             (SELECT COALESCE(SUM(x.qty),0) FROM purchase_requisition_lines x WHERE x.requisition_id = r.id) AS asked_qty,
             (SELECT COALESCE(SUM(x.ordered_qty),0) FROM purchase_requisition_lines x WHERE x.requisition_id = r.id) AS ordered_qty,
             (SELECT COALESCE(SUM(GREATEST(x.qty - x.ordered_qty - x.closed_qty - x.covered_qty, 0)),0) FROM purchase_requisition_lines x WHERE x.requisition_id = r.id) AS pending_qty,
             (r.needed_by IS NOT NULL AND r.needed_by < CURDATE() AND r.status IN ('pending_approval','approved','part_converted')) AS overdue",
            'FROM purchase_requisitions r JOIN locations l ON l.id = r.location_id LEFT JOIN users u ON u.user_id = r.created_by' . $where,
            $params, self::SORT, 'date', 'desc');
        $scopeParams = [];
        $scope = Scope::sql($request->user, 'location_id', $scopeParams);
        $c = Cast::counts('SELECT status AS k, COUNT(*) AS c FROM purchase_requisitions WHERE 1 = 1' . $scope . ' GROUP BY status', $scopeParams);
        Response::paginated(Cast::rows($rows, ['asked_qty', 'ordered_qty', 'pending_qty'], ['overdue'], ['line_count', 'location_id', 'approval_id']), $pg, 200, ['summary' => ['counts' => [
            'all' => array_sum($c), 'approval' => $c['pending_approval'] ?? 0, 'approved' => ($c['approved'] ?? 0) + ($c['part_converted'] ?? 0),
            'ordered' => $c['converted'] ?? 0, 'draft' => ($c['draft'] ?? 0) + ($c['rejected'] ?? 0),
            'closed' => ($c['closed'] ?? 0) + ($c['cancelled'] ?? 0),
        ]]]);
    }

    // GET /requisitions/stock-context?location_id=&variant_ids=1,2,3 — free stock at the requesting location (GA2-09).
    public function stockContext(Request $request): void
    {
        $loc = (int)$request->query('location_id', 0);
        if (!$loc) throw AppException::validation(['location_id' => 'Choose a location']);
        Scope::assert($request, $loc, 'this location');
        Stock::location($loc);
        $ids = array_values(array_unique(array_filter(array_map('intval', explode(',', (string)$request->query('variant_ids', ''))))));
        $stock = [];
        if ($ids) {
            $ids = array_slice($ids, 0, 200);
            foreach (Database::fetchAll(
                'SELECT variant_id, COALESCE(SUM(on_hand), 0) AS on_hand, COALESCE(SUM(reserved), 0) AS reserved,
                        COALESCE(SUM(GREATEST(on_hand - reserved, 0)), 0) AS available
                   FROM stock_balances
                  WHERE location_id = ? AND variant_id IN (' . Database::placeholders($ids) . ')
                  GROUP BY variant_id',
                array_merge([$loc], $ids)
            ) as $r) {
                $stock[(string)(int)$r['variant_id']] = [
                    'on_hand' => round((float)$r['on_hand'], 3),
                    'reserved' => round((float)$r['reserved'], 3),
                    'available' => round((float)$r['available'], 3),
                ];
            }
        }
        Response::success(['location_id' => $loc, 'stock' => $stock]);
    }

    // GET /requisitions/{id}/lines/{lineId}/transfers — eligible non-cancelled transfers into this location with coverable qty (GA2-09).
    public function eligibleTransfers(Request $request): void
    {
        $id = (int)$request->param('id');
        $lineId = (int)$request->param('lineId');
        $req = Database::fetch('SELECT id, location_id FROM purchase_requisitions WHERE id = ?', [$id]);
        if (!$req) throw AppException::notFound('Requisition');
        Scope::assert($request, (int)$req['location_id'], 'this requisition\'s location');
        $rl = Database::fetch('SELECT id, variant_id FROM purchase_requisition_lines WHERE id = ? AND requisition_id = ?', [$lineId, $id]);
        if (!$rl) throw AppException::notFound('Requisition line');
        $rows = Database::fetchAll(
            "SELECT t.id, t.transfer_no, t.status, t.created_at, fl.name AS from_location_name,
                    SUM(" . self::TRANSFER_COVERAGE . ") AS transfer_qty,
                    COALESCE((SELECT SUM(rtl.qty) FROM requisition_transfer_links rtl
                               JOIN purchase_requisition_lines x ON x.id = rtl.requisition_line_id
                               JOIN purchase_requisitions r ON r.id = x.requisition_id
                              WHERE rtl.transfer_id = t.id AND rtl.variant_id = ? AND r.location_id = t.to_location_id AND r.status <> 'cancelled'), 0) AS linked_qty
               FROM stock_transfers t
               JOIN stock_transfer_lines stl ON stl.transfer_id = t.id AND stl.variant_id = ?
               JOIN locations fl ON fl.id = t.from_location_id
              WHERE t.to_location_id = ? AND t.status <> 'cancelled'
              GROUP BY t.id, t.transfer_no, t.status, t.created_at, fl.name
              ORDER BY t.id DESC LIMIT 100",
            [(int)$rl['variant_id'], (int)$rl['variant_id'], (int)$req['location_id']]
        );
        $out = [];
        foreach ($rows as $r) {
            $tQty = round((float)$r['transfer_qty'], 3);
            $lQty = round((float)$r['linked_qty'], 3);
            $avail = round(max(0.0, $tQty - $lQty), 3);
            if ($avail <= 0.0004) continue;
            $out[] = [
                'id' => (int)$r['id'],
                'transfer_no' => $r['transfer_no'],
                'status' => $r['status'],
                'from_location_name' => $r['from_location_name'],
                'transfer_qty' => $tQty,
                'linked_qty' => $lQty,
                'available_qty' => $avail,
                'created_at' => $r['created_at'],
            ];
        }
        Response::success($out);
    }

    // GET /requisitions/{id}
    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        $req = Database::fetch('SELECT location_id FROM purchase_requisitions WHERE id = ?', [$id]);
        if (!$req) throw AppException::notFound('Requisition');
        Scope::assert($request, (int)$req['location_id'], 'this requisition\'s location');
        $detail = Database::transaction(function () use ($id) {
            self::reconcileTransferLinksForReq($id);
            return self::load($id);
        });
        Response::success($detail);
    }

    /**
     * POST /requisitions  { location_id, needed_by?, priority?, notes?, lines: [{ variant_id, qty, notes? }], submit?: bool, source? }
     * → 201 { …requisition, id, req_no, status }.  (Material Planning relies on this shape.)
     */
    public function store(Request $request): void
    {
        $d = $this->read($request);
        Scope::assert($request, $d['head']['location_id'], 'this location');
        Idempotency::run($request, 'requisitions.create', function () use ($request, $d) {
            $head = $d['head'] + ['req_no' => Sequence::next('requisition'), 'status' => 'draft', 'created_by' => (int)$request->user['user_id']];
            $id = Database::insert('purchase_requisitions', $head);
            foreach ($d['lines'] as $l) Database::insert('purchase_requisition_lines', ['requisition_id' => $id] + $l);
            Audit::log($request, 'requisition_created', 'purchase_requisitions', $id, null, ['req_no' => $head['req_no'], 'lines' => count($d['lines'])]);
            if ($d['submit']) self::submitLocked($request, Database::fetch('SELECT * FROM purchase_requisitions WHERE id = ? FOR UPDATE', [$id]));
            return [self::load($id), 'Requisition ' . $head['req_no'] . ($d['submit'] ? ' sent for approval' : ' saved as draft'), 201];
        });
    }

    // PUT /requisitions/{id} — a draft (or a rejected one, to ask again).
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->read($request);
        $loaded = EditVersion::from($request->body());
        $r = Database::transaction(function () use ($request, $id, $d, $loaded) {
            $row = $this->lock($request, $id);
            if ($loaded !== null && (int)$row['version'] !== $loaded) throw EditVersion::conflict('Requisition ' . $row['req_no']);
            $this->assertMine($request, $row);
            if (!in_array($row['status'], ['draft', 'rejected'], true)) throw AppException::invalidState('Only a draft or rejected requisition can be edited (this one is ' . str_replace('_', ' ', $row['status']) . ').');
            Scope::assert($request, $d['head']['location_id'], 'this location');
            unset($d['head']['source']);
            if (!$d['has_plan_id']) {
                unset($d['head']['plan_id']);
            }
            Database::update('purchase_requisitions', $d['head'] + ['reject_note' => null, 'status' => 'draft', 'version' => (int)$row['version'] + 1], ['id' => $id]);
            Database::execute('DELETE FROM purchase_requisition_lines WHERE requisition_id = ?', [$id]);
            foreach ($d['lines'] as $l) Database::insert('purchase_requisition_lines', ['requisition_id' => $id] + $l);
            Audit::log($request, 'requisition_updated', 'purchase_requisitions', $id, null, ['lines' => count($d['lines'])]);
            if ($d['submit']) self::submitLocked($request, Database::fetch('SELECT * FROM purchase_requisitions WHERE id = ? FOR UPDATE', [$id]));
            return self::load($id);
        });
        Response::success($r, $d['submit'] ? 'Requisition sent for approval' : 'Requisition saved');
    }

    // POST /requisitions/{id}/submit — asks for approval (someone else decides it in Approvals).
    public function submit(Request $request): void
    {
        $id = (int)$request->param('id');
        $r = Database::transaction(function () use ($request, $id) {
            $row = $this->lock($request, $id);
            $this->assertMine($request, $row);
            self::submitLocked($request, $row);
            return self::load($id);
        });
        Response::success($r, 'Requisition sent for approval');
    }

    // POST /requisitions/{id}/cancel { reason } — before anything is ordered, closed or covered.
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $reason = $this->reason($request);
        $r = Database::transaction(function () use ($request, $id, $reason) {
            $row = $this->lock($request, $id);
            $this->assertMine($request, $row);
            if (!in_array($row['status'], ['draft', 'rejected', 'pending_approval', 'approved'], true)) {
                throw AppException::invalidState($row['status'] === 'cancelled' ? 'This requisition is already cancelled.' : 'Part of this requisition is already ordered or closed. Use Close to drop the rest.');
            }
            if (Database::value('SELECT 1 FROM purchase_requisition_lines WHERE requisition_id = ? AND (ordered_qty > 0 OR closed_qty > 0 OR covered_qty > 0) LIMIT 1', [$id])) {
                throw AppException::invalidState('Part of this requisition is already ordered or covered. Use Close to drop the rest.');
            }
            Database::execute("UPDATE purchase_requisitions SET status = 'cancelled', close_reason = ?, version = version + 1 WHERE id = ?", [$reason, $id]);
            if ($row['approval_id']) Database::execute("UPDATE approval_requests SET status = 'cancelled', decision_note = ? WHERE id = ? AND status = 'pending_approval'", ['Requisition cancelled', (int)$row['approval_id']]);
            Audit::log($request, 'requisition_cancelled', 'purchase_requisitions', $id, ['status' => $row['status']], ['reason' => $reason]);
            return self::load($id);
        });
        Response::success($r, 'Requisition cancelled');
    }

    // POST /requisitions/{id}/close { reason } — short-close what is still pending.
    public function close(Request $request): void
    {
        $id = (int)$request->param('id');
        $reason = $this->reason($request);
        $r = Database::transaction(function () use ($request, $id, $reason) {
            $row = $this->lock($request, $id);
            if (!in_array($row['status'], ['approved', 'part_converted'], true)) throw AppException::invalidState('Only an approved requisition with something still pending can be closed.');
            Database::execute('UPDATE purchase_requisition_lines SET closed_qty = closed_qty + GREATEST(qty - ordered_qty - closed_qty - covered_qty, 0) WHERE requisition_id = ?', [$id]);
            Database::execute("UPDATE purchase_requisitions SET status = 'closed', close_reason = ?, version = version + 1 WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'requisition_closed', 'purchase_requisitions', $id, ['status' => $row['status']], ['reason' => $reason]);
            return self::load($id);
        });
        Response::success($r, 'Requisition closed');
    }

    /**
     * POST /requisitions/{id}/to-po  (Idempotency-Key required)
     * { supplier_id, lines: [{ line_id, qty, rate?, discount_pct?, tax_rate? }], location_id?, expected_date?, payment_terms?, notes? }
     * A draft PO from this vendor for the chosen lines (one call per vendor). Rates come from the vendor's
     * best valid quote or last PO when not typed. The requisition lines' ordered quantity follows the PO.
     */
    public function toPo(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $supplier = $in->int('supplier_id', true, 1, PHP_INT_MAX, 'Supplier');
        $locOverride = $in->int('location_id', false, 1);
        $eta = $in->date('expected_date', false, 'Expected arrival');
        $terms = $in->str('payment_terms', false, 120);
        $notes = $in->str('notes', false, 2000);
        $picked = [];
        foreach ($in->rows('lines', true, 200, 'line') as $i => $raw) {
            $li = new Input($raw);
            $packs = $li->has('packs') && $li->raw('packs') !== null && $li->raw('packs') !== '';
            $picked[] = [
                'line_id' => $li->int('line_id', true, 1),
                'packs' => $packs ? $li->num('packs', true, 0.001, 9999999, 'Packs') : null,
                'pack_qty' => $li->num('pack_qty', false, 0.001, 100000, 'Units per pack'),
                'pack_name' => $li->str('pack_name', false, 30, 'Pack'),
                'qty' => $packs ? $li->qty('qty', false, false, 'Qty') : $li->qty('qty', true, false, 'Qty'),
                'rate' => $li->money('rate', false, true), 'discount_pct' => $li->num('discount_pct', false, 0, 100), 'tax_rate' => $li->num('tax_rate', false, 0, 28),
            ];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        Idempotency::run($request, 'requisitions.to_po', function () use ($request, $id, $supplier, $locOverride, $eta, $terms, $notes, $picked) {
            $row = self::lockAndReconcile($id, $request);
            if (!in_array($row['status'], ['approved', 'part_converted'], true)) throw AppException::invalidState('Only an approved requisition can become a PO (this one is ' . str_replace('_', ' ', $row['status']) . ').');
            $loc = $locOverride ?? (int)$row['location_id'];
            PurchaseController::assertDeliveryLocation($loc);
            Scope::assert($request, $loc, 'the delivery location');
            $lines = [];
            $seen = [];
            foreach ($picked as $i => $p) {
                $rl = Database::fetch('SELECT * FROM purchase_requisition_lines WHERE id = ? AND requisition_id = ? FOR UPDATE', [$p['line_id'], $id]);
                if (!$rl) throw AppException::validation(["lines.$i.line_id" => 'A line does not belong to this requisition']);
                if (isset($seen[$p['line_id']])) throw AppException::validation(["lines.$i.line_id" => 'The same line is listed twice']);
                $seen[$p['line_id']] = true;
                $v = Stock::variant((int)$rl['variant_id']);
                $lineData = ['variant_id' => (int)$rl['variant_id'], 'qty' => $p['qty'], 'packs' => $p['packs'], 'pack_qty' => $p['pack_qty'], 'pack_name' => $p['pack_name']];
                $lineData = PurchaseController::applyPacks([$lineData], $supplier)[0];
                $qty = (float)$lineData['qty'];
                $pending = self::pending($rl);
                if ($qty > $pending + 0.0005) throw AppException::validation(["lines.$i.qty" => sprintf('%s: only %s %s is still pending on this requisition.', $v['label'], Stock::fmt(max(0.0, $pending)), $v['uom'])]);
                $info = PurchaseRates::forVariant($supplier, (int)$rl['variant_id']);
                $item = Database::fetch('SELECT i.base_rate, i.tax_rate FROM items i JOIN item_variants x ON x.item_id = i.id WHERE x.id = ?', [(int)$rl['variant_id']]);
                $rate = $p['rate'] ?? $info['suggested']['rate'] ?? ($item['base_rate'] !== null ? (float)$item['base_rate'] : null);
                if ($rate === null) throw AppException::validation(["lines.$i.rate" => $v['label'] . ': enter a rate, there is no earlier price for this supplier.']);
                $poLine = [
                    'variant_id' => (int)$rl['variant_id'], 'qty' => $qty, 'rate' => (float)$rate,
                    'discount_pct' => $p['discount_pct'] ?? ($p['rate'] === null ? (float)$info['suggested']['discount_pct'] : 0.0),
                    'tax_rate' => $p['tax_rate'] ?? ($info['suggested']['tax_rate'] ?? ($item['tax_rate'] !== null ? (float)$item['tax_rate'] : 0.0)),
                    'requisition_line_id' => (int)$rl['id'],
                ];
                if ($rl['plan_fabric_id'] !== null) {
                    $poLine['plan_fabric_id'] = (int)$rl['plan_fabric_id'];
                } elseif ($row['plan_id'] !== null) {
                    $poLine['plan_id'] = (int)$row['plan_id'];
                }
                if (isset($lineData['packs'])) {
                    $poLine['packs'] = $lineData['packs'];
                    $poLine['pack_qty'] = $lineData['pack_qty'];
                    $poLine['pack_name'] = $lineData['pack_name'];
                }
                $lines[] = $poLine;
            }
            $poId = PurchaseController::createDraft($request, [
                'supplier_id' => $supplier, 'location_id' => $loc, 'expected_date' => $eta, 'payment_terms' => $terms,
                'notes' => trim(($notes ? $notes . "\n" : '') . 'From requisition ' . $row['req_no']),
            ], $lines);
            self::resync(array_column($lines, 'requisition_line_id'));
            Audit::log($request, 'requisition_to_po', 'purchase_requisitions', $id, null, ['po_id' => $poId, 'supplier_id' => $supplier]);
            return [['po' => PurchaseController::loadPo($poId), 'requisition' => self::load($id)], 'Draft PO created from ' . $row['req_no'], 201];
        }, true);
    }

    /**
     * POST /requisitions/{id}/lines/{lineId}/covered  { transfer_id? | transfer_no?, qty }
     * The line (or part of it) is met by a stock transfer into this location instead of a purchase (GA2-09).
     */
    public function covered(Request $request): void
    {
        $id = (int)$request->param('id');
        $lineId = (int)$request->param('lineId');
        $in = new Input($request->body());
        $transferId = $in->int('transfer_id', false, 1);
        $no = $in->str('transfer_no', false, 30, 'Transfer number');
        $qty = $in->qty('qty', true, false, 'Qty');
        $in->done();
        if ($transferId === null && $no === null) {
            throw AppException::validation(['transfer_no' => 'Choose a stock transfer']);
        }
        $r = Database::transaction(function () use ($request, $id, $lineId, $transferId, $no, $qty) {
            $row = self::lockAndReconcile($id, $request);
            if (!in_array($row['status'], ['approved', 'part_converted'], true)) throw AppException::invalidState('Only an approved requisition can be covered by a transfer.');
            $rl = Database::fetch('SELECT * FROM purchase_requisition_lines WHERE id = ? AND requisition_id = ? FOR UPDATE', [$lineId, $id]);
            if (!$rl) throw AppException::notFound('Requisition line');
            $v = Stock::variant((int)$rl['variant_id']);
            Stock::assertWholeUnits($v, $qty);
            if ($transferId !== null) {
                $t = Database::fetch('SELECT id, transfer_no, to_location_id, status FROM stock_transfers WHERE id = ? FOR UPDATE', [$transferId]);
            } else {
                $t = Database::fetch('SELECT id, transfer_no, to_location_id, status FROM stock_transfers WHERE transfer_no = ? FOR UPDATE', [strtoupper((string)$no)])
                    ?: Database::fetch('SELECT id, transfer_no, to_location_id, status FROM stock_transfers WHERE transfer_no = ? FOR UPDATE', [$no]);
            }
            if (!$t) throw AppException::validation(['transfer_no' => "No stock transfer numbered {$no}. Check the number on the Transfers screen."]);
            if ($t['status'] === 'cancelled') throw AppException::validation(['transfer_no' => "Transfer {$t['transfer_no']} was cancelled."]);
            if ((int)$t['to_location_id'] !== (int)$row['location_id']) throw AppException::validation(['transfer_no' => "Transfer {$t['transfer_no']} is not going to " . Stock::location((int)$row['location_id'])['name'] . '.']);
            $transferQty = self::effectiveTransferQty((int)$t['id'], (int)$rl['variant_id']);
            if ($transferQty <= 0.0004) {
                throw AppException::validation(['transfer_no' => 'Transfer ' . $t['transfer_no'] . ' does not carry available quantity of ' . $v['label'] . '.']);
            }
            $alreadyLinked = self::linkedTransferQty((int)$t['id'], (int)$rl['variant_id'], (int)$t['to_location_id']);
            $transferAvail = round(max(0.0, $transferQty - $alreadyLinked), 3);
            if ($qty > $transferAvail + 0.0005) {
                throw AppException::validation(['qty' => sprintf('Only %s %s on transfer %s is available to cover requisitions.', Stock::fmt($transferAvail), $v['uom'], $t['transfer_no'])]);
            }
            $pending = self::pending($rl);
            if ($qty > $pending + 0.0005) throw AppException::validation(['qty' => sprintf('Only %s is still pending on this line.', Stock::fmt(max(0.0, $pending)))]);
            Database::insert('requisition_transfer_links', [
                'requisition_line_id' => $lineId,
                'transfer_id' => (int)$t['id'],
                'variant_id' => (int)$rl['variant_id'],
                'qty' => $qty,
                'created_by' => (int)$request->user['user_id'],
            ]);
            self::resync([$lineId]);
            Audit::log($request, 'requisition_covered', 'purchase_requisitions', $id, null, ['line_id' => $lineId, 'transfer_id' => (int)$t['id'], 'transfer_no' => $t['transfer_no'], 'qty' => $qty]);
            return self::load($id);
        });
        Response::success($r, 'Marked as covered by the transfer');
    }

    // ── Approvals handlers ───────────────────────────────────────────────────

    public static function onApproved(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        $r = Database::fetch('SELECT * FROM purchase_requisitions WHERE id = ? FOR UPDATE', [$id]);
        if (!$r || $r['status'] !== 'pending_approval') return;
        Database::execute("UPDATE purchase_requisitions SET status = 'approved', reject_note = NULL, version = version + 1 WHERE id = ?", [$id]);
        Audit::log($request, 'requisition_approved', 'purchase_requisitions', $id, ['status' => 'pending_approval'], ['status' => 'approved']);
    }

    public static function onRejected(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        $r = Database::fetch('SELECT * FROM purchase_requisitions WHERE id = ? FOR UPDATE', [$id]);
        if (!$r || $r['status'] !== 'pending_approval') return;
        $note = (string)(Database::value('SELECT decision_note FROM approval_requests WHERE id = ?', [(int)$row['id']]) ?? '');
        Database::execute("UPDATE purchase_requisitions SET status = 'rejected', reject_note = ?, version = version + 1 WHERE id = ?", [$note !== '' ? $note : 'Not approved', $id]);
        Audit::log($request, 'requisition_rejected', 'purchase_requisitions', $id, ['status' => 'pending_approval'], ['note' => $note]);
    }

    // ── Internals ────────────────────────────────────────────────────────────

    /** Serialize purchases from the same requisition and refresh coverage before checking its balance. */
    public static function lockAndReconcile(int $reqId, ?Request $request = null): array
    {
        $sql = 'SELECT * FROM purchase_requisitions WHERE id = ? FOR UPDATE';
        $row = Database::fetch($sql, [$reqId]);
        if (!$row) throw AppException::notFound('Requisition');
        if ($request) Scope::assert($request, (int)$row['location_id'], 'this requisition\'s location');
        self::resync(Database::fetchColumn(
            'SELECT id FROM purchase_requisition_lines WHERE requisition_id = ? ORDER BY id FOR UPDATE',
            [$reqId]
        ));
        return Database::fetch($sql, [$reqId]);
    }

    /** Ordered quantity follows live PO lines (short-closed POs count only received_qty); linked transfers reconcile against current transfer state. */
    public static function resync(array $lineIds): void
    {
        $lineIds = array_values(array_unique(array_filter(array_map('intval', $lineIds))));
        if (!$lineIds) return;
        $ph = Database::placeholders($lineIds);
        Database::execute(
            "UPDATE purchase_requisition_lines x SET x.ordered_qty = COALESCE((
                SELECT SUM(IF(po.status = 'closed', pl.received_qty, pl.qty))
                  FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id
                 WHERE pl.requisition_line_id = x.id AND po.status <> 'cancelled'
             ), 0) WHERE x.id IN ($ph)",
            $lineIds
        );
        // Reconcile transfer links for any line that has recorded links (GA2-09).
        $linkedLines = Database::fetchColumn(
            "SELECT DISTINCT requisition_line_id FROM requisition_transfer_links WHERE requisition_line_id IN ($ph)",
            $lineIds
        );
        foreach ($linkedLines as $lid) {
            $lid = (int)$lid;
            $links = Database::fetchAll(
                "SELECT rtl.id, rtl.transfer_id, rtl.variant_id, rtl.qty, t.transfer_no, t.to_location_id, t.status
                   FROM requisition_transfer_links rtl JOIN stock_transfers t ON t.id = rtl.transfer_id
                   JOIN purchase_requisition_lines x ON x.id = rtl.requisition_line_id
                   JOIN purchase_requisitions r ON r.id = x.requisition_id AND r.location_id = t.to_location_id
                  WHERE rtl.requisition_line_id = ? AND r.status <> 'cancelled' ORDER BY rtl.id FOR UPDATE",
                [$lid]
            );
            $covered = 0.0;
            $nos = [];
            foreach ($links as $lk) {
                if ($lk['status'] === 'cancelled') continue;
                $eff = self::effectiveTransferQty((int)$lk['transfer_id'], (int)$lk['variant_id']);
                // Each older link draws from the same pool before this one.
                $before = self::linkedTransferQty((int)$lk['transfer_id'], (int)$lk['variant_id'], (int)$lk['to_location_id'], (int)$lk['id']);
                $take = round(min((float)$lk['qty'], max(0.0, $eff - $before)), 3);
                if ($take <= 0.0004) continue;
                $covered = round($covered + $take, 3);
                if (!in_array($lk['transfer_no'], $nos, true)) $nos[] = $lk['transfer_no'];
            }
            Database::execute(
                'UPDATE purchase_requisition_lines SET covered_qty = ?, covered_by_transfer_no = ? WHERE id = ?',
                [$covered, $nos ? implode(', ', $nos) : null, $lid]
            );
        }
        foreach (Database::fetchAll("SELECT DISTINCT requisition_id AS id FROM purchase_requisition_lines WHERE id IN ($ph)", $lineIds) as $r) {
            $id = (int)$r['id'];
            $status = Database::value('SELECT status FROM purchase_requisitions WHERE id = ? FOR UPDATE', [$id]);
            if (!in_array($status, ['approved', 'part_converted', 'converted'], true)) continue;
            $t = Database::fetch('SELECT COUNT(*) AS n, SUM(ordered_qty + closed_qty + covered_qty + 0.0005 >= qty) AS done, SUM(ordered_qty + closed_qty + covered_qty > 0) AS touched FROM purchase_requisition_lines WHERE requisition_id = ? FOR UPDATE', [$id]);
            $new = (int)$t['done'] === (int)$t['n'] ? 'converted' : ((int)$t['touched'] > 0 ? 'part_converted' : 'approved');
            if ($new !== $status) Database::execute('UPDATE purchase_requisitions SET status = ?, version = version + 1 WHERE id = ?', [$new, $id]);
        }
    }

    /** Reconcile any requisition lines linked to transfers for a given requisition (handles cancelled / short-received transfers). */
    public static function reconcileTransferLinksForReq(int $reqId): void
    {
        $lids = Database::fetchColumn(
            'SELECT DISTINCT rtl.requisition_line_id
               FROM requisition_transfer_links rtl
               JOIN purchase_requisition_lines rl ON rl.id = rtl.requisition_line_id
              WHERE rl.requisition_id = ?',
            [$reqId]
        );
        if ($lids) self::resync(array_map('intval', $lids));
    }

    /** Called while saving a transfer so every linked requisition reflects the change at commit. */
    public static function resyncTransfer(int $transferId): void
    {
        self::resync(Database::fetchColumn(
            'SELECT DISTINCT requisition_line_id FROM requisition_transfer_links WHERE transfer_id = ? ORDER BY requisition_line_id FOR UPDATE',
            [$transferId]
        ));
    }

    private static function effectiveTransferQty(int $transferId, int $variantId): float
    {
        return round((float)Database::value(
            'SELECT SUM(' . self::TRANSFER_COVERAGE . ')
               FROM stock_transfer_lines stl JOIN stock_transfers t ON t.id = stl.transfer_id
              WHERE stl.transfer_id = ? AND stl.variant_id = ? FOR UPDATE',
            [$transferId, $variantId]
        ), 3);
    }

    private static function linkedTransferQty(int $transferId, int $variantId, int $locationId, ?int $beforeLink = null): float
    {
        $before = $beforeLink !== null ? ' AND rtl.id < ?' : '';
        $params = [$transferId, $variantId, $locationId];
        if ($beforeLink !== null) $params[] = $beforeLink;
        return (float)Database::value(
            "SELECT SUM(rtl.qty) FROM requisition_transfer_links rtl
               JOIN purchase_requisition_lines x ON x.id = rtl.requisition_line_id
               JOIN purchase_requisitions r ON r.id = x.requisition_id
              WHERE rtl.transfer_id = ? AND rtl.variant_id = ? AND r.location_id = ? AND r.status <> 'cancelled'$before FOR UPDATE",
            $params
        );
    }

    public static function pending(array $line): float
    {
        return round((float)$line['qty'] - (float)$line['ordered_qty'] - (float)$line['closed_qty'] - (float)$line['covered_qty'], 3);
    }

    /** Draft / rejected → pending approval with an estimate of the value at the last rates. */
    private static function submitLocked(Request $request, array $row): void
    {
        if (!in_array($row['status'], ['draft', 'rejected'], true)) throw AppException::invalidState('This requisition is ' . str_replace('_', ' ', $row['status']) . ', so it cannot be sent again.');
        $lines = Database::fetchAll('SELECT variant_id, qty FROM purchase_requisition_lines WHERE requisition_id = ?', [(int)$row['id']]);
        if (!$lines) throw AppException::validation(['lines' => 'Add at least one item before asking for approval']);
        $value = 0.0;
        foreach ($lines as $l) $value += (float)$l['qty'] * self::estimateRate((int)$l['variant_id']);
        $loc = Stock::location((int)$row['location_id'])['name'];
        $aid = Approvals::request($request, 'requisition', 'requisition', (int)$row['id'], round($value, 2),
            "Requisition {$row['req_no']} from $loc: " . count($lines) . ' item' . (count($lines) === 1 ? '' : 's') . ($row['priority'] === 'urgent' ? ' (urgent)' : ''),
            ['req_no' => $row['req_no']], (int)$row['location_id']);
        Database::execute("UPDATE purchase_requisitions SET status = 'pending_approval', approval_id = ?, reject_note = NULL, version = version + 1 WHERE id = ?", [$aid, (int)$row['id']]);
        Audit::log($request, 'requisition_submitted', 'purchase_requisitions', (int)$row['id'], ['status' => $row['status']], ['status' => 'pending_approval', 'value' => round($value, 2)]);
    }

    /** The last placed PO rate (net), else the item's base rate, else 0. */
    private static function estimateRate(int $variantId): float
    {
        $r = Database::fetch(
            "SELECT pl.rate, pl.discount_pct FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id
              WHERE pl.variant_id = ? AND po.status IN ('ordered','part_received','received','closed') ORDER BY po.po_date DESC, po.id DESC LIMIT 1", [$variantId]
        );
        if ($r) return PurchaseRates::net((float)$r['rate'], (float)$r['discount_pct']);
        return (float)(Database::value('SELECT i.base_rate FROM items i JOIN item_variants v ON v.item_id = i.id WHERE v.id = ?', [$variantId]) ?? 0);
    }

    public static function load(int $id): array
    {
        $r = Database::fetch(
            'SELECT r.*, l.name AS location_name, l.type AS location_type, u.name AS requested_by_name, sp.plan_no
               FROM purchase_requisitions r JOIN locations l ON l.id = r.location_id
               LEFT JOIN users u ON u.user_id = r.created_by
               LEFT JOIN school_production_plans sp ON sp.id = r.plan_id
              WHERE r.id = ?', [$id]
        );
        if (!$r) throw AppException::notFound('Requisition');
        $r = Cast::row($r, [], [], ['location_id', 'approval_id', 'version', 'created_by', 'plan_id']);
        $lines = Database::fetchAll(
            'SELECT x.*, ' . Stock::LABEL_SQL . ' AS label, v.variant_sku, i.uom, i.item_type FROM purchase_requisition_lines x
               JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.requisition_id = ? ORDER BY x.id', [$id]
        );
        $elsewhere = [];
        if ($lines) {
            $vids = array_map(fn($l) => (int)$l['variant_id'], $lines);
            $params = array_merge($vids, [(int)$r['location_id']]);
            foreach (Database::fetchAll(
                'SELECT b.variant_id, l.id AS location_id, l.name AS location_name, SUM(b.on_hand - b.reserved) AS available FROM stock_balances b JOIN locations l ON l.id = b.location_id
                  WHERE b.variant_id IN (' . Database::placeholders($vids) . ') AND b.location_id <> ? AND l.tracks_stock = 1 AND l.is_active = 1 AND l.type <> \'unit\'
                  GROUP BY b.variant_id, l.id, l.name HAVING available > 0 ORDER BY available DESC', $params
            ) as $e) $elsewhere[(int)$e['variant_id']][] = ['location_id' => (int)$e['location_id'], 'location_name' => $e['location_name'], 'available' => (float)$e['available']];
        }
        $est = 0.0;
        $linksByLine = [];
        if ($lines) {
            $lids = array_map(fn($l) => (int)$l['id'], $lines);
            foreach (Database::fetchAll(
                'SELECT rtl.id, rtl.requisition_line_id, rtl.transfer_id, rtl.qty, t.transfer_no, t.status
                   FROM requisition_transfer_links rtl JOIN stock_transfers t ON t.id = rtl.transfer_id
                  WHERE rtl.requisition_line_id IN (' . Database::placeholders($lids) . ') ORDER BY rtl.id',
                $lids
            ) as $lk) {
                $linksByLine[(int)$lk['requisition_line_id']][] = [
                    'id' => (int)$lk['id'],
                    'transfer_id' => (int)$lk['transfer_id'],
                    'transfer_no' => $lk['transfer_no'],
                    'status' => $lk['status'],
                    'qty' => round((float)$lk['qty'], 3),
                ];
            }
        }
        foreach ($lines as &$l) {
            $l['pending_qty'] = max(0.0, self::pending($l));
            $l['stock_elsewhere'] = $elsewhere[(int)$l['variant_id']] ?? [];
            $l['transfer_links'] = $linksByLine[(int)$l['id']] ?? [];
            $l['est_rate'] = self::estimateRate((int)$l['variant_id']);
            $est += (float)$l['qty'] * $l['est_rate'];
        }
        unset($l);
        $r['lines'] = Cast::rows($lines, ['qty', 'ordered_qty', 'closed_qty', 'covered_qty', 'pending_qty', 'est_rate'], [], ['variant_id', 'plan_fabric_id']);
        $r['est_value'] = round($est, 2);
        $r['pos'] = Cast::rows(Database::fetchAll(
            'SELECT DISTINCT po.id, po.po_no, po.status, po.total, s.name AS supplier_name FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id JOIN parties s ON s.id = po.supplier_id
              JOIN purchase_requisition_lines x ON x.id = pl.requisition_line_id WHERE x.requisition_id = ? ORDER BY po.po_date DESC, po.id DESC', [$id]
        ), ['total']);
        $r['rfqs'] = Database::fetchAll('SELECT id, rfq_no, status FROM rfqs WHERE requisition_id = ? ORDER BY id DESC', [$id]);
        $r['approval'] = $r['approval_id'] ? Database::fetch(
            'SELECT a.id, a.status, a.decision_note, a.created_at, a.decided_at, d.name AS decided_by_name FROM approval_requests a LEFT JOIN users d ON d.user_id = a.decided_by WHERE a.id = ?', [(int)$r['approval_id']]
        ) : null;
        return $r;
    }

    /** @return array{head: array, lines: array, submit: bool, has_plan_id: bool} */
    private function read(Request $request): array
    {
        $in = new Input($request->body());
        $hasPlanId = $in->has('plan_id');
        $planId = $in->int('plan_id', false, 1, PHP_INT_MAX, 'School job card');
        $head = [
            'location_id' => $in->int('location_id', true, 1, PHP_INT_MAX, 'Location'),
            'needed_by'   => $in->date('needed_by', false, 'Needed by'),
            'priority'    => $in->enum('priority', ['normal', 'urgent'], false, 'normal'),
            'notes'       => $in->str('notes', false, 2000),
            'source'      => $in->str('source', false, 30) ?? 'manual',
            'plan_id'     => $planId,
        ];
        $submit = $in->bool('submit');
        $merged = [];
        foreach ($in->rows('lines', true, 200, 'item') as $i => $raw) {
            $li = new Input($raw);
            $vid = $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
            $qty = $li->qty('qty', true, false, 'Qty');
            $note = $li->str('notes', false, 255);
            $pfId = $li->int('plan_fabric_id', false, 1, PHP_INT_MAX, 'Plan fabric');
            $in->absorb($li, "lines.$i");
            if ($vid === null || $qty === null) continue;
            if (isset($merged[$vid])) {
                if ($merged[$vid]['plan_fabric_id'] !== null && $pfId !== null && $merged[$vid]['plan_fabric_id'] !== $pfId) {
                    $in->fail("lines.$i.plan_fabric_id", 'Conflicting plan fabric on duplicate item');
                }
                $merged[$vid]['qty'] = round($merged[$vid]['qty'] + $qty, 3);
                $merged[$vid]['notes'] ??= $note;
                $merged[$vid]['plan_fabric_id'] ??= $pfId;
            } else {
                $merged[$vid] = ['variant_id' => $vid, 'qty' => $qty, 'notes' => $note, 'plan_fabric_id' => $pfId];
            }
        }
        $in->done();
        $loc = Stock::location($head['location_id']);
        if (!(int)$loc['is_active']) throw AppException::validation(['location_id' => 'Choose an active location']);
        if ($head['needed_by'] !== null && $head['needed_by'] < date('Y-m-d')) throw AppException::validation(['needed_by' => 'Needed-by date is in the past']);
        $lines = array_values($merged);
        $hasPlanFabric = false;
        foreach ($lines as $l) {
            if ($l['plan_fabric_id'] !== null) { $hasPlanFabric = true; break; }
        }
        if ($hasPlanFabric && $planId === null) {
            throw AppException::validation(['plan_id' => 'Choose the school job card for the fabric line']);
        }
        if ($planId !== null) {
            $plan = Database::fetch('SELECT id, status, revision FROM school_production_plans WHERE id = ?', [$planId]);
            if (!$plan) throw AppException::validation(['plan_id' => 'School job card not found']);
            if ((int)$plan['revision'] === 0) throw AppException::validation(['plan_id' => 'Approve the card first.']);
            if (in_array($plan['status'], ['closed', 'cancelled'], true)) throw AppException::validation(['plan_id' => 'This card is ' . $plan['status'] . '.']);
        }
        foreach ($lines as $i => $l) {
            $v = Stock::variant($l['variant_id']);
            Stock::assertWholeUnits($v, $l['qty']);
            if (!(int)$v['variant_active'] || !(int)$v['is_active']) throw AppException::validation(["lines.$i.variant_id" => $v['label'] . ' is no longer active']);
            if ($l['plan_fabric_id'] !== null) {
                $pf = Database::fetch('SELECT id, plan_id, fabric_variant_id FROM plan_fabrics WHERE id = ?', [$l['plan_fabric_id']]);
                if (!$pf || (int)$pf['plan_id'] !== $planId) {
                    throw AppException::validation(["lines.$i.plan_fabric_id" => 'That fabric does not belong to this school job card']);
                }
                if ((int)$pf['fabric_variant_id'] !== (int)$l['variant_id']) {
                    throw AppException::validation(["lines.$i.variant_id" => Stock::variant((int)$l['variant_id'])['label'] . ' does not match the school job card fabric']);
                }
            }
        }
        return ['head' => $head, 'lines' => $lines, 'submit' => $submit, 'has_plan_id' => $hasPlanId];
    }

    private function lock(Request $request, int $id): array
    {
        $row = Database::fetch('SELECT * FROM purchase_requisitions WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Requisition');
        Scope::assert($request, (int)$row['location_id'], 'this requisition\'s location');
        return $row;
    }

    /** The asker (or a purchase manager) changes a requisition. */
    private function assertMine(Request $request, array $row): void
    {
        if ((int)$row['created_by'] !== (int)$request->user['user_id'] && !Permission::can($request->user, 'purchase.manage')) {
            throw AppException::forbidden('Only the person who raised this requisition, or purchase staff, can change it.');
        }
    }

    private function reason(Request $request): string
    {
        $in = new Input($request->body());
        $r = $in->str('reason', true, 255, 'Reason');
        $in->done();
        return $r;
    }
}
