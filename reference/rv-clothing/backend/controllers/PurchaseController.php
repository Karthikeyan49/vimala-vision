<?php
declare(strict_types=1);

/**
 * PU-01 Purchase Orders and PU-02 Goods Receipts (with QC as an action, not a page). Goods
 * going back to the vendor are Purchase Returns (PurchaseReturnController, PU-05).
 *
 * Flow 4.1: PO (draft → ordered) → goods receipt(s) → QC → fabric lot at the
 * warehouse. Checks (blueprint PU-01/PU-02, FR-011..FR-017):
 *   • quantity follows the item unit — metres or pieces
 *   • expected arrival defaults from the supplier's lead time (60 days for
 *     northern fabric mills); overdue ETAs are flagged
 *   • a part receipt leaves the PO open with its balance
 *   • ONLY accepted quantity becomes usable stock; rejected and QC-pending
 *     quantity is held in quarantine
 *   • a repeated GRN submission never adds stock twice (Idempotency-Key)
 *   • a return of already consumed/transferred metres is refused by the ledger
 *
 * ERP standard additions (docs/ERP-GAP-ANALYSIS.md §2):
 *   • PU-d  a PO above the `po_approval_amount` setting waits in Approvals (pending_approval)
 *   • PU-e  a placed PO is amended with a reason; each amendment is a numbered revision with a snapshot
 *   • PU-h  a goods receipt without a PO (local / cash purchase), same QC, lots and rolls
 *   • PU-i  a goods receipt is cancelled while its stock is untouched; receiving above the ordered
 *           quantity is limited by `grn_over_receipt_pct`
 *   • PU-k  a PO line above the vendor's last rate comes back as a rate warning
 */
class PurchaseController
{
    private const PO_SORT = ['po_no' => 'po.po_no', 'date' => 'po.po_date', 'eta' => '(po.expected_date IS NULL) ASC, po.expected_date', 'supplier' => 's.name', 'total' => 'po.total', 'status' => 'po.status'];
    private const PO_PENDING_QC = "(SELECT COALESCE(SUM(gl.qty_received), 0)
                                     FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id
                                    WHERE gl.po_line_id = pl.id AND gl.qc_status = 'pending' AND g.status <> 'cancelled')";
    private const GRN_SORT = ['grn_no' => 'g.grn_no', 'date' => 'g.receipt_date', 'supplier' => 's.name', 'value' => 'value'];
    public const PAYMENT_PURPOSES = [
        'advance' => 'Advance',
        'part'    => 'Part payment',
        'balance' => 'Balance / final payment',
        'freight' => 'Freight / transport',
        'other'   => 'Other',
    ];
    public const QC_REJECTION_REASONS = [
        'shade_mismatch'     => 'Shade mismatch',
        'stain'              => 'Stain / soil',
        'weaving_fault'      => 'Weaving / fabric fault',
        'stitching_defect'   => 'Stitching defect',
        'measurement_defect' => 'Measurement / size defect',
        'wrong_item'         => 'Wrong item',
        'damaged'            => 'Damaged in transit',
        'other'              => 'Other',
    ];

    // ── PU-01 ───────────────────────────────────────────────────────────────

    // GET /purchase-orders?status=&location_id=&supplier_id=&search=
    public function index(Request $request): void
    {
        $locationParams = [];
        $locationScope = Scope::sql($request->user, 'po.location_id', $locationParams);
        if ($location = (int)$request->query('location_id', 0)) {
            $locationScope .= ' AND po.location_id = ?';
            $locationParams[] = $location;
        }
        $where = ' WHERE 1 = 1' . $locationScope;
        $params = $locationParams;
        $status = (string)$request->query('status', '');
        $map = ['draft' => "('draft')", 'approval' => "('pending_approval')", 'awaiting' => "('ordered')", 'part_received' => "('part_received')", 'closed' => "('received','closed','cancelled')"];
        if (isset($map[$status])) $where .= ' AND po.status IN ' . $map[$status];
        if ($sid = (int)$request->query('supplier_id', 0)) { $where .= ' AND po.supplier_id = ?'; $params[] = $sid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (po.po_no LIKE ? OR s.name LIKE ? OR EXISTS (SELECT 1 FROM purchase_order_lines l JOIN item_variants v ON v.id = l.variant_id JOIN items i ON i.id = v.item_id WHERE l.po_id = po.id AND (i.name LIKE ? OR v.variant_sku LIKE ?)))';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%");
        }
        [$rows, $pg] = ListQuery::run($request,
            "po.id, po.po_no, po.po_date, po.expected_date, po.status, po.payment_mode, po.credit_days, po.advance_pct, po.total, po.supplier_id, po.revision, po.approval_id,
             s.name AS supplier_name, s.credit_days AS supplier_credit_days, l.name AS location_name,
             (SELECT COUNT(*) FROM purchase_order_lines pl WHERE pl.po_id = po.id) AS line_count,
             (SELECT COALESCE(SUM(pl.qty),0) FROM purchase_order_lines pl WHERE pl.po_id = po.id) AS ordered_qty,
             (SELECT COALESCE(SUM(pl.received_qty),0) FROM purchase_order_lines pl WHERE pl.po_id = po.id) AS received_qty,
             (SELECT GROUP_CONCAT(DISTINCT i.uom) FROM purchase_order_lines pl JOIN item_variants v ON v.id = pl.variant_id JOIN items i ON i.id = v.item_id WHERE pl.po_id = po.id) AS uoms,
             (po.status IN ('ordered','part_received') AND po.expected_date < CURDATE()) AS overdue,
             DATEDIFF(po.expected_date, CURDATE()) AS days_to_eta",
            'FROM purchase_orders po JOIN parties s ON s.id = po.supplier_id JOIN locations l ON l.id = po.location_id' . $where,
            $params, self::PO_SORT, 'date', 'desc');
        $rows = self::b1EnrichPoList($rows);
        $counts = Cast::counts('SELECT po.status AS k, COUNT(*) AS c FROM purchase_orders po WHERE 1 = 1'
            . $locationScope . ' GROUP BY po.status', $locationParams);
        Response::paginated(Cast::rows($rows, ['total', 'ordered_qty', 'received_qty', 'advance_pct', 'advance_due'], ['overdue'], ['line_count', 'days_to_eta', 'supplier_id', 'revision', 'approval_id', 'credit_days', 'overdue_days']), $pg, 200, ['summary' => ['counts' => [
            'all' => array_sum($counts), 'draft' => $counts['draft'] ?? 0, 'approval' => $counts['pending_approval'] ?? 0, 'awaiting' => $counts['ordered'] ?? 0,
            'part_received' => $counts['part_received'] ?? 0, 'closed' => ($counts['received'] ?? 0) + ($counts['closed'] ?? 0) + ($counts['cancelled'] ?? 0),
        ]]]);
    }

    // GET /purchase-orders/{id}
    public function show(Request $request): void
    {
        $po = self::loadPo((int)$request->param('id'));
        Scope::assert($request, (int)$po['location_id'], 'this purchase order\'s warehouse');
        Response::success($po);
    }

    // POST /purchase-orders  { supplier_id, po_date, expected_date?, location_id, lines[], place? }
    public function store(Request $request): void
    {
        $data = $this->readPo($request);
        Scope::assert($request, $data['header']['location_id']);
        Idempotency::run($request, 'purchase_orders.create', function () use ($request, $data) {
            $id = self::insertPo($request, $data['header'], $data['lines']);
            $message = 'Draft saved';
            if ($data['place']) $message = self::placeLocked($request, Database::fetch('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [$id]));
            return [self::loadPo($id), $message, 201];
        }, true);
    }

    // PUT /purchase-orders/{id} — a draft only.
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $loaded = EditVersion::from($request->body());
        [$po, $message] = Database::transaction(function () use ($request, $id, $loaded) {
            $row = $this->lockPo($request, $id);
            EditVersion::assert($row, $loaded, 'Purchase order ' . $row['po_no']);
            if ($row['status'] !== 'draft') throw AppException::invalidState('Only a draft PO can be edited. A placed PO is amended; a PO waiting for approval is cancelled or decided first.');
            $existing = array_column(Database::fetchAll('SELECT * FROM purchase_order_lines WHERE po_id = ? ORDER BY id', [$id]), null, 'id');
            $data = $this->readPo($request, $existing);
            $h = $data['header'];
            Scope::assert($request, $h['location_id']);
            $byVariant = [];
            foreach ($existing as $old) $byVariant[(int)$old['variant_id']][] = $old;
            $usedIds = array_filter(array_column($data['lines'], 'id'));
            // Match by line. Old clients can still match a size that appears only once.
            foreach ($data['lines'] as &$line) {
                $matches = $byVariant[$line['variant_id']] ?? [];
                $old = $line['id'] !== null ? $existing[$line['id']] : null;
                if (!$old && count($matches) === 1 && !in_array((int)$matches[0]['id'], $usedIds, true)) $old = $matches[0];
                if ($old && (int)$old['variant_id'] === $line['variant_id']) {
                    foreach (['requisition_line_id', 'plan_fabric_id', 'plan_id', 'so_id', 'so_line_id', 'rfq_sample_id'] as $key) $line[$key] = $old[$key];
                }
            }
            unset($line);
            EditVersion::update('purchase_orders', $h + ['reject_note' => null], $id, (int)$row['version'], 'Purchase order ' . $row['po_no']);
            Database::execute('DELETE FROM purchase_order_lines WHERE po_id = ?', [$id]);
            self::writeLines($id, $data['lines']);
            RequisitionController::resync(array_values(array_filter(array_column($existing, 'requisition_line_id'))));
            Audit::log($request, 'po_updated', 'purchase_orders', $id, ['total' => $row['total']], ['total' => $h['total']]);
            $message = 'Draft saved';
            if ($data['place']) $message = self::placeLocked($request, Database::fetch('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [$id]));
            return [self::loadPo($id), $message];
        });
        Response::success($po, $message);
    }

    // POST /purchase-orders/{id}/place
    public function place(Request $request): void
    {
        $id = (int)$request->param('id');
        [$po, $message] = Database::transaction(function () use ($request, $id) {
            $row = $this->lockPo($request, $id);
            if ($row['status'] !== 'draft') throw AppException::invalidState('This purchase order is ' . str_replace('_', ' ', $row['status']) . '.');
            $message = self::placeLocked($request, $row);
            return [self::loadPo($id), $message];
        });
        Response::success($po, $message);
    }

    // POST /purchase-orders/{id}/cancel { reason, release_unallocated_advance? } — before anything was received.
    public function cancel(Request $request): void
    {
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $releaseAdvance = $in->bool('release_unallocated_advance');
        $in->done();
        $id = (int)$request->param('id');
        $po = Database::transaction(function () use ($request, $id, $reason, $releaseAdvance) {
            $row = $this->lockPo($request, $id);
            if (!in_array($row['status'], ['draft', 'pending_approval', 'ordered'], true)) {
                throw AppException::invalidState($row['status'] === 'part_received'
                    ? 'Goods were already received against this PO. Use Close to short-close the balance.'
                    : 'This purchase order is already ' . $row['status'] . '.');
            }
            // An amendment waiting for approval on a PO that already had goods cannot be cancelled from here.
            if ($row['status'] === 'pending_approval' && Database::value("SELECT 1 FROM goods_receipts WHERE po_id = ? AND status <> 'cancelled' LIMIT 1", [$id])) {
                throw AppException::invalidState('Goods were already received against this PO. Reject the amendment or close the balance instead.');
            }
            // D-42: guard unallocated advance payments before cancelling a paid PO.
            $advRows = Database::fetchAll(
                "SELECT p.id, p.payment_no, p.amount,
                        COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id), 0) AS allocated,
                        COALESCE((SELECT SUM(r.amount) FROM payments r WHERE r.refund_of_id = p.id AND r.status = 'posted'), 0) AS refunded
                   FROM payments p
                  WHERE p.po_id = ? AND p.direction = 'out' AND p.status = 'posted' AND p.refund_of_id IS NULL
                  FOR UPDATE",
                [$id]
            );
            $unallocPayments = [];
            $unallocTotal = 0.0;
            foreach ($advRows as $ar) {
                $rem = round(max(0.0, (float)$ar['amount'] - (float)$ar['allocated'] - (float)$ar['refunded']), 2);
                if ($rem > 0.004) {
                    $unallocPayments[] = $ar;
                    $unallocTotal = round($unallocTotal + $rem, 2);
                }
            }
            if ($unallocTotal > 0.004) {
                if (!$releaseAdvance) {
                    throw AppException::businessRule(
                        'This PO has ₹' . number_format($unallocTotal, 2) . ' in unallocated advance payment(s). Refund or allocate the advance, or transfer it to supplier on-account credit before cancelling.'
                    );
                }
                if (!Permission::canAny($request->user, ['purchase.approve', 'accounts.manage'])) {
                    Audit::denied($request, 'purchase.approve|accounts.manage');
                    throw AppException::forbidden();
                }
                foreach ($unallocPayments as $up) {
                    Database::execute(
                        "UPDATE payments SET po_id = NULL, notes = LEFT(CONCAT(COALESCE(notes, ''), IF(COALESCE(notes, '') = '', '', ' · '), 'Released to supplier credit from cancelled ', ?), 500) WHERE id = ?",
                        [$row['po_no'], (int)$up['id']]
                    );
                    Audit::log($request, 'po_advance_released', 'payments', (int)$up['id'], ['po_id' => $id], ['po_id' => null, 'po_no' => $row['po_no'], 'reason' => $reason]);
                }
            }
            Database::execute("UPDATE purchase_orders SET status = 'cancelled', cancel_reason = ?, version = version + 1 WHERE id = ?", [$reason, $id]);
            if ($row['approval_id']) Database::execute("UPDATE approval_requests SET status = 'cancelled', decision_note = ? WHERE id = ? AND status = 'pending_approval'", ['PO cancelled', (int)$row['approval_id']]);
            if ($row['rfq_id'] !== null) {
                Database::execute('UPDATE rfq_lines SET awarded_supplier_id = NULL, po_id = NULL, award_reason = NULL WHERE po_id = ?', [$id]);
                $rfqId = (int)$row['rfq_id'];
                $rfqStatus = (string)Database::value('SELECT status FROM rfqs WHERE id = ?', [$rfqId]);
                if (in_array($rfqStatus, ['awarded', 'part_awarded'], true)) {
                    $anyAwarded = (bool)Database::value('SELECT 1 FROM rfq_lines WHERE rfq_id = ? AND awarded_supplier_id IS NOT NULL LIMIT 1', [$rfqId]);
                    $nextRfqStatus = $anyAwarded ? 'part_awarded' : 'sent';
                    Database::execute('UPDATE rfqs SET status = ?, version = version + 1 WHERE id = ?', [$nextRfqStatus, $rfqId]);
                }
            }
            self::resyncRequisitionsOf($id);
            Audit::log($request, 'po_cancelled', 'purchase_orders', $id, ['status' => $row['status']], ['status' => 'cancelled', 'reason' => $reason, 'released_advance' => $unallocTotal]);
            return self::loadPo($id);
        });
        Response::success($po, 'Purchase order cancelled');
    }

    // POST /purchase-orders/{id}/close { reason } — short-close a part-received PO.
    public function close(Request $request): void
    {
        $reason = $this->reason($request);
        $id = (int)$request->param('id');
        $po = Database::transaction(function () use ($request, $id, $reason) {
            $row = $this->lockPo($request, $id);
            if ($row['status'] !== 'part_received') throw AppException::invalidState('Only a part-received PO can be closed with a balance.');
            if (Database::value("SELECT 1 FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id WHERE g.po_id = ? AND g.status <> 'cancelled' AND gl.qc_status = 'pending' LIMIT 1", [$id])) {
                throw AppException::invalidState('Finish QC on pending goods receipts before closing this PO.');
            }
            Database::execute("UPDATE purchase_orders SET status = 'closed', cancel_reason = ?, version = version + 1 WHERE id = ?", [$reason, $id]);
            self::resyncRequisitionsOf($id);
            Audit::log($request, 'po_closed', 'purchase_orders', $id, null, ['reason' => $reason]);
            return self::loadPo($id);
        });
        Response::success($po, 'Purchase order closed');
    }

    /**
     * POST /purchase-orders/{id}/amend  (Idempotency-Key required)
     * { reason, expected_date?, freight?, payment_terms?, lines: [{ id?, variant_id, qty, rate, discount_pct?, tax_rate? }], version? }
     * A placed PO (ordered / part received) is changed with a reason. A line cannot go below what was
     * received, a received line cannot be removed. Revision + 1, a snapshot of the PO as it was is kept;
     * above the approval limit AND above the total that was approved, it waits for approval again.
     */
    public function amend(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $eta = $in->date('expected_date', false, 'Expected arrival');
        $freight = $in->money('freight', false, true);
        $terms = $in->str('payment_terms', false, 120);
        $hasTerms = $in->has('payment_terms');
        $mode = $in->enum('payment_mode', ['credit', 'advance', 'on_delivery'], false, null, 'Payment mode');
        $hasMode = $in->has('payment_mode');
        $creditDays = $in->int('credit_days', false, 0, 365, 'Credit days');
        $hasDays = $in->has('credit_days');
        $advancePct = $in->num('advance_pct', false, 1, 100, 'Advance %');
        $hasAdvPct = $in->has('advance_pct');
        $rows = $in->rows('lines', true, 200, 'item line');
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $line = self::readLine($li);
            $line['id'] = $li->int('id', false, 1);
            $in->absorb($li, "lines.$i");
            $lines[] = $line;
        }
        $in->done();
        $loaded = EditVersion::from($request->body());
        Idempotency::run($request, 'purchase_orders.amend', function () use ($request, $id, $reason, $eta, $freight, $terms, $hasTerms, $mode, $hasMode, $creditDays, $hasDays, $advancePct, $hasAdvPct, $lines, $loaded) {
            $po = $this->lockPo($request, $id);
            EditVersion::assert($po, $loaded, 'Purchase order ' . $po['po_no']);
            if (!in_array($po['status'], ['ordered', 'part_received'], true)) {
                throw AppException::invalidState($po['status'] === 'draft' ? 'A draft is edited, not amended.' : 'Only a placed PO that is still open can be amended (this one is ' . str_replace('_', ' ', $po['status']) . ').');
            }
            self::checkUnitPoLines((int)$po['location_id'], $lines);
            $existing = [];
            foreach (Database::fetchAll('SELECT * FROM purchase_order_lines WHERE po_id = ? FOR UPDATE', [$id]) as $l) $existing[(int)$l['id']] = $l;
            $errors = [];
            $kept = [];
            $lockedSplitVariants = [];
            foreach ($lines as $i => $l) {
                if ($l['id'] !== null) {
                    if (!isset($existing[$l['id']])) throw AppException::validation(["lines.$i.id" => 'A line does not belong to this PO']);
                    if (isset($kept[$l['id']])) throw AppException::validation(["lines.$i.id" => 'The same line is listed twice']);
                    $kept[$l['id']] = true;
                    $old = $existing[$l['id']];
                    $label = Stock::variant((int)$old['variant_id'])['label'];
                    if ($old['so_id'] && (int)$old['variant_id'] !== $l['variant_id']) $errors["lines.$i.variant_id"] = "$label is linked to a sales order. Add a new line for a different item.";
                    $pending = self::pendingQc((int)$l['id']);
                    $taken = (float)$old['received_qty'] + (float)$old['rejected_qty'] + $pending > 0 || Database::value('SELECT 1 FROM goods_receipt_lines WHERE po_line_id = ? LIMIT 1', [$l['id']]);
                    if ($taken && (int)$old['variant_id'] !== $l['variant_id']) $errors["lines.$i.variant_id"] = "$label has been received, so its item cannot be changed.";
                    if ($taken) {
                        $lockedSplitVariants[(int)$old['variant_id']] = true;
                        $rateChanged = abs((float)$old['rate'] - (float)$l['rate']) > 0.004;
                        $discChanged = abs((float)$old['discount_pct'] - (float)$l['discount_pct']) > 0.004;
                        $taxChanged = abs((float)$old['tax_rate'] - (float)$l['tax_rate']) > 0.004;
                        if ($rateChanged || $discChanged || $taxChanged) {
                            $errors["lines.$i.rate"] = "$label already has received goods, so its rate, discount and GST are locked. Lower this line to the received quantity and add a new line for the unreceived balance at the new terms.";
                        }
                    }
                    $min = (float)$old['received_qty'] + $pending;
                    if ($l['qty'] + 0.0005 < $min) $errors["lines.$i.qty"] = "$label: " . Stock::fmt($min) . ' ' . Stock::variant((int)$old['variant_id'])['uom'] . ' already received, so the quantity cannot go below that.';
                }
            }
            foreach ($existing as $lid => $old) {
                if (isset($kept[$lid])) continue;
                $label = Stock::variant((int)$old['variant_id'])['label'];
                if ((float)$old['received_qty'] > 0 || (float)$old['rejected_qty'] > 0 || Database::value('SELECT 1 FROM goods_receipt_lines WHERE po_line_id = ? LIMIT 1', [$lid])) {
                    $errors['lines'] = "$label has been received and cannot be removed. Lower its quantity to what was received instead.";
                }
            }
            if ($errors) throw AppException::validation($errors);
            if (!$lines) throw AppException::validation(['lines' => 'A PO needs at least one line']);

            $expected = $eta ?? $po['expected_date'];
            if ($expected < $po['po_date']) throw AppException::validation(['expected_date' => 'Expected arrival is before the PO date']);
            $priced = self::priceLines(self::applyPacks($lines, (int)$po['supplier_id']), $lockedSplitVariants, $existing);
            $frt = $freight ?? (float)$po['freight'];
            $t = self::totals($priced, $frt);

            $before = self::snapshot($id);
            $oldTotal = (float)$po['total'];
            $rev = (int)$po['revision'];
            Database::insert('purchase_order_revisions', [
                'po_id' => $id, 'revision' => $rev, 'snapshot' => json_encode($before, JSON_UNESCAPED_UNICODE), 'reason' => $reason,
                'total_before' => $oldTotal, 'total_after' => $t['total'], 'created_by' => (int)$request->user['user_id'],
            ]);
            $touchedReq = array_values(array_filter(array_map(fn($o) => $o['requisition_line_id'] !== null ? (int)$o['requisition_line_id'] : null, $existing)));
            foreach ($priced as $l) {
                $fields = ['variant_id' => $l['variant_id'], 'qty' => $l['qty'], 'rate' => $l['rate'], 'discount_pct' => $l['discount_pct'], 'tax_rate' => $l['tax_rate'], 'amount' => $l['amount'],
                           'packs' => $l['packs'] ?? null, 'pack_qty' => $l['pack_qty'] ?? null, 'pack_name' => $l['pack_name'] ?? null];
                if ($l['id'] !== null) Database::update('purchase_order_lines', $fields, ['id' => $l['id'], 'po_id' => $id]);
                else Database::insert('purchase_order_lines', ['po_id' => $id] + $fields);
            }
            foreach ($existing as $lid => $old) if (!isset($kept[$lid])) Database::execute('DELETE FROM purchase_order_lines WHERE id = ?', [$lid]);

            $set = ['expected_date' => $expected, 'freight' => $frt, 'subtotal' => $t['subtotal'], 'tax_amount' => $t['tax'], 'total' => $t['total'], 'revision' => $rev + 1];
            $payPatch = self::b1ResolveAmendPayment($po, $hasMode, $mode, $hasDays, $creditDays, $hasAdvPct, $advancePct, $hasTerms, $terms);
            $set += $payPatch;
            $overAmount = self::needsApproval($t['total'], $po['approved_total'] !== null ? (float)$po['approved_total'] : null);
            $credit = VendorController::b1CreditSummary((int)$po['supplier_id'], $id);
            $projected = round($credit['used'] + $t['total'], 2);
            $overCredit = ($t['total'] > $oldTotal + 0.004) && $credit['limit'] !== null && $projected > $credit['limit'] + 0.004;
            $needs = $overCredit || $overAmount;
            $message = 'Purchase order amended (revision ' . ($rev + 1) . ')';
            if ($needs) {
                $set['status'] = 'pending_approval';
                $appReason = $overCredit
                    ? 'Over supplier credit limit (limit ₹' . number_format($credit['limit'], 2) . ', would be ₹' . number_format($projected, 2) . "): $reason"
                    : "Amendment of {$po['po_no']} to ₹" . number_format($t['total'], 2) . ": $reason";
                $set['approval_id'] = Approvals::request($request, 'po_approval', 'purchase_order', $id, $t['total'],
                    $appReason, ['kind' => 'amend', 'revision' => $rev, 'prev_status' => $po['status']], (int)$po['location_id']);
                $message .= $overCredit ? ' — over supplier credit limit, so it waits for approval' : ' — it is above the approval limit, so it waits for approval';
            } elseif (!$overCredit && (self::limit() <= 0 || $t['total'] <= self::limit())) {
                $set['approved_total'] = $t['total'];
            }
            Database::update('purchase_orders', $set + ['version' => (int)$po['version'] + 1], ['id' => $id]);
            self::refreshPoStatus($id, ['ordered', 'part_received', 'received']);
            RequisitionController::resync($touchedReq);
            Audit::log($request, 'po_amended', 'purchase_orders', $id, ['total' => $oldTotal, 'revision' => $rev], ['total' => $t['total'], 'revision' => $rev + 1, 'reason' => $reason, 'approval' => $needs]);
            return [self::loadPo($id), $message];
        }, true);
    }

    // GET /purchase-orders/{id}/revisions — newest first; each row is the PO as it was before that amendment.
    public function revisions(Request $request): void
    {
        $po = Database::fetch('SELECT id, po_no, location_id, revision, total FROM purchase_orders WHERE id = ?', [(int)$request->param('id')]);
        if (!$po) throw AppException::notFound('Purchase order');
        Scope::assert($request, (int)$po['location_id']);
        $rows = Database::fetchAll(
            'SELECT r.id, r.revision, r.reason, r.total_before, r.total_after, r.snapshot, r.created_at, u.name AS created_by_name
               FROM purchase_order_revisions r LEFT JOIN users u ON u.user_id = r.created_by WHERE r.po_id = ? ORDER BY r.revision DESC', [(int)$po['id']]
        );
        foreach ($rows as &$r) $r['snapshot'] = json_decode((string)$r['snapshot'], true);
        unset($r);
        Response::success(['po_no' => $po['po_no'], 'revision' => (int)$po['revision'], 'revisions' => Cast::rows($rows, ['total_before', 'total_after'], [], ['id', 'revision'])]);
    }

    // GET /purchase-orders/open-lines?variant_ids=1,2  OR  ?po_id=5
    public function openLines(Request $request): void
    {
        $poId = (int)$request->query('po_id', 0);
        if ($poId > 0) {
            $po = Database::fetch('SELECT id, location_id FROM purchase_orders WHERE id = ?', [$poId]);
            if (!$po) throw AppException::notFound('Purchase order');
            Scope::assert($request, (int)$po['location_id']);
            $rows = Cast::rows(Database::fetchAll(
                "SELECT pl.id AS po_line_id, pl.po_id, pl.variant_id, pl.qty, pl.received_qty, pl.rfq_sample_id,
                        po.po_no, po.expected_date, s.name AS supplier_name, GREATEST(pl.qty - pl.received_qty, 0) AS pending_qty,
                        " . self::PO_PENDING_QC . " AS pending_qc_qty
                   FROM purchase_order_lines pl
                   JOIN purchase_orders po ON po.id = pl.po_id
                   JOIN parties s ON s.id = po.supplier_id
                  WHERE pl.po_id = ?
                  ORDER BY pl.id",
                [$poId]
            ), ['qty', 'received_qty', 'pending_qty', 'pending_qc_qty'], [], ['po_line_id', 'po_id', 'variant_id', 'rfq_sample_id']);
            foreach ($rows as &$line) {
                $line['still_due_qty'] = self::stillDue($line, $line['pending_qc_qty']);
            }
            unset($line);
            $rows = self::b2AttachReplacementAndSamplesToPoLines($rows);
            Response::success($rows);
            return;
        }
        $ids = array_values(array_filter(array_map('intval', explode(',', (string)$request->query('variant_ids', '')))));
        if (!$ids) Response::success([]);
        $rows = Cast::rows(Database::fetchAll(
            "SELECT pl.id AS po_line_id, pl.variant_id, po.id AS po_id, po.po_no, po.expected_date, s.name AS supplier_name,
                    (pl.qty - pl.received_qty) AS pending_qty, pl.rfq_sample_id
               FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id JOIN parties s ON s.id = po.supplier_id
              WHERE po.status IN ('draft','pending_approval','ordered','part_received') AND pl.qty > pl.received_qty AND pl.variant_id IN (" . Database::placeholders($ids) . ')
              ORDER BY po.expected_date', $ids
        ), ['pending_qty'], [], ['po_line_id', 'variant_id', 'po_id', 'rfq_sample_id']);
        Response::success(self::b2AttachReplacementAndSamplesToPoLines($rows));
    }

    // ── PO approval (Approvals handlers) ─────────────────────────────────────

    /** Approved: the PO is placed (or the amendment stands). Runs in the decision's transaction. */
    public static function onPoApproved(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        $po = Database::fetch('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [$id]);
        if (!$po || $po['status'] !== 'pending_approval') return;
        Database::execute(
            "UPDATE purchase_orders SET status = 'ordered', approved_by = ?, approved_at = NOW(), approved_total = total, reject_note = NULL, version = version + 1 WHERE id = ?",
            [(int)$request->user['user_id'], $id]
        );
        // An approved amendment of a PO that already had goods goes back to part received / received.
        self::refreshPoStatus($id, ['ordered', 'part_received', 'received']);
        Audit::log($request, 'po_approved', 'purchase_orders', $id, ['status' => 'pending_approval'], ['approval' => $row['request_no'] ?? null]);
    }

    /** Rejected: a new PO goes back to draft with the note; an amendment is undone. */
    public static function onPoRejected(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        $po = Database::fetch('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [$id]);
        if (!$po || $po['status'] !== 'pending_approval') return;
        $note = (string)(Database::value('SELECT decision_note FROM approval_requests WHERE id = ?', [(int)$row['id']]) ?? '');
        $kind = $row['payload']['kind'] ?? 'place';
        if ($kind === 'amend') {
            $rev = (int)($row['payload']['revision'] ?? ($po['revision'] - 1));
            $snap = Database::fetch('SELECT snapshot FROM purchase_order_revisions WHERE po_id = ? AND revision = ?', [$id, $rev]);
            if ($snap) {
                self::restoreSnapshot($id, json_decode((string)$snap['snapshot'], true));
                Database::execute('DELETE FROM purchase_order_revisions WHERE po_id = ? AND revision = ?', [$id, $rev]);
                Database::execute('UPDATE purchase_orders SET revision = ?, reject_note = ?, version = version + 1 WHERE id = ?', [$rev, $note ?: null, $id]);
            }
            self::refreshPoStatus($id, ['ordered', 'part_received', 'received', 'pending_approval']);
            RequisitionController::resync(array_map('intval', Database::fetchColumn('SELECT requisition_line_id FROM purchase_order_lines WHERE po_id = ? AND requisition_line_id IS NOT NULL', [$id])));
        } else {
            Database::execute("UPDATE purchase_orders SET status = 'draft', reject_note = ?, approval_id = NULL, version = version + 1 WHERE id = ?", [$note ?: 'Not approved', $id]);
        }
        Audit::log($request, 'po_rejected', 'purchase_orders', $id, ['status' => 'pending_approval'], ['note' => $note, 'kind' => $kind]);
    }

    // ── PU-02 ───────────────────────────────────────────────────────────────

    /** Accepted goods worth money that no live supplier bill covers yet. `$g`: the goods_receipts alias. */
    public static function grnUnbilledSql(string $g): string
    {
        return "($g.status = 'accepted'
              AND EXISTS (SELECT 1 FROM goods_receipt_lines ul WHERE ul.grn_id = $g.id AND (ul.qty_accepted - ul.replaces_qty) * ul.rate > 0.004)
              AND NOT EXISTS (SELECT 1 FROM supplier_bills ub WHERE ub.grn_id = $g.id AND ub.status <> 'cancelled')
              AND NOT EXISTS (SELECT 1 FROM supplier_bill_receipt_lines ur JOIN supplier_bills ub2 ON ub2.id = ur.bill_id WHERE ur.grn_id = $g.id AND ub2.status <> 'cancelled'))";
    }

    // GET /goods-receipts?status=&po_id=&supplier_id=&type=direct&search=
    public function receipts(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $status = (string)$request->query('status', '');
        if (in_array($status, ['pending_qc', 'accepted', 'rejected', 'returned', 'cancelled', 'direct', 'unbilled'], true)) {
            if ($status === 'returned') $where .= " AND g.status <> 'cancelled' AND EXISTS (SELECT 1 FROM supplier_returns r WHERE r.grn_id = g.id)";
            // QC rejected: any line with metres / pieces rejected at receipt or at Finish QC (held in quarantine until returned).
            elseif ($status === 'rejected') $where .= " AND g.status <> 'cancelled' AND EXISTS (SELECT 1 FROM goods_receipt_lines rl WHERE rl.grn_id = g.id AND rl.qty_rejected > 0)";
            elseif ($status === 'unbilled') $where .= ' AND ' . self::grnUnbilledSql('g');
            elseif ($status === 'direct') $where .= " AND g.po_id IS NULL AND g.status <> 'cancelled'";
            else { $where .= ' AND g.status = ?'; $params[] = $status; }
        }
        // Picker filters must run before counting/paging, rather than dropping rows from a limited client page.
        if ((string)$request->query('exclude_cancelled', '') === '1') $where .= " AND g.status <> 'cancelled'";
        if ((string)$request->query('has_accepted', '') === '1') {
            $where .= ' AND EXISTS (SELECT 1 FROM goods_receipt_lines accepted_line WHERE accepted_line.grn_id = g.id AND accepted_line.qty_accepted > 0)';
        }
        if ($po = (int)$request->query('po_id', 0)) { $where .= ' AND g.po_id = ?'; $params[] = $po; }
        if ($sid = (int)$request->query('supplier_id', 0)) { $where .= ' AND g.supplier_id = ?'; $params[] = $sid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (g.grn_no LIKE ? OR po.po_no LIKE ? OR s.name LIKE ? OR g.supplier_bill_no LIKE ? OR g.dc_no LIKE ? OR EXISTS (SELECT 1 FROM goods_receipt_lines gl WHERE gl.grn_id = g.id AND (gl.lot_no LIKE ? OR gl.design_no LIKE ?)))';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $where .= Scope::sql($request->user, 'g.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "g.id, g.grn_no, g.receipt_date, g.status, g.supplier_bill_no, g.supplier_bill_date, g.due_days, g.dc_no, g.dc_date, g.po_id, g.supplier_id, g.replaces_return_id, rpr.return_no AS replaces_return_no,
             g.transporter, g.lr_no, g.bundles, g.set_sale_prices, g.default_margin_pct, g.wholesale_margin_pct, g.season_from, g.season_to, g.season_discount_pct, g.season_promotion_id, g.size_step_pct,
             po.po_no, s.name AS supplier_name, l.name AS location_name, (g.po_id IS NULL) AS direct,
             (SELECT GROUP_CONCAT(DISTINCT NULLIF(gl.lot_no,'') SEPARATOR ', ') FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS lots,
             (SELECT GROUP_CONCAT(DISTINCT i.uom) FROM goods_receipt_lines gl JOIN item_variants v ON v.id = gl.variant_id JOIN items i ON i.id = v.item_id WHERE gl.grn_id = g.id) AS uoms,
             (SELECT COALESCE(SUM(gl.qty_received),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS received,
             (SELECT COALESCE(SUM(gl.qty_accepted),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS accepted,
             (SELECT COALESCE(SUM(gl.qty_rejected),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS rejected,
             (SELECT COALESCE(SUM(gl.qty_returned),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS returned,
             (SELECT COALESCE(SUM(gl.qty_accepted * gl.rate),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS value,
             (SELECT COALESCE(SUM(gl.qty_accepted * gl.rate),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS taxable_value,
             (SELECT COALESCE(SUM(gl.qty_accepted * gl.rate * (1 + gl.tax_rate / 100)),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS value_with_gst,
             (SELECT COALESCE(SUM(GREATEST(gl.qty_accepted - gl.replaces_qty, 0) * gl.rate),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS billable_value,
             (SELECT COALESCE(SUM(lc.amount),0) FROM landed_costs lc WHERE lc.grn_id = g.id) AS landed",
            'FROM goods_receipts g LEFT JOIN purchase_orders po ON po.id = g.po_id LEFT JOIN purchase_returns rpr ON rpr.id = g.replaces_return_id JOIN parties s ON s.id = g.supplier_id JOIN locations l ON l.id = g.location_id' . $where,
            $params, self::GRN_SORT, 'date', 'desc');
        $cp = [];
        $cScope = Scope::sql($request->user, 'goods_receipts.location_id', $cp);
        $cScope2 = Scope::sql($request->user, 'g2.location_id', $cp);
        $c = Database::fetch("SELECT COUNT(*) AS a, SUM(status = 'pending_qc') AS p, SUM(status = 'accepted') AS ac, SUM(status = 'cancelled') AS x, SUM(" . self::grnUnbilledSql('goods_receipts') . ") AS ub,
                                     SUM(po_id IS NULL AND status <> 'cancelled') AS d,
                                     SUM(status <> 'cancelled' AND EXISTS (SELECT 1 FROM goods_receipt_lines rl WHERE rl.grn_id = goods_receipts.id AND rl.qty_rejected > 0)) AS rj,
                                     (SELECT COUNT(DISTINCT sr.grn_id) FROM supplier_returns sr JOIN goods_receipts g2 ON g2.id = sr.grn_id WHERE g2.status <> 'cancelled'{$cScope2}) AS r
                                FROM goods_receipts WHERE 1 = 1{$cScope}", $cp);
        Response::paginated(Cast::rows($rows, ['default_margin_pct', 'wholesale_margin_pct', 'season_discount_pct', 'size_step_pct', 'received', 'accepted', 'rejected', 'returned', 'value', 'taxable_value', 'value_with_gst', 'billable_value', 'landed'], ['direct', 'set_sale_prices'], ['po_id', 'supplier_id', 'replaces_return_id', 'bundles', 'due_days', 'season_promotion_id']), $pg, 200, ['summary' => ['counts' => [
            'all' => (int)$c['a'], 'pending_qc' => (int)$c['p'], 'accepted' => (int)$c['ac'], 'unbilled' => (int)$c['ub'], 'rejected' => (int)$c['rj'], 'returned' => (int)$c['r'], 'cancelled' => (int)$c['x'], 'direct' => (int)$c['d'],
        ]]]);
    }

    // GET /goods-receipts/defaults — default receipt margin % and known transporter names for forms
    public function receiptDefaults(Request $request): void
    {
        $margin = Settings::get('purchase_default_margin_pct');
        $grnTransporters = Database::fetchColumn(
            "SELECT DISTINCT transporter FROM goods_receipts WHERE transporter IS NOT NULL AND transporter <> '' ORDER BY transporter"
        );
        $masterTransporters = [];
        if (Database::value("SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'transporters'")) {
            $masterTransporters = Database::fetchColumn(
                "SELECT DISTINCT name FROM transporters WHERE name IS NOT NULL AND name <> '' ORDER BY name"
            );
        }
        $all = array_values(array_unique(array_filter(array_map('trim', array_merge($grnTransporters, $masterTransporters)))));
        sort($all, SORT_NATURAL | SORT_FLAG_CASE);
        Response::success([
            'default_margin_pct' => $margin !== null && is_numeric($margin) ? (float)$margin : null,
            'transporters'       => $all,
        ]);
    }

    // GET /goods-receipts/variant-info?variant_ids=1,2 — item default margin, sort order, MRP and last purchase rate per variant
    public function variantInfo(Request $request): void
    {
        $raw = (string)$request->query('variant_ids', (string)$request->query('variant_id', ''));
        $ids = array_values(array_unique(array_filter(array_map('intval', explode(',', $raw)), fn($v) => $v > 0)));
        if (count($ids) > 200) $ids = array_slice($ids, 0, 200);
        Response::success(['variants' => self::loadVariantReceiptMeta($ids)]);
    }

    /** Variant metadata needed on receipt forms: item default margin %, size sort order, MRP, and last posted GRN rate. */
    private static function loadVariantReceiptMeta(array $variantIds): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $variantIds), fn($v) => $v > 0)));
        if (!$ids) return [];
        $ph = Database::placeholders($ids);
        $rows = Database::fetchAll(
            "SELECT v.id AS variant_id, v.item_id, v.sort_order, v.mrp, i.default_margin_pct
               FROM item_variants v JOIN items i ON i.id = v.item_id
              WHERE v.id IN ($ph)",
            $ids
        );
        $lastRows = Database::fetchAll(
            "SELECT gl.variant_id, gl.rate, g.receipt_date, g.grn_no, s.name AS supplier_name
               FROM goods_receipt_lines gl
               JOIN goods_receipts g ON g.id = gl.grn_id
               JOIN parties s ON s.id = g.supplier_id
              WHERE gl.variant_id IN ($ph) AND g.status <> 'cancelled' AND gl.qc_status <> 'failed'
              ORDER BY g.receipt_date DESC, gl.id DESC",
            $ids
        );
        $lastByVar = [];
        foreach ($lastRows as $lr) {
            $vid = (int)$lr['variant_id'];
            if (!isset($lastByVar[$vid])) {
                $lastByVar[$vid] = [
                    'rate'          => round((float)$lr['rate'], 2),
                    'receipt_date'  => $lr['receipt_date'],
                    'supplier_name' => $lr['supplier_name'],
                    'grn_no'        => $lr['grn_no'],
                ];
            }
        }
        $out = [];
        foreach ($rows as $r) {
            $vid = (int)$r['variant_id'];
            $out[$vid] = [
                'variant_id'         => $vid,
                'item_id'            => (int)$r['item_id'],
                'sort_order'         => (int)$r['sort_order'],
                'mrp'                => $r['mrp'] !== null ? round((float)$r['mrp'], 2) : null,
                'default_margin_pct' => $r['default_margin_pct'] !== null ? round((float)$r['default_margin_pct'], 2) : null,
                'last_purchase'      => $lastByVar[$vid] ?? null,
            ];
        }
        return $out;
    }

    // GET /goods-receipts/{id}
    public function receipt(Request $request): void
    {
        $g = self::loadGrn((int)$request->param('id'));
        Scope::assert($request, (int)$g['location_id']);
        Response::success($g);
    }

    /**
     * POST /goods-receipts  (Idempotency-Key required)
     * { po_id, receipt_date, location_id, supplier_bill_no?, remarks?,
     *   lines: [{ po_line_id, lot_no?, qty_received, qty_accepted, qty_rejected?, actual_metres?, qc_status?,
     *             rolls?: [{ metres, supplier_lot?, width_in?, shade? }] }] }
     * qc_status 'pending' holds the whole received quantity in quarantine until QC.
     *
     * Fabric arrives in rolls (meeting 2: "lot plus barcode"). When a fabric line lists its rolls,
     * each roll becomes its own receipt line and its own stock lot (= the roll number printed on its
     * label), so a roll's metres are tracked by the ledger from the day it arrives. The rolls add up
     * to the accepted metres (or the received metres while QC is pending); any rejected metres stay
     * one line of their own in quarantine.
     *
     * More than the PO's balance is refused beyond `grn_over_receipt_pct` percent over the ordered quantity.
     */
    public function receive(Request $request): void
    {
        $in = new Input($request->body());
        $poId = $in->int('po_id', true, 1, PHP_INT_MAX, 'Linked PO');
        $head = $this->readReceiptHead($in);
        $lines = $this->readReceiptLines($in, false);
        $in->done();
        if (!$lines) throw AppException::validation(['lines' => 'Enter the quantity received on at least one line']);
        Scope::assert($request, $head['location_id'], 'the receiving location');

        Idempotency::run($request, 'goods_receipts.create', function () use ($request, $poId, $head, $lines) {
            $po = Database::fetch('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [$poId]);
            if (!$po) throw AppException::notFound('Purchase order');
            if (!in_array($po['status'], ['ordered', 'part_received'], true)) {
                throw AppException::invalidState($po['status'] === 'pending_approval'
                    ? 'This PO is waiting for approval. Goods can be received once it is approved.'
                    : 'Goods can be received only against a placed, open PO (this one is ' . str_replace('_', ' ', $po['status']) . ').');
            }
            $resolved = [];
            // GA2-02: a receipt without explicit due days follows the PO's negotiated terms, never the vendor master.
            if ($head['due_days'] === null) {
                if (($po['payment_mode'] ?? 'credit') === 'on_delivery') $head['due_days'] = 0;
                elseif ($po['credit_days'] !== null) $head['due_days'] = (int)$po['credit_days'];
            }
            foreach ($lines as $l) {
                $pl = Database::fetch('SELECT * FROM purchase_order_lines WHERE id = ? AND po_id = ? FOR UPDATE', [$l['po_line_id'], $poId]);
                if (!$pl) throw AppException::validation(['lines' => 'A line does not belong to this PO']);
                $resolved[] = $l + [
                    'po_line'      => $pl,
                    'variant_id'   => (int)$pl['variant_id'],
                    'rate'         => PurchaseRates::net((float)$pl['rate'], (float)$pl['discount_pct']),
                    'discount_pct' => $pl['discount_pct'] !== null ? round((float)$pl['discount_pct'], 2) : null,
                    'tax_rate'     => (float)$pl['tax_rate'],
                ];
            }
            $grn = self::postReceipt($request, $po, (int)$po['supplier_id'], $head, $resolved);
            $linkedReturns = self::b2LinkReplacementForGrn($request, (int)$grn['id'], (string)$grn['grn_no'], array_values(array_unique(array_column($lines, 'po_line_id'))));
            self::refreshPoStatus($poId);
            Audit::log($request, 'grn_posted', 'goods_receipts', $grn['id'], null, ['grn_no' => $grn['grn_no'], 'po_no' => $po['po_no'], 'lines' => count($resolved), 'replaces' => $linkedReturns ?: null]);
            $msg = $linkedReturns ? ('Replacement for ' . implode(', ', $linkedReturns) . ' received') : "Goods receipt {$grn['grn_no']} posted";
            return [self::loadGrn($grn['id']), $msg, 201];
        }, true);
    }

    /**
     * POST /goods-receipts/direct  (Idempotency-Key required) — goods that came without a PO (a local or cash purchase).
     * { supplier_id, location_id, receipt_date, supplier_bill_no?, remarks?,
     *   lines: [{ variant_id, qty (or qty_received), qty_accepted?, qty_rejected?, rate, tax_rate?, lot_no?, qc_status?, actual_metres?, rolls? }] }
     */
    public function receiveDirect(Request $request): void
    {
        $in = new Input($request->body());
        $supplierId = $in->int('supplier_id', true, 1, PHP_INT_MAX, 'Supplier');
        $head = $this->readReceiptHead($in);
        $lines = $this->readReceiptLines($in, true, $supplierId);
        $in->done();
        if (!$lines) throw AppException::validation(['lines' => 'Enter the quantity received on at least one line']);
        Scope::assert($request, $head['location_id'], 'the receiving location');
        Idempotency::run($request, 'goods_receipts.direct', function () use ($request, $supplierId, $head, $lines) {
            $sup = Database::fetch('SELECT id, is_supplier, is_active FROM parties WHERE id = ?', [$supplierId]);
            if (!$sup || !(int)$sup['is_supplier'] || !(int)$sup['is_active']) throw AppException::validation(['supplier_id' => 'Choose an active contact marked as supplier']);
            $resolved = [];
            foreach ($lines as $i => $l) {
                $v = Stock::variant($l['variant_id']);
                if (!(int)$v['variant_active'] || !(int)$v['is_active']) throw AppException::validation(["lines.$i.variant_id" => $v['label'] . ' is no longer active']);
                $resolved[] = $l + ['po_line' => null];
            }
            $grn = self::postReceipt($request, null, $supplierId, $head, $resolved);
            Audit::log($request, 'grn_posted_direct', 'goods_receipts', $grn['id'], null, ['grn_no' => $grn['grn_no'], 'supplier_id' => $supplierId, 'lines' => count($resolved)]);
            return [self::loadGrn($grn['id']), "Goods receipt {$grn['grn_no']} posted without a PO", 201];
        }, true);
    }

    /** The header fields both kinds of receipt share. */
    public function updateReceipt(Request $request): void
    {
        $id = (int)$request->param('id');
        Idempotency::run($request, 'goods_receipts.update_header', function () use ($request, $id) {
            $old = Database::fetch('SELECT * FROM goods_receipts WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Goods receipt');
            Scope::assert($request, (int)$old['location_id']);
            if ($old['status'] === 'cancelled') throw AppException::invalidState('Cancelled receipts cannot be edited. Make a new receipt.');
            $allowed = ['supplier_bill_no', 'supplier_bill_date', 'dc_no', 'dc_date', 'transporter', 'lr_no', 'lr_date', 'bundles', 'agent_party_id', 'agent_pct', 'cash_discount_days', 'cash_discount_pct', 'remarks', 'edit_token'];
            foreach (array_keys($request->body()) as $key) if (!in_array($key, $allowed, true)) throw AppException::validation([$key => 'Posted receipt quantities, prices, supplier, location, date and payment terms cannot be edited. Use Cancel or Return.']);
            if (($request->body()['edit_token'] ?? '') !== self::receiptEditToken($old)) throw EditVersion::conflict('This receipt');
            $in = new Input(array_merge($request->body(), ['receipt_date' => $old['receipt_date'], 'location_id' => $old['location_id']]));
            $head = $this->readReceiptHead($in);
            $in->done();
            $doc = !empty($old['work_order_id']) ? UnitPurchaseReceipt::requireSupplierDoc((int)$old['location_id'], $head) : null;
            $data = array_intersect_key($head, array_flip(['supplier_bill_date', 'dc_no', 'dc_date', 'transporter', 'lr_no', 'lr_date', 'bundles', 'remarks']));
            $data['supplier_bill_no'] = $head['bill'];
            foreach (['agent_party_id', 'agent_pct', 'cash_discount_days', 'cash_discount_pct'] as $refKey) {
                if (array_key_exists($refKey, $request->body())) $data[$refKey] = $head[$refKey];
            }
            RecordEdit::save($request, 'goods_receipts', $old, $data, 'grn_header_updated');
            if ($doc !== null) {
                Database::execute("UPDATE jobwork_challans SET supplier_doc_no = ?, supplier_doc_date = ? WHERE grn_id = ? AND status <> 'cancelled'", [$doc['no'], $doc['date'], $id]);
            }
            return [self::loadGrn($id), 'Receipt references saved'];
        }, true);
    }

    private static function receiptEditToken(array $g): string
    {
        $keys = ['id', 'status', 'supplier_bill_no', 'supplier_bill_date', 'dc_no', 'dc_date', 'transporter', 'lr_no', 'lr_date', 'bundles', 'agent_party_id', 'agent_pct', 'cash_discount_days', 'cash_discount_pct', 'remarks'];
        return hash('sha256', json_encode(array_intersect_key($g, array_flip($keys))));
    }

    private function readReceiptHead(Input $in): array
    {
        $hasSetPrices = $in->has('set_sale_prices') && $in->raw('set_sale_prices') !== null && $in->raw('set_sale_prices') !== '';
        $agentPartyId = $in->int('agent_party_id', false, 1, PHP_INT_MAX, 'Agent');
        if ($agentPartyId !== null && !Database::value('SELECT 1 FROM parties WHERE id = ? AND is_active = 1', [$agentPartyId])) {
            $in->fail('agent_party_id', 'Choose an active contact as agent');
        }
        return [
            'receipt_date'         => $in->date('receipt_date', true, 'Receipt date'),
            'location_id'          => $in->int('location_id', true, 1, PHP_INT_MAX, 'Receiving location'),
            'work_order_id'        => $in->int('work_order_id', false, 1, PHP_INT_MAX, 'Work card'),
            'bill'                 => $in->str('supplier_bill_no', false, 60),
            'same_bill'            => $in->bool('confirm_duplicate', false),
            'supplier_bill_date'   => $in->date('supplier_bill_date', false, 'Supplier bill date'),
            'due_days'             => $in->int('due_days', false, 0, 3650, 'Due days'),
            'dc_no'                => $in->str('dc_no', false, 40, 'DC no.'),
            'dc_date'              => $in->date('dc_date', false, 'DC date'),
            'remarks'              => $in->str('remarks', false, 2000),
            'set_sale_prices'      => $hasSetPrices ? $in->bool('set_sale_prices', false) : null,
            'default_margin_pct'   => $in->num('default_margin_pct', false, 0, 1000, 'Default margin %'),
            'wholesale_margin_pct' => $in->num('wholesale_margin_pct', false, 0, 1000, 'Wholesale margin %'),
            'season_from'          => $in->date('season_from', false, 'Season discount from'),
            'season_to'            => $in->date('season_to', false, 'Season discount to'),
            'season_discount_pct'  => $in->num('season_discount_pct', false, 0, 100, 'Season discount %'),
            'size_step_pct'        => $in->num('size_step_pct', false, 0, 500, 'Size step %'),
            'transporter'          => $in->str('transporter', false, 120, 'Transporter'),
            'lr_no'                => $in->str('lr_no', false, 40, 'LR number'),
            'lr_date'              => $in->date('lr_date', false, 'LR date'),
            'bundles'              => $in->int('bundles', false, 0, 1000000, 'Bundles'),
            'agent_party_id'       => $agentPartyId,
            'agent_pct'            => $in->num('agent_pct', false, 0, 100, 'Agent %'),
            'cash_discount_days'   => $in->int('cash_discount_days', false, 0, 365, 'Cash discount days'),
            'cash_discount_pct'    => $in->num('cash_discount_pct', false, 0, 100, 'Cash discount %'),
        ];
    }

    /** Lines of a receipt; a PO receipt names `po_line_id`, a direct one the item, rate and tax. */
    private function readReceiptLines(Input $in, bool $direct, ?int $supplierId = null): array
    {
        $lines = [];
        foreach ($in->rows('lines', true, 200, 'received line') as $i => $r) {
            $li = new Input($r);
            $received = $li->num('qty_received', false, 0, 99999999, 'Qty received') ?? ($direct ? $li->num('qty', false, 0, 99999999, 'Qty') : null);
            // Counted in packs (brief v2 I4): the units per pack come from the line, the PO line or the supplier's vendor item.
            $packs = $li->num('packs', false, 0.001, 99999999, 'Packs');
            $packQty = $li->num('pack_qty', false, 0.001, 100000, 'Units per pack');
            if ($packs !== null) {
                if ($packQty === null && !$direct && !empty($r['po_line_id'])) {
                    $pl = Database::fetch('SELECT pl.pack_qty, pl.variant_id, po.supplier_id FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id WHERE pl.id = ?', [(int)$r['po_line_id']]);
                    $packQty = $pl ? ($pl['pack_qty'] !== null ? (float)$pl['pack_qty'] : (Database::value('SELECT pack_qty FROM vendor_items WHERE supplier_id = ? AND variant_id = ?', [(int)$pl['supplier_id'], (int)$pl['variant_id']]) ?: null)) : null;
                } elseif ($packQty === null && $direct && $supplierId && !empty($r['variant_id'])) {
                    $packQty = Database::value('SELECT pack_qty FROM vendor_items WHERE supplier_id = ? AND variant_id = ?', [$supplierId, (int)$r['variant_id']]) ?: null;
                }
                if (!$packQty) {
                    $li->fail('pack_qty', 'Enter the units in one pack');
                } else {
                    $packQty = (float)$packQty;
                    $calc = round($packs * $packQty, 3);
                    if ($received !== null && abs($received - $calc) > 0.0005) $li->fail('qty_received', sprintf('%s packs × %s = %s, not %s', Stock::fmt($packs), Stock::fmt($packQty), Stock::fmt($calc), Stock::fmt($received)));
                    $received = $calc;
                }
            }
            if ($received === null) $li->fail($direct ? 'qty' : 'qty_received', 'Qty received is required');
            $qc = $li->enum('qc_status', ['pending', 'passed', 'failed', 'partial'], false, 'passed');
            $rejected = $li->num('qty_rejected', false, 0) ?? 0.0;
            $accepted = $li->has('qty_accepted') ? ($li->num('qty_accepted', false, 0) ?? 0.0) : ($qc === 'failed' ? 0.0 : max(0.0, round((float)$received - $rejected, 3)));
            if (!$li->has('qty_rejected') && !$li->has('qty_accepted') && $qc === 'failed') $rejected = (float)$received;
            $line = [
                'lot_no'        => (string)($li->str('lot_no', false, 40) ?? ''),
                'qty_received'  => $received,
                'qty_accepted'  => $accepted,
                'qty_rejected'  => $rejected,
                'actual_metres' => $li->num('actual_metres', false, 0),
                'qc_status'     => $qc,
                'rolls'         => [],
                // The supplier's bill (brief v2 I3): billed − received is a shortage (or an excess) that waits for the supplier.
                'qty_billed'    => $li->num('qty_billed', false, 0, 99999999, 'Qty on the bill'),
                'packs'         => $packs,
                'pack_qty'      => $packs !== null ? $packQty : null,
                // Meeting 3 M1 + N1: retail & wholesale pricing, MRP and optional design no.
                'margin_pct'     => $li->num('margin_pct', false, -99.99, 1000, 'Margin %'),
                'sale_rate'      => $li->money('sale_rate', false, false, 9999999.99, 'Selling price'),
                'wholesale_rate' => $li->money('wholesale_rate', false, false, 9999999.99, 'Wholesale price'),
                'mrp'            => $li->money('mrp', false, false, 9999999.99, 'MRP'),
                'design_no'      => $li->str('design_no', false, 40, 'Design no.'),
            ];
            if ($direct) {
                $line['variant_id'] = $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
                $grossRate = $li->money('rate', true, true, 9999999.99, 'Unit rate');
                $discPct = $li->num('discount_pct', false, 0, 100, 'Discount %');
                $line['discount_pct'] = $discPct !== null ? round($discPct, 2) : null;
                $line['rate'] = ($discPct !== null && $discPct > 0) ? PurchaseRates::net($grossRate, $discPct) : $grossRate;
                $line['tax_rate'] = $li->num('tax_rate', false, 0, 28, 'GST %') ?? 0.0;
            } else {
                $line['po_line_id'] = $li->int('po_line_id', true, 1, PHP_INT_MAX, 'PO line');
            }
            foreach ($li->rows('rolls', false, 300, 'roll') as $j => $rr) {
                $ri = new Input($rr);
                $roll = [
                    'metres'       => $ri->num('metres', true, 0.01, 100000, 'Roll metres'),
                    'supplier_lot' => $ri->str('supplier_lot', false, 60, 'Mill lot'),
                    'width_in'     => $ri->num('width_in', false, 1, 400, 'Width'),
                    'shade'        => $ri->str('shade', false, 40, 'Shade'),
                ];
                $li->absorb($ri, "rolls.$j");
                if ($roll['metres']) $line['rolls'][] = $roll;
            }
            $in->absorb($li, "lines.$i");
            if ($line['qty_received'] !== null && $line['qty_received'] > 0) $lines[] = $line;
        }
        return $lines;
    }

    /**
     * Post a receipt in the caller's transaction: header, lines (with fabric rolls), stock and the PO line
     * quantities. Each resolved line carries variant_id, rate (net), tax_rate and `po_line` (a PO line row or null).
     *
     * @return array{id:int, grn_no:string}
     */
    private static function postReceipt(Request $request, ?array $po, int $supplierId, array $head, array $lines): array
    {
        $loc = (int)$head['location_id'];
        $location = Stock::location($loc);
        if (!$location['tracks_stock'] || !$location['is_active']) throw AppException::businessRule('Choose an active stock location to receive into.');
        $card = $location['type'] === 'unit' ? UnitPurchaseReceipt::lockCard($head['work_order_id'], $loc) : null;
        if (!$card && $head['work_order_id'] !== null) throw AppException::validation(['work_order_id' => 'Choose a receiving unit for this work card.']);
        if ($card) {
            UnitPurchaseReceipt::requireSupplierDoc($loc, $head);
            UnitPurchaseReceipt::lockReservedStock($card);
        }
        $uid = (int)$request->user['user_id'];
        $anyPending = false;
        foreach ($lines as $l) if ($l['qc_status'] === 'pending') $anyPending = true;
        $overPct = max(0.0, Settings::num('grn_over_receipt_pct', 0));

        $vids = array_values(array_unique(array_map(fn($l) => (int)$l['variant_id'], $lines)));
        $itemDefaults = [];
        if ($vids) {
            $ph = Database::placeholders($vids);
            foreach (Database::fetchAll("SELECT v.id AS vid, i.default_margin_pct FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id IN ($ph)", $vids) as $row) {
                if ($row['default_margin_pct'] !== null) {
                    $itemDefaults[(int)$row['vid']] = round((float)$row['default_margin_pct'], 2);
                }
            }
        }

        $canPrice = Permission::can($request->user, 'prices.manage');
        $canOffer = Permission::can($request->user, 'offers.manage') || $canPrice;
        $settingVal = Settings::get('purchase_default_margin_pct');
        $settingMargin = ($settingVal !== null && is_numeric($settingVal)) ? round((float)$settingVal, 2) : null;
        $anyLinePricing = false;
        foreach ($lines as $l) {
            if (($l['margin_pct'] ?? null) !== null || ($l['sale_rate'] ?? null) !== null || ($l['wholesale_rate'] ?? null) !== null || ($l['mrp'] ?? null) !== null) {
                $anyLinePricing = true;
                break;
            }
        }
        $explicitSet = $head['set_sale_prices'];
        $wantPrices = $canPrice && (
            $explicitSet === true
            || ($explicitSet === null && ($head['default_margin_pct'] !== null || $head['wholesale_margin_pct'] !== null || $settingMargin !== null || $anyLinePricing || !empty($itemDefaults)))
        );
        $headerMargin = $wantPrices ? ($head['default_margin_pct'] ?? $settingMargin) : null;
        $wholesaleHeaderMargin = $wantPrices && $head['wholesale_margin_pct'] !== null ? round((float)$head['wholesale_margin_pct'], 2) : null;

        if ($head['season_from'] !== null && $head['season_to'] !== null && $head['season_to'] < $head['season_from']) {
            throw AppException::validation(['season_to' => 'Season discount end date cannot be before start date']);
        }

        // The same invoice typed by two people would put the goods in stock twice.
        if ($head['bill'] !== null && !$head['same_bill']) {
            $before = Database::fetch("SELECT grn_no, receipt_date FROM goods_receipts WHERE supplier_id = ? AND supplier_bill_no = ? AND status <> 'cancelled' AND receipt_date >= ? ORDER BY id DESC LIMIT 1",
                [$supplierId, $head['bill'], date('Y-m-d', strtotime($head['receipt_date'] . ' -300 days'))]);
            if ($before) throw new AppException("Invoice {$head['bill']} of this supplier was already received on {$before['grn_no']} (" . date('d M Y', strtotime($before['receipt_date'])) . '). Receive goods on it again?', 409, 'duplicate_warning', ['grn_no' => $before['grn_no']]);
        }
        $grnNo = Sequence::next('goods_receipt');
        $grnId = Database::insert('goods_receipts', [
            'grn_no' => $grnNo, 'po_id' => $po ? (int)$po['id'] : null, 'supplier_id' => $supplierId, 'location_id' => $loc,
            'work_order_id' => $card ? (int)$card['id'] : null,
            'receipt_date' => $head['receipt_date'], 'supplier_bill_no' => $head['bill'],
            'supplier_bill_date' => $head['supplier_bill_date'], 'due_days' => $head['due_days'],
            'dc_no' => $head['dc_no'], 'dc_date' => $head['dc_date'],
            'status' => $anyPending ? 'pending_qc' : 'accepted',
            'remarks' => $head['remarks'], 'created_by' => $uid,
            'set_sale_prices' => $wantPrices ? 1 : 0, 'default_margin_pct' => $headerMargin,
            'wholesale_margin_pct' => $head['wholesale_margin_pct'],
            'season_from' => $head['season_from'], 'season_to' => $head['season_to'],
            'season_discount_pct' => $head['season_discount_pct'],
            'size_step_pct' => $head['size_step_pct'],
            'transporter' => $head['transporter'], 'lr_no' => $head['lr_no'], 'lr_date' => $head['lr_date'], 'bundles' => $head['bundles'],
            'agent_party_id' => $head['agent_party_id'], 'agent_pct' => $head['agent_pct'],
            'cash_discount_days' => $head['cash_discount_days'], 'cash_discount_pct' => $head['cash_discount_pct'],
        ]);
        $hasWsPrev = $wantPrices && self::hasWholesalePrevCols();
        foreach ($lines as $idx => $l) {
            // Re-read: an earlier line of this receipt may have moved the same PO line's quantities.
            $pl = $l['po_line'] ? Database::fetch('SELECT * FROM purchase_order_lines WHERE id = ?', [(int)$l['po_line']['id']]) : null;
            $vid = (int)$l['variant_id'];
            $variant = Stock::variant($vid);
            if ($card) UnitPurchaseReceipt::checkMaterial($card, $variant, $pl, $idx);
            if ($l['qc_status'] === 'pending') {
                $l['qty_accepted'] = 0.0;
                $l['qty_rejected'] = 0.0;
            } elseif (round($l['qty_accepted'] + $l['qty_rejected'], 3) !== round($l['qty_received'], 3)) {
                $msg = $variant['label'] . ': accepted + rejected must equal the quantity received';
                throw AppException::validation(['lines' => $msg, "lines.$idx.qty_received" => $msg]);
            }
            if ($pl) {
                // Over-receipt: what came in (or waits for QC) may not pass the ordered quantity + the allowed percentage.
                $incoming = $l['qc_status'] === 'pending' ? (float)$l['qty_received'] : (float)$l['qty_accepted'];
                $pendingAlready = self::pendingQc((int)$pl['id']);
                $balance = self::stillDue($pl, $pendingAlready);
                $room = (float)$pl['qty'] * (1 + $overPct / 100) - (float)$pl['received_qty'] - $pendingAlready;
                if ($incoming > $room + 0.0005) {
                    $msg = sprintf('%s: only %s %s is still to come on the PO%s. You cannot receive %s.', $variant['label'], Stock::fmt($balance), $variant['uom'],
                        $overPct > 0 ? sprintf(' (up to %s %% extra is allowed)', rtrim(rtrim(number_format($overPct, 2), '0'), '.')) : '', Stock::fmt($incoming));
                    throw AppException::validation(['lines' => $msg, "lines.$idx.qty_received" => $msg]);
                }
                if ($incoming > $balance + 0.0005 && trim((string)($head['remarks'] ?? '')) === '') {
                    throw AppException::validation(['remarks' => 'Enter a remark explaining why more than the PO balance is being accepted']);
                }
            }
            $ctx = ['variant_id' => $vid, 'rate' => (float)$l['rate'], 'tax_rate' => (float)$l['tax_rate'], 'po_line_id' => $pl ? (int)$pl['id'] : null];
            $pricing = $wantPrices
                ? self::applyReceiptLinePricing($request, $grnNo, (string)$head['receipt_date'], $variant, (float)$l['rate'], $headerMargin, $itemDefaults[$vid] ?? null, $wholesaleHeaderMargin, $l, $uid, $hasWsPrev)
                : ['margin_pct' => null, 'sale_rate' => null, 'mrp' => null, 'price_rule_id' => null, 'prev_price_rule_id' => null, 'prev_rule_valid_to' => null, 'wholesale_rate' => null, 'wholesale_rule_id' => null];
            $lineExtras = [
                'discount_pct' => $l['discount_pct'] ?? null,
                'design_no'    => $l['design_no'] ?? null,
            ];
            $firstLine = null;
            if ($l['rolls']) {
                $firstLine = self::receiveRolls($request, $grnId, $loc, $ctx, $variant, $l, $pricing + $lineExtras, $idx, $card ? 'preparation' : 'on_hand');
            } else {
                $glId = Database::insert('goods_receipt_lines', [
                    'grn_id' => $grnId, 'po_line_id' => $ctx['po_line_id'], 'variant_id' => $vid, 'lot_no' => $l['lot_no'],
                    'qty_received' => $l['qty_received'], 'qty_accepted' => $l['qty_accepted'], 'qty_rejected' => $l['qty_rejected'],
                    'actual_metres' => $l['actual_metres'], 'qc_status' => $l['qc_status'], 'rate' => $ctx['rate'], 'tax_rate' => $ctx['tax_rate'],
                    'qty_billed' => $l['qty_billed'] ?? null, 'packs' => $l['packs'] ?? null, 'pack_qty' => $l['pack_qty'] ?? null,
                ] + $lineExtras + $pricing);
                $firstLine = $glId;
                if ($l['qc_status'] === 'pending') {
                    Stock::move($vid, $loc, $l['lot_no'], $l['qty_received'], 'grn_rejected', 'goods_receipt', $grnId, $glId, $uid, 'quarantine', 'Awaiting QC', $ctx['rate']);
                } else {
                    // Goods that need our label first wait in preparation, not on the shelf (brief v2 I5).
                    if ($l['qty_accepted'] > 0) Stock::move($vid, $loc, $l['lot_no'], $l['qty_accepted'], 'grn_receipt', 'goods_receipt', $grnId, $glId, $uid, $card ? 'preparation' : self::acceptBucket($vid), null, $ctx['rate']);
                    if ($l['qty_rejected'] > 0) Stock::move($vid, $loc, $l['lot_no'], $l['qty_rejected'], 'grn_rejected', 'goods_receipt', $grnId, $glId, $uid, 'quarantine', 'Rejected at receipt');
                }
            }
            if (($l['qty_billed'] ?? null) !== null) {
                $diff = round((float)$l['qty_billed'] - (float)$l['qty_received'], 3);
                if (abs($diff) > 0.0005) {
                    Database::insert('receipt_differences', [
                        'grn_id' => $grnId, 'grn_line_id' => $firstLine, 'supplier_id' => $supplierId, 'location_id' => $loc, 'variant_id' => $vid,
                        'kind' => $diff > 0 ? 'shortage' : ((float)$l['qty_billed'] <= 0 ? 'wrong_item' : 'excess'), 'qty' => abs($diff), 'rate' => $ctx['rate'], 'created_by' => $uid,
                    ]);
                }
            }
            if ($pl) {
                Database::execute('UPDATE purchase_order_lines SET received_qty = received_qty + ?, rejected_qty = rejected_qty + ? WHERE id = ?', [$l['qty_accepted'], $l['qty_rejected'], (int)$pl['id']]);
                // Fabric and trims bought for a school production plan are held for that plan as they come in.
                if (!$card && $pl['plan_fabric_id'] !== null) ProductionPlans::onFabricReceived((int)$pl['plan_fabric_id'], $loc, (float)$l['qty_accepted']);
                elseif (!$card && ($pl['plan_id'] ?? null) !== null) ProductionPlans::onTrimReceived((int)$pl['plan_id'], (int)$pl['variant_id'], $loc, (float)$l['qty_accepted']);
            }
        }

        $seasonPct = $head['season_discount_pct'] !== null ? round((float)$head['season_discount_pct'], 2) : null;
        if ($canOffer && $seasonPct !== null && $seasonPct > 0) {
            self::createReceiptSeasonPromo($request, $grnId, $grnNo, $head, $location, $lines, $seasonPct, $uid);
        }
        // Like SSRETAIL's purchase entry: a "barcode for every piece" item gets its piece codes as it is posted
        // (at the price just set); pieces still in QC get theirs when QC passes.
        if ($card) {
            $accepted = Database::fetchAll('SELECT gl.id, gl.variant_id, gl.lot_no, gl.qty_accepted, gl.rate, gl.tax_rate, i.item_type FROM goods_receipt_lines gl
                JOIN item_variants v ON v.id = gl.variant_id JOIN items i ON i.id = v.item_id
                WHERE gl.grn_id = ? AND gl.qty_accepted > 0 ORDER BY gl.id', [$grnId]);
            $grnRow = [
                'id' => $grnId, 'grn_no' => $grnNo, 'supplier_id' => $supplierId, 'receipt_date' => $head['receipt_date'],
                'supplier_bill_no' => $head['bill'], 'supplier_bill_date' => $head['supplier_bill_date'],
                'dc_no' => $head['dc_no'], 'dc_date' => $head['dc_date'],
            ];
            UnitPurchaseReceipt::issue($request, $card, $grnRow, $head['receipt_date'], $accepted);
        } else {
            self::pieceCodes($request, $grnId);
        }

        return ['id' => $grnId, 'grn_no' => $grnNo];
    }

    /** Make the piece codes of a receipt's accepted "barcode for every piece" lines that have none yet. */
    private static function pieceCodes(Request $request, int $grnId): void
    {
        $flagged = Database::value(
            "SELECT 1 FROM goods_receipt_lines gl JOIN item_variants v ON v.id = gl.variant_id JOIN items i ON i.id = v.item_id
              WHERE gl.grn_id = ? AND i.barcode_per_piece = 1 AND i.item_type <> 'fabric' AND gl.qty_accepted > 0 LIMIT 1", [$grnId]);
        if ($flagged) PieceBarcodes::generateFromGrn($request, $grnId);
    }

    private static function hasWholesalePrevCols(): bool
    {
        return (bool)Database::fetch("SHOW COLUMNS FROM goods_receipt_lines LIKE 'prev_wholesale_rule_id'");
    }

    /** Create an active season discount promotion covering this receipt's non-rejected variants. */
    private static function createReceiptSeasonPromo(
        Request $request,
        int $grnId,
        string $grnNo,
        array $head,
        array $location,
        array $lines,
        float $seasonPct,
        int $uid
    ): void {
        $startsOn = $head['season_from'] ?? (string)$head['receipt_date'];
        $endsOn = $head['season_to'];
        $promoVariantIds = [];
        foreach ($lines as $l) {
            if (($l['qc_status'] ?? 'passed') !== 'failed') {
                $promoVariantIds[(int)$l['variant_id']] = true;
            }
        }
        if (!$promoVariantIds) {
            foreach ($lines as $l) {
                $promoVariantIds[(int)$l['variant_id']] = true;
            }
        }
        if (!$promoVariantIds) return;
        $promoCode = Sequence::next('promotion');
        $promoName = mb_substr('Season ' . $grnNo, 0, 120);
        $locIds = !empty($location['pos_enabled']) ? (string)(int)$location['id'] : null;
        $promoId = Database::insert('promotions', [
            'code'         => $promoCode,
            'name'         => $promoName,
            'type'         => 'percent',
            'buy_qty'      => 1,
            'get_qty'      => 0,
            'percent'      => $seasonPct,
            'channels'     => 'retail,stall',
            'location_ids' => $locIds,
            'starts_on'    => $startsOn,
            'ends_on'      => $endsOn,
            'priority'     => 100,
            'stackable'    => 0,
            'combines'     => 0,
            'status'       => 'active',
            'notes'        => 'From goods receipt ' . $grnNo,
            'created_by'   => $uid,
        ]);
        foreach (array_keys($promoVariantIds) as $pvid) {
            Database::insert('promotion_items', [
                'promotion_id' => $promoId,
                'role'         => 'buy',
                'item_id'      => null,
                'variant_id'   => $pvid,
                'category'     => null,
            ]);
        }
        Database::insert('promotion_events', [
            'promotion_id' => $promoId,
            'event'        => 'created',
            'detail'       => json_encode(['name' => $promoName, 'type' => 'percent', 'grn_id' => $grnId, 'grn_no' => $grnNo], JSON_UNESCAPED_UNICODE),
            'user_id'      => $uid,
        ]);
        Database::insert('promotion_events', [
            'promotion_id' => $promoId,
            'event'        => 'activated',
            'detail'       => json_encode(['reason' => 'Posted from ' . $grnNo], JSON_UNESCAPED_UNICODE),
            'user_id'      => $uid,
        ]);
        Database::execute('UPDATE goods_receipts SET season_promotion_id = ? WHERE id = ?', [$promoId, $grnId]);
        Audit::log($request, 'promotion_created', 'promotions', $promoId, null, [
            'code' => $promoCode, 'name' => $promoName, 'type' => 'percent', 'percent' => $seasonPct, 'grn_id' => $grnId,
        ]);
    }

    /** Create a GRN retail or b2b price rule and close any earlier active GRN rule in that channel. */
    private static function upsertReceiptPriceRule(
        Request $request,
        string $grnNo,
        string $receiptDate,
        array $variant,
        string $channel,
        float $rate,
        int $uid
    ): array {
        $vid = (int)$variant['id'];
        $lineCol = $channel === 'b2b' ? 'wholesale_rule_id' : 'price_rule_id';
        $ruleName = mb_substr($channel === 'b2b' ? ('From ' . $grnNo . ' (wholesale)') : ('From ' . $grnNo), 0, 120);
        $current = Pricing::resolve($vid, $channel, null, null, 1, $receiptDate);
        if ($current !== null && abs((float)$current['rate'] - $rate) < 0.005) {
            return ['rule_id' => null, 'prev_id' => null, 'prev_to' => null];
        }
        $prevRules = Database::fetchAll(
            "SELECT pr.id, pr.valid_to
               FROM price_rules pr
              WHERE pr.variant_id = ?
                AND pr.channel IN (?, 'all')
                AND pr.school_id IS NULL
                AND pr.party_id IS NULL
                AND pr.is_active = 1
                AND (pr.valid_to IS NULL OR pr.valid_to >= ?)
                AND EXISTS (SELECT 1 FROM goods_receipt_lines gl WHERE gl.$lineCol = pr.id)
              ORDER BY pr.id DESC
              FOR UPDATE",
            [$vid, $channel, $receiptDate]
        );
        $prevRuleId = null;
        $prevValidTo = null;
        if ($prevRules) {
            $dayBefore = (new DateTimeImmutable($receiptDate))->modify('-1 day')->format('Y-m-d');
            $prevRuleId = (int)$prevRules[0]['id'];
            $prevValidTo = $prevRules[0]['valid_to'];
            foreach ($prevRules as $pr) {
                Database::execute('UPDATE price_rules SET valid_to = ?, version = version + 1 WHERE id = ?', [$dayBefore, (int)$pr['id']]);
            }
        }
        $ruleId = Database::insert('price_rules', [
            'name'         => $ruleName,
            'item_id'      => (int)$variant['item_id'],
            'variant_id'   => $vid,
            'channel'      => $channel,
            'school_id'    => null,
            'party_id'     => null,
            'rate'         => $rate,
            'min_qty'      => 0,
            'discount_cap' => null,
            'valid_from'   => $receiptDate,
            'valid_to'     => null,
            'tax_included' => 1,
            'priority'     => 100,
            'is_active'    => 1,
            'approved_by'  => $uid,
        ]);
        Audit::log($request, 'price_rule_created', 'price_rules', $ruleId, null, [
            'name' => $ruleName, 'item_id' => (int)$variant['item_id'], 'variant_id' => $vid,
            'channel' => $channel, 'rate' => $rate, 'grn_no' => $grnNo,
        ]);
        return ['rule_id' => $ruleId, 'prev_id' => $prevRuleId, 'prev_to' => $prevValidTo];
    }

    /** Apply optional line margin/selling price, wholesale price and MRP, updating shop & b2b price rules (requires prices.manage). */
    private static function applyReceiptLinePricing(
        Request $request,
        string $grnNo,
        string $receiptDate,
        array $variant,
        float $cost,
        ?float $headerMargin,
        ?float $itemDefaultMargin,
        ?float $wholesaleHeaderMargin,
        array $l,
        int $uid,
        bool $hasWsPrev = false
    ): array {
        $vid = (int)$variant['id'];
        $marginPct = $l['margin_pct'] ?? null;
        $saleRate = $l['sale_rate'] ?? null;
        $wholesaleRate = $l['wholesale_rate'] ?? null;
        $mrp = $l['mrp'] ?? null;

        if ($saleRate !== null) {
            $saleRate = round((float)$saleRate, 2);
            if ($marginPct === null && $cost > 0) {
                $marginPct = round(($saleRate / $cost - 1) * 100, 2);
            }
        } elseif ($marginPct !== null) {
            $marginPct = round((float)$marginPct, 2);
            $saleRate = $cost > 0 ? (float)round($cost * (1 + $marginPct / 100), 0) : null;
        } elseif ($itemDefaultMargin !== null) {
            $marginPct = round($itemDefaultMargin, 2);
            $saleRate = $cost > 0 ? (float)round($cost * (1 + $marginPct / 100), 0) : null;
        } elseif ($headerMargin !== null) {
            $marginPct = round($headerMargin, 2);
            $saleRate = $cost > 0 ? (float)round($cost * (1 + $marginPct / 100), 0) : null;
        }

        if ($wholesaleRate !== null) {
            $wholesaleRate = round((float)$wholesaleRate, 2);
        } elseif ($wholesaleHeaderMargin !== null && $cost > 0) {
            $wholesaleRate = (float)round($cost * (1 + round($wholesaleHeaderMargin, 2) / 100), 0);
        }

        if ($mrp !== null && $saleRate !== null && (float)$mrp < $saleRate - 0.004) {
            throw AppException::validation(['lines' => $variant['label'] . ': MRP cannot be less than selling price']);
        }

        $qcSt = (string)($l['qc_status'] ?? 'passed');
        $retail = ['rule_id' => null, 'prev_id' => null, 'prev_to' => null];
        $wholesale = ['rule_id' => null, 'prev_id' => null, 'prev_to' => null];
        // GA2-10: activate MRP and selling price rules only after QC accepts goods (not while pending or failed).
        if (!in_array($qcSt, ['failed', 'pending'], true)) {
            if ($mrp !== null) {
                Database::execute('UPDATE item_variants SET mrp = ?, version = version + 1 WHERE id = ?', [(float)$mrp, $vid]);
            }
            if ($saleRate !== null && $saleRate > 0) {
                $retail = self::upsertReceiptPriceRule($request, $grnNo, $receiptDate, $variant, 'retail', $saleRate, $uid);
            }
            if ($wholesaleRate !== null && $wholesaleRate > 0) {
                $wholesale = self::upsertReceiptPriceRule($request, $grnNo, $receiptDate, $variant, 'b2b', $wholesaleRate, $uid);
            }
        }

        $out = [
            'margin_pct'         => $marginPct,
            'sale_rate'          => $saleRate,
            'mrp'                => $mrp !== null ? round((float)$mrp, 2) : null,
            'price_rule_id'      => $retail['rule_id'],
            'prev_price_rule_id' => $retail['prev_id'],
            'prev_rule_valid_to' => $retail['prev_to'],
            'wholesale_rate'     => $wholesaleRate,
            'wholesale_rule_id'  => $wholesale['rule_id'],
        ];
        if ($hasWsPrev) {
            $out['prev_wholesale_rule_id'] = $wholesale['prev_id'];
            $out['prev_wholesale_rule_valid_to'] = $wholesale['prev_to'];
        }
        return $out;
    }

    /** End price rules (retail + wholesale) made by a cancelled receipt and restore any earlier receipt rules they closed. */
    private static function revertReceiptPricing(Request $request, int $grnId, string $reason): void
    {
        $hasWsPrev = self::hasWholesalePrevCols();
        $wsPrevSelect = $hasWsPrev ? ', prev_wholesale_rule_id, prev_wholesale_rule_valid_to' : '';
        $rows = Database::fetchAll(
            "SELECT id, variant_id, price_rule_id, prev_price_rule_id, prev_rule_valid_to, wholesale_rule_id{$wsPrevSelect}
               FROM goods_receipt_lines
              WHERE grn_id = ? AND (price_rule_id IS NOT NULL OR wholesale_rule_id IS NOT NULL)
              ORDER BY id",
            [$grnId]
        );
        $grnDate = Database::value('SELECT receipt_date FROM goods_receipts WHERE id = ?', [$grnId]);
        $dayBefore = $grnDate ? (new DateTimeImmutable((string)$grnDate))->modify('-1 day')->format('Y-m-d') : null;
        $done = [];
        foreach ($rows as $row) {
            self::revertChannelRule($request, $grnId, $reason, $row, 'price_rule_id', 'prev_price_rule_id', 'prev_rule_valid_to', $dayBefore, $done);
            if ($row['wholesale_rule_id'] !== null) {
                if ($hasWsPrev) {
                    self::revertChannelRule($request, $grnId, $reason, $row, 'wholesale_rule_id', 'prev_wholesale_rule_id', 'prev_wholesale_rule_valid_to', $dayBefore, $done);
                } else {
                    $wrid = (int)$row['wholesale_rule_id'];
                    if (!isset($done['wholesale_rule_id:' . $wrid])) {
                        $done['wholesale_rule_id:' . $wrid] = true;
                        $rule = Database::fetch('SELECT id, is_active FROM price_rules WHERE id = ? FOR UPDATE', [$wrid]);
                        if ($rule && (int)$rule['is_active']) {
                            Database::execute('UPDATE price_rules SET is_active = 0, version = version + 1 WHERE id = ?', [$wrid]);
                            Audit::log($request, 'price_rule_cancelled', 'price_rules', $wrid, ['is_active' => 1], [
                                'is_active' => 0, 'grn_id' => $grnId, 'reason' => $reason,
                            ]);
                        }
                        if ($dayBefore !== null) {
                            $later = Database::fetch(
                                'SELECT gl.id FROM goods_receipt_lines gl JOIN price_rules pr ON pr.id = gl.wholesale_rule_id
                                  WHERE gl.variant_id = ? AND gl.wholesale_rule_id > ? AND pr.is_active = 1 LIMIT 1',
                                [(int)$row['variant_id'], $wrid]
                            );
                            if (!$later) {
                                $prev = Database::fetch(
                                    'SELECT gl.wholesale_rule_id FROM goods_receipt_lines gl JOIN price_rules pr ON pr.id = gl.wholesale_rule_id
                                      WHERE gl.variant_id = ? AND gl.wholesale_rule_id < ? AND pr.is_active = 1 AND pr.valid_to = ?
                                      ORDER BY gl.wholesale_rule_id DESC LIMIT 1 FOR UPDATE',
                                    [(int)$row['variant_id'], $wrid, $dayBefore]
                                );
                                if ($prev) {
                                    Database::execute('UPDATE price_rules SET valid_to = NULL, version = version + 1 WHERE id = ? AND is_active = 1', [(int)$prev['wholesale_rule_id']]);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private static function revertChannelRule(
        Request $request,
        int $grnId,
        string $reason,
        array $row,
        string $ruleCol,
        string $prevCol,
        string $prevToCol,
        ?string $dayBefore,
        array &$done
    ): void {
        if ($row[$ruleCol] === null) return;
        $rid = (int)$row[$ruleCol];
        $key = $ruleCol . ':' . $rid;
        if (isset($done[$key])) return;
        $done[$key] = true;
        $rule = Database::fetch('SELECT id, is_active FROM price_rules WHERE id = ? FOR UPDATE', [$rid]);
        if ($rule && (int)$rule['is_active']) {
            Database::execute('UPDATE price_rules SET is_active = 0, version = version + 1 WHERE id = ?', [$rid]);
            Audit::log($request, 'price_rule_cancelled', 'price_rules', $rid, ['is_active' => 1], [
                'is_active' => 0, 'grn_id' => $grnId, 'reason' => $reason,
            ]);
        }
        if ($row[$prevCol] !== null) {
            $prevId = (int)$row[$prevCol];
            $later = Database::fetch(
                "SELECT gl.id FROM goods_receipt_lines gl JOIN price_rules pr ON pr.id = gl.$ruleCol
                  WHERE gl.$prevCol = ? AND pr.is_active = 1 LIMIT 1",
                [$rid]
            );
            if ($later) {
                Database::execute(
                    "UPDATE goods_receipt_lines SET $prevCol = ?, $prevToCol = ? WHERE id = ?",
                    [$prevId, $row[$prevToCol], (int)$later['id']]
                );
            } else {
                Database::execute(
                    'UPDATE price_rules SET valid_to = ?, version = version + 1 WHERE id = ? AND is_active = 1',
                    [$row[$prevToCol], $prevId]
                );
            }
        }
    }

    /** One receipt line, one lot and one fabric_rolls row per roll; the rejected metres as a line of their own. */
    private static function receiveRolls(Request $request, int $grnId, int $loc, array $ctx, array $variant, array $l, array $pricing, int $lineIndex, string $acceptedBucket): int
    {
        $first = 0;
        if ($variant['item_type'] !== 'fabric') {
            $msg = $variant['label'] . ' is not fabric, so it has no rolls';
            throw AppException::validation(['lines' => $msg, "lines.$lineIndex.rolls" => $msg]);
        }
        $pending = $l['qc_status'] === 'pending';
        $good = $pending ? (float)$l['qty_received'] : (float)$l['qty_accepted'];
        $rollTotal = round(array_sum(array_column($l['rolls'], 'metres')), 3);
        if (abs($rollTotal - round($good, 3)) > 0.0005) {
            $msg = sprintf('%s: the rolls add up to %s m but %s m %s', $variant['label'], Stock::fmt($rollTotal), Stock::fmt($good), $pending ? 'were received' : 'are accepted');
            throw AppException::validation(['lines' => $msg, "lines.$lineIndex.rolls" => $msg]);
        }
        $uid = (int)$request->user['user_id'];
        $vid = $ctx['variant_id'];
        $linePricing = [
            'margin_pct'     => $pricing['margin_pct'] ?? null,
            'sale_rate'      => $pricing['sale_rate'] ?? null,
            'mrp'            => $pricing['mrp'] ?? null,
            'wholesale_rate' => $pricing['wholesale_rate'] ?? null,
            'discount_pct'   => $pricing['discount_pct'] ?? null,
            'design_no'      => $pricing['design_no'] ?? null,
        ];
        foreach ($l['rolls'] as $r) {
            $rollNo = Sequence::next('fabric_roll');
            $ruleLink = [];
            if (!$first) {
                $ruleLink = [
                    'price_rule_id'      => $pricing['price_rule_id'] ?? null,
                    'prev_price_rule_id' => $pricing['prev_price_rule_id'] ?? null,
                    'prev_rule_valid_to' => $pricing['prev_rule_valid_to'] ?? null,
                    'wholesale_rule_id'  => $pricing['wholesale_rule_id'] ?? null,
                ];
                if (array_key_exists('prev_wholesale_rule_id', $pricing)) {
                    $ruleLink['prev_wholesale_rule_id'] = $pricing['prev_wholesale_rule_id'];
                    $ruleLink['prev_wholesale_rule_valid_to'] = $pricing['prev_wholesale_rule_valid_to'] ?? null;
                }
            }
            $glId = Database::insert('goods_receipt_lines', [
                'grn_id' => $grnId, 'po_line_id' => $ctx['po_line_id'], 'variant_id' => $vid, 'lot_no' => $rollNo,
                'qty_received' => $r['metres'], 'qty_accepted' => $pending ? 0 : $r['metres'], 'qty_rejected' => 0,
                'actual_metres' => $r['metres'], 'qc_status' => $l['qc_status'], 'rate' => $ctx['rate'], 'tax_rate' => $ctx['tax_rate'],
            ] + $linePricing + $ruleLink);
            $first = $first ?: $glId;
            Database::insert('fabric_rolls', [
                'roll_no' => $rollNo, 'barcode' => $rollNo, 'variant_id' => $vid, 'lot_no' => $rollNo, 'supplier_lot' => $r['supplier_lot'],
                'grn_id' => $grnId, 'grn_line_id' => $glId, 'home_location_id' => $loc, 'metres_received' => $r['metres'],
                'width_in' => $r['width_in'], 'shade' => $r['shade'], 'created_by' => $uid,
            ]);
            Stock::move($vid, $loc, $rollNo, $r['metres'], $pending ? 'grn_rejected' : 'grn_receipt', 'goods_receipt', $grnId, $glId, $uid,
                $pending ? 'quarantine' : $acceptedBucket, $pending ? 'Awaiting QC' : null, $ctx['rate']);
        }
        if (!$pending && $l['qty_rejected'] > 0) {
            $glId = Database::insert('goods_receipt_lines', [
                'grn_id' => $grnId, 'po_line_id' => $ctx['po_line_id'], 'variant_id' => $vid, 'lot_no' => $l['lot_no'],
                'qty_received' => $l['qty_rejected'], 'qty_accepted' => 0, 'qty_rejected' => $l['qty_rejected'],
                'actual_metres' => null, 'qc_status' => 'failed', 'rate' => $ctx['rate'], 'tax_rate' => $ctx['tax_rate'],
            ]);
            Stock::move($vid, $loc, $l['lot_no'], $l['qty_rejected'], 'grn_rejected', 'goods_receipt', $grnId, $glId, $uid, 'quarantine', 'Rejected at receipt');
        }
        return $first;
    }

    /** Where accepted goods go: the shelf, or preparation for goods that need our label first (brief v2 I5). */
    public static function acceptBucket(int $variantId): string
    {
        $v = Stock::variant($variantId);
        return (int)Database::value('SELECT needs_labelling FROM items WHERE id = ?', [(int)$v['item_id']]) ? 'preparation' : 'on_hand';
    }

    /**
     * POST /goods-receipts/{id}/qc  { lines: [{ grn_line_id, qty_accepted, qty_rejected, rejection_reason_code?, qc_remarks? }] }
     * Finishes QC on lines received as pending: accepted moves from quarantine to usable stock.
     */
    public function qc(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $rows = $in->rows('lines', true, 200);
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $lines[] = [
                'grn_line_id'           => $li->int('grn_line_id', true, 1),
                'qty_accepted'          => $li->num('qty_accepted', true, 0),
                'qty_rejected'          => $li->num('qty_rejected', false, 0) ?? 0.0,
                'rejection_reason_code' => $li->enum('rejection_reason_code', array_keys(self::QC_REJECTION_REASONS), false, null, 'Rejection reason'),
                'qc_remarks'            => $li->str('qc_remarks', false, 255, 'QC remarks'),
            ];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        Idempotency::run($request, 'goods_receipts.qc', function () use ($request, $id, $lines) {
            $g = Database::fetch('SELECT * FROM goods_receipts WHERE id = ? FOR UPDATE', [$id]);
            if (!$g) throw AppException::notFound('Goods receipt');
            Scope::assert($request, (int)$g['location_id']);
            if ($g['status'] === 'cancelled') throw AppException::invalidState('This goods receipt was cancelled.');
            $card = $g['work_order_id'] !== null ? UnitPurchaseReceipt::lockCard((int)$g['work_order_id'], (int)$g['location_id'], true) : null;
            if ($card) UnitPurchaseReceipt::lockReservedStock($card);
            $uid = (int)$request->user['user_id'];
            $hasWsPrev = self::hasWholesalePrevCols();
            $pricedVariants = [];
            $accepted = [];
            foreach ($lines as $l) {
                $gl = Database::fetch('SELECT * FROM goods_receipt_lines WHERE id = ? AND grn_id = ? FOR UPDATE', [$l['grn_line_id'], $id]);
                if (!$gl) throw AppException::validation(['lines' => 'A line does not belong to this receipt']);
                if ($gl['qc_status'] !== 'pending') throw AppException::invalidState('QC is already done for ' . Stock::variant((int)$gl['variant_id'])['label']);
                if (round($l['qty_accepted'] + $l['qty_rejected'], 3) !== round((float)$gl['qty_received'], 3)) {
                    throw AppException::validation(['lines' => 'Accepted + rejected must equal the ' . Stock::fmt((float)$gl['qty_received']) . ' received']);
                }
                $rejCode = $l['qty_rejected'] > 0 ? ($l['rejection_reason_code'] ?? null) : null;
                $qcNote = $l['qc_remarks'] ?? null;
                if ($l['qty_accepted'] > 0) {
                    Stock::move((int)$gl['variant_id'], (int)$g['location_id'], $gl['lot_no'], -$l['qty_accepted'], 'grn_receipt', 'goods_receipt', $id, (int)$gl['id'], $uid, 'quarantine', 'QC passed');
                    Stock::move((int)$gl['variant_id'], (int)$g['location_id'], $gl['lot_no'], $l['qty_accepted'], 'grn_receipt', 'goods_receipt', $id, (int)$gl['id'], $uid, $card ? 'preparation' : self::acceptBucket((int)$gl['variant_id']), 'QC passed', (float)$gl['rate']);
                    if ($card) $accepted[] = ['qty_accepted' => $l['qty_accepted'], 'item_type' => Stock::variant((int)$gl['variant_id'])['item_type']] + $gl;
                }
                $status = $l['qty_rejected'] <= 0 ? 'passed' : ($l['qty_accepted'] <= 0 ? 'failed' : 'partial');
                $linePatch = [
                    'qty_accepted'          => $l['qty_accepted'],
                    'qty_rejected'          => $l['qty_rejected'],
                    'qc_status'             => $status,
                    'qc_checked_by'         => $uid,
                    'qc_checked_at'         => date('Y-m-d H:i:s'),
                    'rejection_reason_code' => $rejCode,
                    'qc_remarks'            => $qcNote,
                ];
                // GA2-10: activate deferred receipt pricing only once QC accepts > 0.
                $vid = (int)$gl['variant_id'];
                if ($l['qty_accepted'] > 0 && (int)$g['set_sale_prices'] === 1 && !isset($pricedVariants[$vid])) {
                    $variant = Stock::variant($vid);
                    if ($gl['mrp'] !== null) {
                        Database::execute('UPDATE item_variants SET mrp = ?, version = version + 1 WHERE id = ?', [(float)$gl['mrp'], $vid]);
                    }
                    if ($gl['price_rule_id'] === null && $gl['sale_rate'] !== null && (float)$gl['sale_rate'] > 0) {
                        $retail = self::upsertReceiptPriceRule($request, (string)$g['grn_no'], (string)$g['receipt_date'], $variant, 'retail', (float)$gl['sale_rate'], $uid);
                        $linePatch['price_rule_id'] = $retail['rule_id'];
                        $linePatch['prev_price_rule_id'] = $retail['prev_id'];
                        $linePatch['prev_rule_valid_to'] = $retail['prev_to'];
                    }
                    if ($gl['wholesale_rule_id'] === null && $gl['wholesale_rate'] !== null && (float)$gl['wholesale_rate'] > 0) {
                        $ws = self::upsertReceiptPriceRule($request, (string)$g['grn_no'], (string)$g['receipt_date'], $variant, 'b2b', (float)$gl['wholesale_rate'], $uid);
                        $linePatch['wholesale_rule_id'] = $ws['rule_id'];
                        if ($hasWsPrev) {
                            $linePatch['prev_wholesale_rule_id'] = $ws['prev_id'];
                            $linePatch['prev_wholesale_rule_valid_to'] = $ws['prev_to'];
                        }
                    }
                    $pricedVariants[$vid] = true;
                }
                Database::update('goods_receipt_lines', $linePatch, ['id' => (int)$gl['id']]);
                if ($gl['po_line_id'] !== null) {
                    Database::execute('UPDATE purchase_order_lines SET received_qty = received_qty + ?, rejected_qty = rejected_qty + ? WHERE id = ?', [$l['qty_accepted'], $l['qty_rejected'], (int)$gl['po_line_id']]);
                    $plRow = Database::fetch('SELECT plan_fabric_id, plan_id, variant_id FROM purchase_order_lines WHERE id = ?', [(int)$gl['po_line_id']]);
                    if (!$card && $plRow) {
                        if ($plRow['plan_fabric_id'] !== null) ProductionPlans::onFabricReceived((int)$plRow['plan_fabric_id'], (int)$g['location_id'], (float)$l['qty_accepted']);
                        elseif ($plRow['plan_id'] !== null) ProductionPlans::onTrimReceived((int)$plRow['plan_id'], (int)$plRow['variant_id'], (int)$g['location_id'], (float)$l['qty_accepted']);
                    }
                }
            }
            if (!Database::value("SELECT 1 FROM goods_receipt_lines WHERE grn_id = ? AND qc_status = 'pending'", [$id])) {
                Database::execute("UPDATE goods_receipts SET status = 'accepted' WHERE id = ? AND status = 'pending_qc'", [$id]);
            }
            $qcPoLineIds = [];
            foreach ($lines as $l) {
                $pid = Database::value('SELECT po_line_id FROM goods_receipt_lines WHERE id = ?', [$l['grn_line_id']]);
                if ($pid !== null) $qcPoLineIds[] = (int)$pid;
            }
            $linkedReturns = $qcPoLineIds ? self::b2LinkReplacementForGrn($request, $id, (string)$g['grn_no'], array_values(array_unique($qcPoLineIds))) : [];
            if ($g['po_id'] !== null) self::refreshPoStatus((int)$g['po_id']);
            if ($card) {
                UnitPurchaseReceipt::issue($request, $card, $g, date('Y-m-d'), $accepted);
            } else {
                self::pieceCodes($request, $id);
                if (array_sum(array_column($lines, 'qty_accepted')) > 0) {
                    LabelJobController::queueReceiptRemainder($request, $g);
                }
            }
            Audit::log($request, 'grn_qc', 'goods_receipts', $id, null, $lines);
            $msg = $linkedReturns ? ('Replacement for ' . implode(', ', $linkedReturns) . ' received') : 'QC recorded';
            return [self::loadGrn($id), $msg];
        }, true);
    }

    /**
     * POST /goods-receipts/{id}/cancel  (Idempotency-Key required)  { reason }
     * Only while nothing has happened to the goods: no supplier bill, no purchase return, no landed cost,
     * and every roll / quantity is still where it was put. The stock is taken out again (`grn_cancel`)
     * and the PO line quantities and the PO's status go back.
     */
    public function cancelReceipt(Request $request): void
    {
        $id = (int)$request->param('id');
        $reason = $this->reason($request);
        Idempotency::run($request, 'goods_receipts.cancel', function () use ($request, $id, $reason) {
            $g = Database::fetch('SELECT * FROM goods_receipts WHERE id = ? FOR UPDATE', [$id]);
            if (!$g) throw AppException::notFound('Goods receipt');
            Scope::assert($request, (int)$g['location_id']);
            if ($g['status'] === 'cancelled') throw AppException::invalidState('This goods receipt is already cancelled.');
            $blockers = self::cancelBlockers($g);
            if ($blockers) throw AppException::businessRule('This receipt cannot be cancelled: ' . implode(' ', $blockers));
            $uid = (int)$request->user['user_id'];
            $net = Database::fetchAll(
                "SELECT variant_id, location_id, lot_no, bucket, ROUND(SUM(qty), 3) AS q, MIN(source_line_id) AS line_id FROM stock_movements
                  WHERE source_type = 'goods_receipt' AND source_id = ? GROUP BY variant_id, location_id, lot_no, bucket HAVING ABS(SUM(qty)) > 0.0004", [$id]
            );
            foreach ($net as $m) {
                Stock::move((int)$m['variant_id'], (int)$m['location_id'], (string)$m['lot_no'], -(float)$m['q'], 'grn_cancel', 'goods_receipt', $id,
                    $m['line_id'] !== null ? (int)$m['line_id'] : null, $uid, (string)$m['bucket'], 'Cancelled: ' . $reason);
            }
            foreach (Database::fetchAll('SELECT gl.po_line_id, gl.qty_accepted, gl.qty_rejected, pl.plan_fabric_id, pl.plan_id, pl.variant_id FROM goods_receipt_lines gl JOIN purchase_order_lines pl ON pl.id = gl.po_line_id WHERE gl.grn_id = ?', [$id]) as $gl) {
                Database::execute('UPDATE purchase_order_lines SET received_qty = GREATEST(received_qty - ?, 0), rejected_qty = GREATEST(rejected_qty - ?, 0) WHERE id = ?',
                    [(float)$gl['qty_accepted'], (float)$gl['qty_rejected'], (int)$gl['po_line_id']]);
                if ($gl['plan_fabric_id'] !== null) ProductionPlans::onReceiptCancelled((int)$gl['plan_fabric_id'], (int)$g['location_id'], (float)$gl['qty_accepted']);
                elseif ($gl['plan_id'] !== null) ProductionPlans::onTrimReceiptCancelled((int)$gl['plan_id'], (int)$gl['variant_id'], (int)$g['location_id'], (float)$gl['qty_accepted']);
            }
            self::b2RevertReplacementOnGrnCancel($id);
            self::revertReceiptPricing($request, $id, $reason);
            if (!empty($g['season_promotion_id'])) {
                $promoId = (int)$g['season_promotion_id'];
                $promo = Database::fetch('SELECT id, status FROM promotions WHERE id = ? FOR UPDATE', [$promoId]);
                if ($promo && $promo['status'] !== 'stopped') {
                    Database::execute("UPDATE promotions SET status = 'stopped', version = version + 1 WHERE id = ?", [$promoId]);
                    Database::insert('promotion_events', [
                        'promotion_id' => $promoId,
                        'event'        => 'stopped',
                        'detail'       => json_encode(['reason' => 'GRN ' . $g['grn_no'] . ' cancelled: ' . $reason], JSON_UNESCAPED_UNICODE),
                        'user_id'      => $uid,
                    ]);
                    Audit::log($request, 'promotion_stopped', 'promotions', $promoId, ['status' => $promo['status']], ['status' => 'stopped', 'grn_id' => $id, 'reason' => $reason]);
                }
            }
            PieceBarcodes::voidForGrnCancel($request, $id, (int)$g['location_id'], $reason);
            Database::execute('DELETE FROM fabric_rolls WHERE grn_id = ?', [$id]);
            Database::execute("DELETE FROM receipt_differences WHERE grn_id = ? AND status = 'awaiting'", [$id]);
            Database::execute("UPDATE goods_receipts SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, cancelled_at = NOW() WHERE id = ?", [$reason, $uid, $id]);
            if ($g['po_id'] !== null) self::refreshPoStatus((int)$g['po_id'], ['ordered', 'part_received', 'received']);
            Audit::log($request, 'grn_cancelled', 'goods_receipts', $id, ['status' => $g['status']], ['status' => 'cancelled', 'reason' => $reason]);
            return [self::loadGrn($id), 'Goods receipt ' . $g['grn_no'] . ' cancelled'];
        }, true);
    }

    /** Why a receipt cannot be cancelled (empty: it can). Used by the cancel action and shown on the receipt. */
    public static function cancelBlockers(array $g): array
    {
        $id = (int)$g['id'];
        $out = [];
        if ($g['status'] === 'cancelled') return ['It is already cancelled.'];
        if (!empty($g['work_order_id']) && Database::value('SELECT 1 FROM goods_receipt_lines WHERE grn_id = ? AND qty_accepted > 0 LIMIT 1', [$id])) {
            return ['Accepted material was already issued to the work card. For a supplier return, first return unused material from the card.'];
        }
        if ($bill = Database::value(
            "SELECT b.bill_no FROM supplier_bills b WHERE b.status <> 'cancelled'
               AND (b.grn_id = ? OR EXISTS (SELECT 1 FROM supplier_bill_receipt_lines rl WHERE rl.bill_id = b.id AND rl.grn_id = ?))
             LIMIT 1",
            [$id, $id]
        )) {
            $out[] = "Supplier bill $bill refers to it; cancel the bill first.";
        }
        if (Database::value('SELECT 1 FROM supplier_returns WHERE grn_id = ? LIMIT 1', [$id])
            || Database::value("SELECT 1 FROM purchase_returns WHERE grn_id = ? AND status <> 'cancelled' LIMIT 1", [$id])) {
            $out[] = 'Goods from it were returned to the supplier (or a return is drafted).';
        }
        if (Database::value('SELECT 1 FROM landed_costs WHERE grn_id = ? LIMIT 1', [$id])) {
            $out[] = 'A landed cost is added to it; remove the landed cost first.';
        }
        if ($convRet = self::b2ConvertedReplacementNo($id)) {
            $out[] = "Replacement return $convRet was already converted to a debit note.";
        }
        foreach (Database::fetchAll('SELECT roll_no, variant_id, lot_no FROM fabric_rolls WHERE grn_id = ?', [$id]) as $r) {
            $other = Database::value(
                "SELECT COUNT(*) FROM stock_movements WHERE variant_id = ? AND lot_no = ? AND NOT (source_type = 'goods_receipt' AND source_id = ?)",
                [(int)$r['variant_id'], $r['lot_no'], $id]
            );
            if ((int)$other > 0) { $out[] = 'Roll ' . $r['roll_no'] . ' has been moved, cut or counted since it arrived.'; }
        }
        $net = Database::fetchAll(
            "SELECT m.variant_id, m.location_id, m.lot_no, m.bucket, ROUND(SUM(m.qty), 3) AS q FROM stock_movements m
              WHERE m.source_type = 'goods_receipt' AND m.source_id = ? GROUP BY m.variant_id, m.location_id, m.lot_no, m.bucket HAVING ABS(SUM(m.qty)) > 0.0004", [$id]
        );
        foreach ($net as $m) {
            $have = Stock::bucket((int)$m['variant_id'], (int)$m['location_id'], (string)$m['lot_no'], (string)$m['bucket']);
            if ($have + 0.0005 < (float)$m['q']) {
                $v = Stock::variant((int)$m['variant_id']);
                $out[] = sprintf('%s%s: only %s of the %s received is still in stock.', $v['label'], $m['lot_no'] !== '' ? ' (lot ' . $m['lot_no'] . ')' : '', Stock::fmt(max(0.0, $have)), Stock::fmt((float)$m['q']));
            }
        }
        $movedPieces = (int)Database::value(
            "SELECT COUNT(*) FROM piece_barcodes WHERE grn_id = ? AND status <> 'void' AND (status NOT IN ('in_stock','preparation') OR location_id <> ?)",
            [$id, (int)$g['location_id']]
        );
        if ($movedPieces > 0) {
            $out[] = "$movedPieces piece barcode(s) from this receipt have already been sold, transferred or moved.";
        }
        return array_values(array_unique($out));
    }

    // ── helpers ─────────────────────────────────────────────────────────────

    public static function loadPo(int $id): array
    {
        $po = Database::fetch(
            'SELECT po.*, s.name AS supplier_name, s.gstin AS supplier_gstin, s.mobile AS supplier_mobile, s.address AS supplier_address, s.lead_days, s.credit_days AS supplier_credit_days,
                    s.state_code AS supplier_state_code, l.name AS location_name, u.name AS created_by_name, ab.name AS approved_by_name, rf.rfq_no
               FROM purchase_orders po JOIN parties s ON s.id = po.supplier_id JOIN locations l ON l.id = po.location_id
               LEFT JOIN users u ON u.user_id = po.created_by LEFT JOIN users ab ON ab.user_id = po.approved_by LEFT JOIN rfqs rf ON rf.id = po.rfq_id WHERE po.id = ?', [$id]
        );
        if (!$po) throw AppException::notFound('Purchase order');
        $po = Cast::row($po, ['tax_amount', 'freight', 'subtotal', 'total', 'approved_total', 'advance_pct'], [], ['supplier_id', 'location_id', 'lead_days', 'credit_days', 'supplier_credit_days', 'version', 'revision', 'approval_id', 'approved_by', 'rfq_id']);
        $po['lines'] = Cast::rows(Database::fetchAll(
            "SELECT pl.*, v.variant_sku, v.size, v.item_id, v.sort_order, v.mrp, i.name AS item_name, i.hsn_code, i.uom, i.item_type, i.default_margin_pct, " . Stock::LABEL_SQL . " AS label,
                    GREATEST(pl.qty - pl.received_qty, 0) AS balance_qty, " . self::PO_PENDING_QC . " AS pending_qc_qty,
                    rq.req_no, rq.id AS req_id, spp.id AS plan_id, spp.plan_no, sso.so_no
               FROM purchase_order_lines pl JOIN item_variants v ON v.id = pl.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN sales_orders sso ON sso.id = pl.so_id
               LEFT JOIN purchase_requisition_lines rl ON rl.id = pl.requisition_line_id LEFT JOIN purchase_requisitions rq ON rq.id = rl.requisition_id
               LEFT JOIN plan_fabrics pf ON pf.id = pl.plan_fabric_id LEFT JOIN school_production_plans spp ON spp.id = COALESCE(pf.plan_id, pl.plan_id)
              WHERE pl.po_id = ? ORDER BY pl.id", [$id]
        ), ['qty', 'rate', 'discount_pct', 'tax_rate', 'received_qty', 'rejected_qty', 'amount', 'balance_qty', 'pending_qc_qty', 'packs', 'pack_qty', 'mrp', 'default_margin_pct'], [], ['variant_id', 'item_id', 'sort_order', 'requisition_line_id', 'req_id', 'plan_id', 'plan_fabric_id', 'so_id', 'so_line_id', 'rfq_sample_id']);
        $poPlanId = null;
        $poPlanNo = null;
        foreach ($po['lines'] as $pl) {
            if (!empty($pl['plan_id']) && !empty($pl['plan_no'])) {
                $poPlanId = (int)$pl['plan_id'];
                $poPlanNo = (string)$pl['plan_no'];
                break;
            }
        }
        if ($poPlanId === null) {
            $reqPlan = Database::fetch(
                'SELECT sp.id, sp.plan_no
                   FROM purchase_order_lines pl
                   JOIN purchase_requisition_lines rl ON rl.id = pl.requisition_line_id
                   JOIN purchase_requisitions rq ON rq.id = rl.requisition_id
                   JOIN school_production_plans sp ON sp.id = rq.plan_id
                  WHERE pl.po_id = ?
                  LIMIT 1',
                [$id]
            );
            if ($reqPlan) {
                $poPlanId = (int)$reqPlan['id'];
                $poPlanNo = (string)$reqPlan['plan_no'];
            } elseif (!empty($po['notes']) && preg_match('/school job card\s+([A-Za-z0-9-]+)/i', (string)$po['notes'], $pm)) {
                $notePlan = Database::fetch('SELECT id, plan_no FROM school_production_plans WHERE plan_no = ?', [$pm[1]]);
                if ($notePlan) {
                    $poPlanId = (int)$notePlan['id'];
                    $poPlanNo = (string)$notePlan['plan_no'];
                }
            }
        }
        $po['plan_id'] = $poPlanId;
        $po['plan_no'] = $poPlanNo;
        $meta = self::loadVariantReceiptMeta(array_column($po['lines'], 'variant_id'));
        $sampleMap = self::b2LoadSamples(array_column($po['lines'], 'rfq_sample_id'));
        $rollCounts = [];
        foreach (Database::fetchAll(
            "SELECT gl.po_line_id, COUNT(DISTINCT fr.id) AS roll_count
               FROM fabric_rolls fr
               JOIN goods_receipt_lines gl ON gl.id = fr.grn_line_id
               JOIN goods_receipts g ON g.id = fr.grn_id
              WHERE g.po_id = ? AND g.status <> 'cancelled' AND gl.po_line_id IS NOT NULL
              GROUP BY gl.po_line_id", [$id]
        ) as $rc) {
            $rollCounts[(int)$rc['po_line_id']] = (int)$rc['roll_count'];
        }
        foreach ($po['lines'] as &$pl) {
            $pl['still_due_qty'] = self::stillDue($pl, $pl['pending_qc_qty']);
            $m = $meta[(int)$pl['variant_id']] ?? null;
            $pl['last_purchase'] = $m ? $m['last_purchase'] : null;
            $sid = $pl['rfq_sample_id'] ?? null;
            $pl['rfq_sample'] = $sid !== null ? ($sampleMap[(int)$sid] ?? null) : null;
            $pl['roll_count'] = $rollCounts[(int)$pl['id']] ?? 0;
        }
        unset($pl);
        $po['receipts'] = Cast::rows(Database::fetchAll(
            "SELECT g.id, g.grn_no, g.receipt_date, g.status, g.supplier_bill_no, g.supplier_bill_date, g.due_days,
                    (SELECT b.id FROM supplier_bills b WHERE b.grn_id = g.id AND b.status <> 'cancelled' ORDER BY b.id DESC LIMIT 1) AS bill_id,
                    (SELECT b.bill_no FROM supplier_bills b WHERE b.grn_id = g.id AND b.status <> 'cancelled' ORDER BY b.id DESC LIMIT 1) AS bill_no,
                    (SELECT SUM(qty_accepted) FROM goods_receipt_lines WHERE grn_id = g.id) AS accepted,
                    (SELECT COUNT(*) FROM fabric_rolls fr WHERE fr.grn_id = g.id) AS roll_count
               FROM goods_receipts g WHERE g.po_id = ? ORDER BY g.receipt_date DESC, g.id DESC", [$id]
        ), ['accepted'], [], ['due_days', 'bill_id', 'roll_count']);
        $po['bills'] = Cast::rows(Database::fetchAll('SELECT id, grn_id, bill_no, bill_date, total, paid, status FROM supplier_bills WHERE po_id = ? ORDER BY bill_date DESC, id DESC', [$id]), ['total', 'paid'], [], ['grn_id']);
        // Goods sent back from this PO's receipts (a return is tied to a receipt, or to receipt lines).
        $po['returns'] = Cast::rows(Database::fetchAll(
            "SELECT pr.id, pr.return_no, pr.return_date, pr.status, pr.debit_note_id, dn.dn_no,
                    (SELECT ROUND(SUM(rl.qty * rl.rate * (1 + rl.tax_rate / 100)), 2) FROM purchase_return_lines rl WHERE rl.return_id = pr.id) AS value
               FROM purchase_returns pr LEFT JOIN debit_notes dn ON dn.id = pr.debit_note_id
              WHERE pr.id IN (SELECT r.id FROM purchase_returns r JOIN goods_receipts g ON g.id = r.grn_id WHERE g.po_id = ?
                              UNION SELECT rl.return_id FROM purchase_return_lines rl JOIN goods_receipt_lines gl ON gl.id = rl.grn_line_id JOIN goods_receipts g ON g.id = gl.grn_id WHERE g.po_id = ?)
              ORDER BY pr.return_date DESC, pr.id DESC", [$id, $id]
        ), ['value'], [], ['debit_note_id']);
        $po['overdue'] = in_array($po['status'], ['ordered', 'part_received'], true) && $po['expected_date'] < date('Y-m-d');
        $po['rate_warnings'] = in_array($po['status'], ['cancelled'], true) ? [] : PurchaseRates::warnings((int)$po['supplier_id'], $id, $po['lines']);
        $po['approval_limit'] = self::limit();
        $pos = Gst::placeOfSupply($po['supplier_state_code'] ?? null, $po['supplier_gstin'] ?? null);
        $po['place_of_supply'] = $pos;
        $po['place_of_supply_label'] = Gst::stateLabel($pos);
        $po['gst'] = Gst::split((float)$po['tax_amount'], $pos);
        $po = self::b1HydratePo($po);
        return $po;
    }

    public static function loadGrn(int $id): array
    {
        $g = Database::fetch(
            'SELECT g.*, po.po_no, po.freight AS po_freight, pr.return_no AS replaces_return_no, w.wo_no AS work_order_no,
                    s.name AS supplier_name, s.gstin AS supplier_gstin, s.state_code AS supplier_state_code, s.mobile AS supplier_mobile, s.address AS supplier_address, s.city AS supplier_city,
                    ag.name AS agent_name, l.name AS location_name, u.name AS created_by_name, cu.name AS cancelled_by_name,
                    sp.code AS season_promotion_code, sp.name AS season_promotion_name, sp.status AS season_promotion_status
               FROM goods_receipts g LEFT JOIN purchase_orders po ON po.id = g.po_id LEFT JOIN purchase_returns pr ON pr.id = g.replaces_return_id JOIN parties s ON s.id = g.supplier_id
               LEFT JOIN parties ag ON ag.id = g.agent_party_id JOIN locations l ON l.id = g.location_id LEFT JOIN users u ON u.user_id = g.created_by LEFT JOIN users cu ON cu.user_id = g.cancelled_by
               LEFT JOIN promotions sp ON sp.id = g.season_promotion_id LEFT JOIN work_orders w ON w.id = g.work_order_id WHERE g.id = ?', [$id]
        );
        if (!$g) throw AppException::notFound('Goods receipt');
        $g['edit_token'] = self::receiptEditToken($g);
        $g = Cast::row($g, ['po_freight', 'default_margin_pct', 'wholesale_margin_pct', 'season_discount_pct', 'size_step_pct', 'agent_pct', 'cash_discount_pct'], ['set_sale_prices'], ['po_id', 'supplier_id', 'location_id', 'work_order_id', 'replaces_return_id', 'due_days', 'season_promotion_id', 'bundles', 'agent_party_id', 'cash_discount_days']);
        $g['direct'] = $g['po_id'] === null;
        $g['is_replacement'] = $g['replaces_return_id'] !== null;
        $g['lines'] = Cast::rows(Database::fetchAll(
            'SELECT gl.*, v.variant_sku, v.size, v.mrp AS variant_mrp, i.name AS item_name, i.item_type, i.hsn_code, i.uom, i.barcode_per_piece, ' . Stock::LABEL_SQL . ' AS label,
                    pl.rfq_sample_id, prl.return_id AS replaces_return_id, rpr.return_no AS replaces_return_no,
                    prr.name AS price_rule_name, prr.tax_included AS price_tax_included,
                    prw.name AS wholesale_rule_name, qcu.name AS qc_checked_by_name,
                    GREATEST(GREATEST(gl.qty_accepted + gl.qty_rejected, COALESCE(gl.qty_billed, 0)) - gl.replaces_qty - (
                        SELECT COALESCE(SUM(m.qty), 0) FROM supplier_bill_receipt_lines m
                        JOIN supplier_bills b ON b.id = m.bill_id
                        WHERE m.grn_line_id = gl.id AND b.status <> \'cancelled\'
                    ), 0) AS remaining_billable_qty
               FROM goods_receipt_lines gl
               JOIN item_variants v ON v.id = gl.variant_id
               JOIN items i ON i.id = v.item_id
               LEFT JOIN purchase_order_lines pl ON pl.id = gl.po_line_id
               LEFT JOIN purchase_return_lines prl ON prl.id = gl.replaces_return_line_id
               LEFT JOIN purchase_returns rpr ON rpr.id = prl.return_id
               LEFT JOIN price_rules prr ON prr.id = gl.price_rule_id
               LEFT JOIN price_rules prw ON prw.id = gl.wholesale_rule_id
               LEFT JOIN users qcu ON qcu.user_id = gl.qc_checked_by
              WHERE gl.grn_id = ? ORDER BY gl.id', [$id]
        ), ['qty_received', 'qty_accepted', 'qty_rejected', 'qty_returned', 'replaces_qty', 'actual_metres', 'rate', 'discount_pct', 'tax_rate', 'qty_billed', 'remaining_billable_qty', 'packs', 'pack_qty', 'margin_pct', 'sale_rate', 'wholesale_rate', 'mrp', 'variant_mrp'], ['price_tax_included', 'barcode_per_piece'], ['variant_id', 'po_line_id', 'rfq_sample_id', 'replaces_return_line_id', 'replaces_return_id', 'price_rule_id', 'prev_price_rule_id', 'wholesale_rule_id', 'qc_checked_by']);
        $g['differences'] = ReceiptDifferenceController::forGrn($id);
        $g['returns'] = Cast::rows(Database::fetchAll(
            'SELECT r.*, v.variant_sku, i.name AS item_name, i.uom, pr.return_no AS purchase_return_no, dn.dn_no
               FROM supplier_returns r JOIN goods_receipt_lines gl ON gl.id = r.grn_line_id
               JOIN item_variants v ON v.id = gl.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN purchase_returns pr ON pr.id = r.purchase_return_id LEFT JOIN debit_notes dn ON dn.id = pr.debit_note_id WHERE r.grn_id = ? ORDER BY r.return_date DESC, r.id DESC', [$id]
        ), ['qty'], [], ['purchase_return_id']);
        $g['bills'] = Cast::rows(Database::fetchAll(
            "SELECT DISTINCT b.id, b.bill_no, b.bill_date, b.total, b.paid, b.status
               FROM supplier_bills b
              WHERE b.status <> 'cancelled'
                AND (b.grn_id = ? OR EXISTS (SELECT 1 FROM supplier_bill_receipt_lines sbrl WHERE sbrl.bill_id = b.id AND sbrl.grn_id = ?))
              ORDER BY b.bill_date DESC, b.id DESC",
            [$id, $id]
        ), ['total', 'paid']);
        $g['landed_costs'] = LandedCostController::forGrn($id);
        $g['landed_total'] = round(array_sum(array_column($g['landed_costs'], 'amount')), 2);
        $sampleMap = self::b2LoadSamples(array_values(array_unique(array_filter(array_column($g['lines'], 'rfq_sample_id')))));
        $grnRolls = Cast::rows(Database::fetchAll(
            'SELECT id, grn_line_id, variant_id, roll_no, supplier_lot, width_in, shade, metres_received
               FROM fabric_rolls WHERE grn_id = ? ORDER BY id', [$id]
        ), ['width_in', 'metres_received'], [], ['id', 'grn_line_id', 'variant_id']);
        $rollsByLine = [];
        foreach ($grnRolls as $rk) {
            if ($rk['grn_line_id'] !== null) $rollsByLine[(int)$rk['grn_line_id']] = $rk;
        }
        $share = [];
        foreach ($g['landed_costs'] as $lc) foreach ($lc['lines'] as $ll) $share[(int)$ll['grn_line_id']] = ($share[(int)$ll['grn_line_id']] ?? 0) + (float)$ll['amount'];
        $billableTotal = 0.0;
        $taxableValue = 0.0;
        $taxTotal = 0.0;
        $pricedCost = 0.0;
        $pricedSell = 0.0;
        $marginSum = 0.0;
        $marginCount = 0;
        foreach ($g['lines'] as &$l) {
            $rollInfo = $rollsByLine[(int)$l['id']] ?? null;
            $l['roll_id'] = $rollInfo ? (int)$rollInfo['id'] : null;
            $l['roll_no'] = $rollInfo ? $rollInfo['roll_no'] : null;
            $l['supplier_lot'] = $rollInfo ? $rollInfo['supplier_lot'] : null;
            $l['width_in'] = $rollInfo ? $rollInfo['width_in'] : null;
            $l['shade'] = $rollInfo ? $rollInfo['shade'] : null;
            $l['landed_amount'] = round($share[(int)$l['id']] ?? 0, 2);
            $l['landed_rate'] = $l['qty_accepted'] > 0 ? round((float)$l['rate'] + $l['landed_amount'] / (float)$l['qty_accepted'], 4) : null;
            $repQty = (float)($l['replaces_qty'] ?? 0);
            $l['billable_qty'] = max(0.0, round((float)$l['qty_accepted'] - $repQty, 3));
            if ($g['status'] !== 'accepted' || !in_array($l['qc_status'], ['passed', 'partial'], true)) {
                $l['remaining_billable_qty'] = 0.0;
            }
            $l['billable_amount'] = round($l['billable_qty'] * (float)$l['rate'], 2);
            $billableTotal += $l['billable_amount'];
            $lineVal = round((float)$l['qty_accepted'] * (float)$l['rate'], 2);
            $taxableValue += $lineVal;
            $taxTotal += round($lineVal * (float)$l['tax_rate'] / 100, 2);
            $l['rfq_sample'] = $l['rfq_sample_id'] !== null ? ($sampleMap[(int)$l['rfq_sample_id']] ?? null) : null;
            if ($l['sale_rate'] !== null) {
                $q = (float)$l['qty_accepted'] > 0 ? (float)$l['qty_accepted'] : (float)$l['qty_received'];
                $pricedCost += $q * (float)$l['rate'];
                $pricedSell += $q * (float)$l['sale_rate'];
            }
            if ($l['margin_pct'] !== null) {
                $marginSum += (float)$l['margin_pct'];
                $marginCount++;
            }
        }
        unset($l);
        $g['rolls'] = $grnRolls;
        $g['roll_count'] = count($grnRolls);
        $g['label_jobs'] = Cast::rows(Database::fetchAll(
            "SELECT j.id, j.job_no, j.status,
                    (SELECT COALESCE(SUM(jl.qty), 0) FROM label_job_lines jl WHERE jl.job_id = j.id) AS labels
               FROM label_jobs j
              WHERE j.source_type = 'receipt' AND j.source_id = ? AND j.status <> 'cancelled'
              ORDER BY j.id DESC",
            [$id]
        ), [], [], ['id', 'labels']);
        $g['label_qty_uncovered'] = !$g['work_order_id'] && $g['status'] !== 'cancelled'
            ? array_sum(LabelJobController::uncoveredReceiptLines($id))
            : 0;
        $g['piece_barcode_count'] = (int)Database::value(
            "SELECT COUNT(*) FROM piece_barcodes WHERE grn_id = ? AND status <> 'void'",
            [$id]
        );
        $g['billable_value'] = round($billableTotal, 2);
        $g['taxable_value'] = round($taxableValue, 2);
        $g['tax_amount'] = round($taxTotal, 2);
        $g['value_with_gst'] = round($taxableValue + $taxTotal, 2);
        $gPos = Gst::placeOfSupply($g['supplier_state_code'] ?? null, $g['supplier_gstin'] ?? null);
        $g['place_of_supply'] = $gPos;
        $g['place_of_supply_label'] = Gst::stateLabel($gPos);
        $g['gst'] = Gst::split($g['tax_amount'], $gPos);
        $g['average_margin_pct'] = $pricedCost > 0
            ? round(($pricedSell - $pricedCost) * 100 / $pricedCost, 2)
            : ($marginCount > 0 ? round($marginSum / $marginCount, 2) : null);
        $g['challans'] = Cast::rows(Database::fetchAll(
            "SELECT c.id, c.challan_no, c.issue_date, c.status, c.value
               FROM jobwork_challans c
              WHERE c.grn_id = ? AND (? = 'cancelled' OR c.status <> 'cancelled')
              ORDER BY c.id",
            [$id, $g['status']]
        ), ['value'], [], ['id']);
        $g['cancel_blockers'] = $g['status'] === 'cancelled' ? [] : self::cancelBlockers($g);
        return $g;
    }

    /** The PO as it is now — header and lines — for the revision history and for undoing a rejected amendment. */
    private static function snapshot(int $poId): array
    {
        $h = Database::fetch('SELECT po_date, expected_date, location_id, payment_mode, credit_days, advance_pct, payment_terms, freight, subtotal, tax_amount, total, revision, status, approved_total, notes FROM purchase_orders WHERE id = ?', [$poId]);
        $lines = Database::fetchAll(
            'SELECT pl.id, pl.variant_id, pl.qty, pl.rate, pl.discount_pct, pl.tax_rate, pl.received_qty, pl.rejected_qty, pl.amount, pl.requisition_line_id, pl.plan_fabric_id, pl.plan_id, pl.so_id, pl.so_line_id, pl.rfq_sample_id, pl.packs, pl.pack_qty, pl.pack_name, ' . Stock::LABEL_SQL . ' AS label, i.uom
               FROM purchase_order_lines pl JOIN item_variants v ON v.id = pl.variant_id JOIN items i ON i.id = v.item_id WHERE pl.po_id = ? ORDER BY pl.id', [$poId]
        );
        return ['header' => $h, 'lines' => $lines];
    }

    private static function restoreSnapshot(int $poId, array $snap): void
    {
        $h = $snap['header'];
        Database::update('purchase_orders', [
            'expected_date' => $h['expected_date'], 'payment_mode' => $h['payment_mode'] ?? 'credit', 'credit_days' => $h['credit_days'] ?? null, 'advance_pct' => $h['advance_pct'] ?? null,
            'payment_terms' => $h['payment_terms'], 'freight' => $h['freight'], 'subtotal' => $h['subtotal'],
            'tax_amount' => $h['tax_amount'], 'total' => $h['total'], 'approved_total' => $h['approved_total'],
        ], ['id' => $poId]);
        $keep = [];
        foreach ($snap['lines'] as $l) {
            $keep[] = (int)$l['id'];
            $fields = ['variant_id' => (int)$l['variant_id'], 'qty' => $l['qty'], 'rate' => $l['rate'], 'discount_pct' => $l['discount_pct'], 'tax_rate' => $l['tax_rate'], 'amount' => $l['amount'], 'requisition_line_id' => $l['requisition_line_id']];
            // Sourcing evidence (GA2-05): older snapshots do not carry these keys — leave the stored value alone then.
            foreach (['plan_fabric_id', 'plan_id', 'so_id', 'so_line_id', 'rfq_sample_id', 'packs', 'pack_qty', 'pack_name'] as $col) {
                if (array_key_exists($col, $l)) $fields[$col] = $l[$col];
            }
            if (Database::value('SELECT 1 FROM purchase_order_lines WHERE id = ?', [(int)$l['id']])) Database::update('purchase_order_lines', $fields, ['id' => (int)$l['id']]);
            else Database::insert('purchase_order_lines', ['id' => (int)$l['id'], 'po_id' => $poId, 'received_qty' => 0, 'rejected_qty' => 0] + $fields);
        }
        if ($keep) Database::execute('DELETE FROM purchase_order_lines WHERE po_id = ? AND id NOT IN (' . Database::placeholders($keep) . ')', array_merge([$poId], $keep));
    }

    /** Quantity received on a PO line that is still waiting for QC (not yet in received_qty). */
    private static function pendingQc(int $poLineId): float
    {
        return (float)Database::value(
            'SELECT ' . self::PO_PENDING_QC . ' FROM purchase_order_lines pl WHERE pl.id = ?', [$poLineId]
        );
    }

    private static function stillDue(array $line, float $pendingQc): float
    {
        return max(0.0, round((float)$line['qty'] - (float)$line['received_qty'] - $pendingQc, 3));
    }

    /** ordered → part_received → received, by what was accepted; back to ordered when no (live) receipt is left. */
    private static function refreshPoStatus(int $poId, array $from = ['ordered', 'part_received']): void
    {
        $t = Database::fetch('SELECT SUM(qty) AS ordered, SUM(LEAST(received_qty, qty)) AS got FROM purchase_order_lines WHERE po_id = ?', [$poId]);
        $hasReceipt = (bool)Database::value("SELECT 1 FROM goods_receipts WHERE po_id = ? AND status <> 'cancelled' LIMIT 1", [$poId]);
        $pendingQc = (bool)Database::value("SELECT 1 FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id WHERE g.po_id = ? AND g.status <> 'cancelled' AND gl.qc_status = 'pending'", [$poId]);
        if (!$hasReceipt) $status = 'ordered';
        else $status = (!$pendingQc && round((float)$t['got'], 3) >= round((float)$t['ordered'], 3)) ? 'received' : 'part_received';
        Database::execute('UPDATE purchase_orders SET status = ?, version = version + 1 WHERE id = ? AND status IN (' . Database::placeholders($from) . ')', array_merge([$status, $poId], $from));
    }

    private static function limit(): float
    {
        return max(0.0, Settings::num('po_approval_amount', 0));
    }

    /** Above the limit, and above any total that was already approved. */
    private static function needsApproval(float $total, ?float $approvedTotal): bool
    {
        $limit = self::limit();
        return $limit > 0 && $total > $limit + 0.004 && ($approvedTotal === null || $total > $approvedTotal + 0.004);
    }

    /** Place a draft made by another module (row locked by the caller), by the usual rule. Returns the message. */
    public static function placeDraft(Request $request, array $row): string
    {
        return self::placeLocked($request, $row);
    }

    /** Place a draft (row locked by the caller): approval when it is above the limit, otherwise ordered. Returns the message. */
    private static function placeLocked(Request $request, array $row): string
    {
        $id = (int)$row['id'];
        $unpriced = Database::fetch(
            'SELECT ' . Stock::LABEL_SQL . ' AS label
               FROM purchase_order_lines pl JOIN item_variants v ON v.id = pl.variant_id JOIN items i ON i.id = v.item_id
              WHERE pl.po_id = ? AND pl.plan_fabric_id IS NOT NULL AND pl.rate <= 0 ORDER BY pl.id LIMIT 1',
            [$id]
        );
        if ($unpriced) throw AppException::businessRule('Save a purchase rate for ' . $unpriced['label'] . ' before placing the order.');
        $overAmount = self::needsApproval((float)$row['total'], null);
        $credit = VendorController::b1CreditSummary((int)$row['supplier_id'], $id);
        $projected = round($credit['used'] + (float)$row['total'], 2);
        $overCredit = $credit['limit'] !== null && $projected > $credit['limit'] + 0.004;
        if ($overCredit || $overAmount) {
            $sup = (string)Database::value('SELECT name FROM parties WHERE id = ?', [(int)$row['supplier_id']]);
            $reason = $overCredit
                ? 'Over supplier credit limit (limit ₹' . number_format($credit['limit'], 2) . ', would be ₹' . number_format($projected, 2) . ')'
                : "PO {$row['po_no']} to $sup for ₹" . number_format((float)$row['total'], 2) . ' is above the limit of ₹' . number_format(self::limit(), 2);
            $aid = Approvals::request($request, 'po_approval', 'purchase_order', $id, (float)$row['total'], $reason, ['kind' => 'place'], (int)$row['location_id']);
            Database::execute("UPDATE purchase_orders SET status = 'pending_approval', approval_id = ?, reject_note = NULL, version = version + 1 WHERE id = ?", [$aid, $id]);
            Audit::log($request, 'po_sent_for_approval', 'purchase_orders', $id, ['status' => 'draft'], ['status' => 'pending_approval', 'total' => $row['total'], 'over_credit' => $overCredit]);
            return $overCredit
                ? "Purchase order {$row['po_no']} is over supplier credit limit, so it waits for approval"
                : 'Purchase order ' . $row['po_no'] . ' is above the approval limit, so it waits for approval';
        }
        Database::execute("UPDATE purchase_orders SET status = 'ordered', approved_total = total, reject_note = NULL, version = version + 1 WHERE id = ?", [$id]);
        Audit::log($request, 'po_placed', 'purchase_orders', $id, ['status' => 'draft'], ['status' => 'ordered']);
        return 'Purchase order placed';
    }

    private static function resyncRequisitionsOf(int $poId): void
    {
        RequisitionController::resync(array_map('intval', Database::fetchColumn('SELECT requisition_line_id FROM purchase_order_lines WHERE po_id = ? AND requisition_line_id IS NOT NULL', [$poId])));
    }

    /** One PO line from a request body. */
    private static function readLine(Input $li): array
    {
        $packs = $li->has('packs') && $li->raw('packs') !== null && $li->raw('packs') !== '';
        return [
            'variant_id'   => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item / fabric'),
            // Ordered in packs (brief v2 I4): 3 cartons × 24 = 72 bottles; the stock quantity is worked out in applyPacks().
            'packs'        => $packs ? $li->num('packs', true, 0.001, 9999999, 'Packs') : null,
            'pack_qty'     => $li->num('pack_qty', false, 0.001, 100000, 'Units per pack'),
            'pack_name'    => $li->str('pack_name', false, 30, 'Pack'),
            'qty'          => $packs ? $li->qty('qty', false, false, 'Qty') : $li->qty('qty', true, false, 'Qty'),
            'rate'         => $li->money('rate', true, true, 9999999.99, 'Unit rate'),
            'discount_pct' => $li->num('discount_pct', false, 0, 100) ?? 0.0,
            'tax_rate'     => $li->num('tax_rate', false, 0, 28) ?? 0.0,
        ];
    }

    /**
     * Lines ordered in packs → stock units (brief v2 I4). The units per pack come from the line, else from the supplier's
     * vendor item (each supplier packs differently: one ships 24 to a carton, another 12). A typed qty must agree.
     */
    public static function applyPacks(array $lines, int $supplierId): array
    {
        foreach ($lines as $i => &$l) {
            if (($l['packs'] ?? null) === null) { unset($l['packs'], $l['pack_qty'], $l['pack_name']); continue; }
            $v = Stock::variant((int)$l['variant_id']);
            $vi = Database::fetch('SELECT pack_name, pack_qty FROM vendor_items WHERE supplier_id = ? AND variant_id = ?', [$supplierId, (int)$l['variant_id']]);
            $pq = $l['pack_qty'] ?? ($vi && $vi['pack_qty'] !== null ? (float)$vi['pack_qty'] : null);
            if (!$pq) throw AppException::validation(["lines.$i.pack_qty" => $v['label'] . ': enter the units in one pack, or set this supplier\'s pack on the supplier item']);
            $calc = round((float)$l['packs'] * $pq, 3);
            if (($l['qty'] ?? null) !== null && abs((float)$l['qty'] - $calc) > 0.0005) {
                throw AppException::validation(["lines.$i.qty" => sprintf('%s: %s packs × %s = %s, not %s', $v['label'], Stock::fmt((float)$l['packs']), Stock::fmt($pq), Stock::fmt($calc), Stock::fmt((float)$l['qty']))]);
            }
            $l['qty'] = $calc;
            $l['pack_qty'] = $pq;
            $l['pack_name'] = $l['pack_name'] ?? ($vi['pack_name'] ?? null) ?? 'Pack';
        }
        unset($l);
        return $lines;
    }

    /** Validate the items and put each line's net amount on it. */
    public static function priceLines(array $lines, array $lockedSplitVariants = [], array $existing = []): array
    {
        $seen = [];
        $splitUsed = [];
        $kept = [];
        foreach ($lines as $line) {
            $lid = $line['id'] ?? 0;
            if (isset($existing[$lid]) && (int)$existing[$lid]['variant_id'] === (int)$line['variant_id']) {
                $kept[$lid] = true;
                $seen[(int)$line['variant_id']] = true;
            }
        }
        foreach ($lines as $i => &$line) {
            $vid = (int)$line['variant_id'];
            $v = Stock::variant($vid);
            $isSplitNew = ($line['id'] ?? null) === null && isset($lockedSplitVariants[$vid]) && !isset($splitUsed[$vid]);
            if (!isset($kept[$line['id'] ?? 0]) && isset($seen[$vid])) {
                if ($isSplitNew) {
                    $splitUsed[$vid] = true;
                } else {
                    throw AppException::validation(["lines.$i.variant_id" => $v['label'] . ' is on the PO twice']);
                }
            } else {
                $seen[$vid] = true;
            }
            Stock::assertWholeUnits($v, (float)$line['qty']);
            $line['amount'] = round((float)$line['qty'] * (float)$line['rate'] * (1 - (float)$line['discount_pct'] / 100), 2);
        }
        unset($line);
        return $lines;
    }

    /** @return array{subtotal: float, tax: float, total: float} */
    public static function totals(array $pricedLines, float $freight): array
    {
        $subtotal = 0.0;
        $tax = 0.0;
        foreach ($pricedLines as $l) {
            $subtotal += (float)$l['amount'];
            $tax += round((float)$l['amount'] * (float)$l['tax_rate'] / 100, 2);
        }
        return ['subtotal' => round($subtotal, 2), 'tax' => round($tax, 2), 'total' => round($subtotal + $tax + $freight, 2)];
    }

    /** The supplier's lead time (days), else the shop default of 60. */
    public static function leadDays(?array $supplier): int
    {
        return ($supplier && $supplier['lead_days'] !== null) ? (int)$supplier['lead_days'] : (int)Settings::num('default_lead_days', 60);
    }

    /**
     * A draft PO from other documents (a requisition, an RFQ award): header + lines in the caller's transaction.
     * $header: supplier_id, location_id, po_date?, expected_date?, payment_terms?, freight?, notes?, rfq_id?.
     * $lines: variant_id, qty, rate, discount_pct?, tax_rate?, requisition_line_id?.
     */
    public static function createDraft(Request $request, array $header, array $lines): int
    {
        $sup = Database::fetch('SELECT id, is_supplier, is_active, lead_days, credit_days, payment_terms FROM parties WHERE id = ?', [(int)$header['supplier_id']]);
        if (!$sup || !(int)$sup['is_supplier'] || !(int)$sup['is_active']) throw AppException::validation(['supplier_id' => 'Choose an active contact marked as supplier']);
        $poDate = $header['po_date'] ?? date('Y-m-d');
        $pay = self::b1NormalizePayment(
            $header['payment_mode'] ?? 'credit',
            array_key_exists('credit_days', $header),
            $header['credit_days'] ?? null,
            $header['advance_pct'] ?? null,
            $header['payment_terms'] ?? null,
            $sup
        );
        $header += $pay;
        $header['payment_mode'] = $pay['payment_mode'];
        $header['credit_days'] = $pay['credit_days'];
        $header['advance_pct'] = $pay['advance_pct'];
        $header['payment_terms'] = $pay['payment_terms'];
        $header['expected_date'] = $header['expected_date'] ?? date('Y-m-d', strtotime("$poDate +" . self::leadDays($sup) . ' days'));
        $header['po_date'] = $poDate;
        foreach ($lines as &$l) { $l += ['discount_pct' => 0.0, 'tax_rate' => 0.0]; }
        unset($l);
        return self::insertPo($request, $header, self::priceLines($lines));
    }

    /** Add sales order lines to a draft locked by the caller. */
    public static function appendDraftLines(Request $request, array $po, array $lines): int
    {
        $id = (int)$po['id'];
        $existing = Database::fetchAll('SELECT amount, tax_rate FROM purchase_order_lines WHERE po_id = ?', [$id]);
        if (count($existing) + count($lines) > 200) throw AppException::validation(['po_id' => 'This PO would have more than 200 lines. Start a new PO.']);
        $priced = self::priceLines($lines);
        $totals = self::totals(array_merge($existing, $priced), (float)$po['freight']);
        self::writeLines($id, $priced);
        EditVersion::update('purchase_orders', ['subtotal' => $totals['subtotal'], 'tax_amount' => $totals['tax'], 'total' => $totals['total']],
            $id, (int)$po['version'], 'Purchase order ' . $po['po_no']);
        Audit::log($request, 'po_updated', 'purchase_orders', $id, ['total' => $po['total']], ['total' => $totals['total'], 'lines_added' => count($priced)]);
        return $id;
    }

    /** Insert a PO header + lines (status draft) and return its id. Totals are worked out here. */
    private static function insertPo(Request $request, array $header, array $pricedLines): int
    {
        self::checkUnitPoLines((int)$header['location_id'], $pricedLines);
        $freight = (float)($header['freight'] ?? 0);
        $t = self::totals($pricedLines, $freight);
        $h = [
            'po_no' => Sequence::next('purchase_order'), 'supplier_id' => (int)$header['supplier_id'], 'po_date' => $header['po_date'], 'expected_date' => $header['expected_date'],
            'location_id' => (int)$header['location_id'], 'status' => 'draft',
            'payment_mode' => $header['payment_mode'] ?? 'credit', 'credit_days' => $header['credit_days'] ?? null, 'advance_pct' => $header['advance_pct'] ?? null,
            'payment_terms' => $header['payment_terms'] ?? null, 'freight' => $freight, 'notes' => $header['notes'] ?? null,
            'subtotal' => $t['subtotal'], 'tax_amount' => $t['tax'], 'total' => $t['total'], 'created_by' => (int)$request->user['user_id'], 'rfq_id' => $header['rfq_id'] ?? null,
        ];
        $id = Database::insert('purchase_orders', $h);
        self::writeLines($id, $pricedLines);
        Audit::log($request, 'po_created', 'purchase_orders', $id, null, ['po_no' => $h['po_no'], 'status' => 'draft', 'total' => $h['total']]);
        return $id;
    }

    public static function assertDeliveryLocation(int $locationId): void
    {
        $location = Stock::location($locationId);
        if (!in_array($location['type'], ['warehouse', 'shop', 'school', 'stall', 'unit'], true) || !$location['is_active'] || !$location['tracks_stock']) {
            throw AppException::validation(['location_id' => 'Choose an active warehouse, shop, school stockroom, stall or unit.']);
        }
    }

    private static function checkUnitPoLines(int $locationId, array $lines): void
    {
        if (Stock::location($locationId)['type'] !== 'unit') return;
        foreach ($lines as $i => $line) {
            if (!in_array(Stock::variant((int)$line['variant_id'])['item_type'], ['fabric', 'accessory'], true)) {
                $msg = 'Only fabric and trims can be delivered to a unit.';
                throw AppException::validation(['lines' => $msg, "lines.$i.variant_id" => $msg]);
            }
        }
    }

    /** @return array{header: array, lines: array, place: bool} */
    private function readPo(Request $request, ?array $existing = null): array
    {
        $in = new Input($request->body());
        $supplier = $in->int('supplier_id', true, 1, PHP_INT_MAX, 'Supplier');
        $poDate = $in->date('po_date', true, 'PO date');
        $eta = $in->date('expected_date', false, 'Expected arrival');
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Delivery warehouse');
        $paymentMode = $in->enum('payment_mode', ['credit', 'advance', 'on_delivery'], false, 'credit', 'Payment mode');
        $hasCreditDays = $in->has('credit_days');
        $creditDays = $in->int('credit_days', false, 0, 365, 'Credit days');
        $advancePct = $paymentMode === 'advance'
            ? $in->num('advance_pct', true, 1, 100, 'Advance %')
            : $in->num('advance_pct', false, 0, 100, 'Advance %');
        $terms = $in->str('payment_terms', false, 120);
        $freight = $in->money('freight', false, true) ?? 0.0;
        $notes = $in->str('notes', false, 2000);
        $place = $in->bool('place');
        $rows = $in->rows('lines', true, 200, 'item line');
        $lines = [];
        $seenIds = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $line = self::readLine($li);
            if ($existing !== null) {
                $line['id'] = $lid = $li->int('id', false, 1);
                if ($lid && !isset($existing[$lid])) $li->fail('id', 'This line is not on the PO');
                if ($lid && isset($seenIds[$lid])) $li->fail('id', 'The same line is listed twice');
                if ($lid) $seenIds[$lid] = true;
            }
            $lines[] = $line;
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        $sup = Database::fetch('SELECT id, is_supplier, lead_days, credit_days, payment_terms FROM parties WHERE id = ? AND is_active = 1', [$supplier]);
        if (!$sup || !(int)$sup['is_supplier']) throw AppException::validation(['supplier_id' => 'Choose an active contact marked as supplier']);
        self::assertDeliveryLocation($loc);
        self::checkUnitPoLines($loc, $lines);
        $lines = self::applyPacks($lines, $supplier);
        // BR-05: lead time — the supplier's own, else the default 60 days.
        $eta ??= date('Y-m-d', strtotime("$poDate +" . self::leadDays($sup) . ' days'));
        if ($eta < $poDate) throw AppException::validation(['expected_date' => 'Expected arrival is before the PO date']);

        $lines = self::priceLines($lines, existing: $existing ?? []);
        $t = self::totals($lines, $freight);
        $pay = self::b1NormalizePayment($paymentMode, $hasCreditDays, $creditDays, $advancePct, $terms, $sup);
        return ['header' => [
            'supplier_id' => $supplier, 'po_date' => $poDate, 'expected_date' => $eta, 'location_id' => $loc,
            'payment_mode' => $pay['payment_mode'], 'credit_days' => $pay['credit_days'], 'advance_pct' => $pay['advance_pct'],
            'payment_terms' => $pay['payment_terms'], 'freight' => $freight, 'notes' => $notes,
            'subtotal' => $t['subtotal'], 'tax_amount' => $t['tax'], 'total' => $t['total'],
        ], 'lines' => $lines, 'place' => $place];
    }

    private static function writeLines(int $poId, array $lines): void
    {
        foreach ($lines as $l) {
            unset($l['id']);
            Database::insert('purchase_order_lines', ['po_id' => $poId] + $l);
        }
        RequisitionController::resync(array_values(array_filter(array_column($lines, 'requisition_line_id'))));
    }

    private function lockPo(Request $request, int $id): array
    {
        $row = Database::fetch('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Purchase order');
        Scope::assert($request, (int)$row['location_id']);
        return $row;
    }

    private function reason(Request $request): string
    {
        $in = new Input($request->body());
        $r = $in->str('reason', true, 255, 'Reason');
        $in->done();
        return $r;
    }

    // ── Brief v3 B2 helpers (V3-3 samples on GRN & V3-4 replacement returns) ─

    /** Load RFQ sample details keyed by sample id for PO lines and GRN lines. */
    private static function b2LoadSamples(array $sampleIds): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $sampleIds))));
        if (!$ids) return [];
        $rows = Cast::rows(Database::fetchAll(
            "SELECT s.id, s.sample_no, s.round_no, s.status, s.sample_ref, s.score, s.checks, s.notes, s.received_on, s.checked_at, u.name AS checked_by_name, i.item_type,
                    (SELECT f.id FROM files f WHERE f.entity_type = 'rfq_sample' AND f.entity_id = s.id AND f.deleted_at IS NULL ORDER BY f.id DESC LIMIT 1) AS photo_id,
                    (SELECT COUNT(*) FROM files f WHERE f.entity_type = 'rfq_sample' AND f.entity_id = s.id AND f.deleted_at IS NULL) AS photo_count
               FROM rfq_samples s
               JOIN rfq_lines rl ON rl.id = s.rfq_line_id
               JOIN item_variants v ON v.id = rl.variant_id
               JOIN items i ON i.id = v.item_id
               LEFT JOIN users u ON u.user_id = s.checked_by
              WHERE s.id IN (" . Database::placeholders($ids) . ')',
            $ids
        ), [], [], ['id', 'round_no', 'score', 'photo_id', 'photo_count']);
        $out = [];
        foreach ($rows as $row) {
            $rawChecks = $row['checks'] ? (json_decode((string)$row['checks'], true) ?: []) : [];
            $row['checks'] = RfqController::enrichChecks($rawChecks, RfqController::sampleCriteriaFor((string)($row['item_type'] ?? '')));
            unset($row['item_type']);
            $out[(int)$row['id']] = $row;
        }
        return $out;
    }

    /** Attach open replacement_due, replacement_returns, and rfq_sample to PO line rows for openLines(). */
    private static function b2AttachReplacementAndSamplesToPoLines(array $rows): array
    {
        if (!$rows) return [];
        $poLineIds = array_values(array_unique(array_filter(array_map(fn($r) => (int)($r['po_line_id'] ?? 0), $rows))));
        $repMap = [];
        if ($poLineIds) {
            $openRet = Database::fetchAll(
                "SELECT orig.po_line_id, pr.id AS return_id, pr.return_no, ROUND(SUM(GREATEST(prl.qty - prl.replaced_qty, 0)), 3) AS qty_due
                   FROM purchase_return_lines prl
                   JOIN purchase_returns pr ON pr.id = prl.return_id
                   JOIN goods_receipt_lines orig ON orig.id = prl.grn_line_id
                  WHERE orig.po_line_id IN (" . Database::placeholders($poLineIds) . ")
                    AND pr.settlement = 'replacement'
                    AND pr.status = 'awaiting_replacement'
                    AND prl.replaced_qty < prl.qty
                  GROUP BY orig.po_line_id, pr.id, pr.return_no
                  ORDER BY pr.id",
                $poLineIds
            );
            foreach ($openRet as $rr) {
                $pid = (int)$rr['po_line_id'];
                $due = round((float)$rr['qty_due'], 3);
                if ($due <= 0.0004) continue;
                $repMap[$pid][] = ['return_id' => (int)$rr['return_id'], 'return_no' => (string)$rr['return_no'], 'qty_due' => $due];
            }
        }
        $sampleMap = self::b2LoadSamples(array_values(array_unique(array_filter(array_column($rows, 'rfq_sample_id')))));
        foreach ($rows as &$r) {
            $pid = (int)($r['po_line_id'] ?? 0);
            $r['replacement_returns'] = $repMap[$pid] ?? [];
            $r['replacement_due'] = round(array_sum(array_column($r['replacement_returns'], 'qty_due')), 3);
            $sid = $r['rfq_sample_id'] ?? null;
            $r['rfq_sample'] = $sid !== null ? ($sampleMap[(int)$sid] ?? null) : null;
        }
        unset($r);
        return $rows;
    }

    /** Link accepted GRN lines for the given PO lines to open awaiting_replacement returns (FIFO). */
    private static function b2LinkReplacementForGrn(Request $request, int $grnId, string $grnNo, array $poLineIds): array
    {
        $poLineIds = array_values(array_unique(array_filter(array_map('intval', $poLineIds))));
        if (!$poLineIds) return [];
        $linkedReturns = [];
        foreach ($poLineIds as $poLineId) {
            $grnLines = Database::fetchAll(
                'SELECT id, qty_accepted, replaces_qty FROM goods_receipt_lines WHERE grn_id = ? AND po_line_id = ? AND qty_accepted > replaces_qty ORDER BY id FOR UPDATE',
                [$grnId, $poLineId]
            );
            if (!$grnLines) continue;
            $openReturns = Database::fetchAll(
                "SELECT prl.id AS prl_id, prl.qty, prl.replaced_qty, pr.id AS pr_id, pr.return_no
                   FROM purchase_return_lines prl
                   JOIN purchase_returns pr ON pr.id = prl.return_id
                   JOIN goods_receipt_lines orig ON orig.id = prl.grn_line_id
                  WHERE orig.po_line_id = ?
                    AND pr.settlement = 'replacement'
                    AND pr.status = 'awaiting_replacement'
                    AND prl.replaced_qty < prl.qty
                  ORDER BY pr.id, prl.id
                  FOR UPDATE",
                [$poLineId]
            );
            if (!$openReturns) continue;

            foreach ($grnLines as $gl) {
                $avail = round((float)$gl['qty_accepted'] - (float)$gl['replaces_qty'], 3);
                if ($avail <= 0.0004) continue;
                foreach ($openReturns as &$ret) {
                    $need = round((float)$ret['qty'] - (float)$ret['replaced_qty'], 3);
                    if ($need <= 0.0004) continue;
                    $take = min($avail, $need);
                    if ($take <= 0.0004) continue;
                    $ret['replaced_qty'] = round((float)$ret['replaced_qty'] + $take, 3);
                    Database::execute('UPDATE purchase_return_lines SET replaced_qty = ? WHERE id = ?', [$ret['replaced_qty'], (int)$ret['prl_id']]);
                    Database::execute(
                        'UPDATE goods_receipt_lines SET replaces_return_line_id = COALESCE(replaces_return_line_id, ?), replaces_qty = ROUND(replaces_qty + ?, 3) WHERE id = ?',
                        [(int)$ret['prl_id'], $take, (int)$gl['id']]
                    );
                    Database::execute('UPDATE goods_receipts SET replaces_return_id = COALESCE(replaces_return_id, ?) WHERE id = ?', [(int)$ret['pr_id'], $grnId]);
                    $linkedReturns[(int)$ret['pr_id']] = (string)$ret['return_no'];
                    $avail = round($avail - $take, 3);
                    if ($avail <= 0.0004) break;
                }
                unset($ret);
            }
        }
        foreach ($linkedReturns as $prId => $retNo) {
            if (!Database::value('SELECT 1 FROM purchase_return_lines WHERE return_id = ? AND qty - replaced_qty > 0.0004', [$prId])) {
                Database::execute("UPDATE purchase_returns SET status = 'replaced', version = version + 1 WHERE id = ? AND status = 'awaiting_replacement'", [$prId]);
                Audit::log($request, 'purchase_return_replaced', 'purchase_returns', $prId, ['status' => 'awaiting_replacement'], ['status' => 'replaced', 'grn_no' => $grnNo]);
            }
        }
        return array_values(array_unique(array_values($linkedReturns)));
    }

    /** Revert replacement links when a replacement GRN is cancelled before billing/conversion. */
    private static function b2RevertReplacementOnGrnCancel(int $grnId): void
    {
        $rows = Database::fetchAll(
            'SELECT id, po_line_id, replaces_return_line_id, replaces_qty FROM goods_receipt_lines WHERE grn_id = ? AND replaces_return_line_id IS NOT NULL AND replaces_qty > 0 FOR UPDATE',
            [$grnId]
        );
        if (!$rows) return;
        $touchedPrIds = [];
        foreach ($rows as $gl) {
            $rem = round((float)$gl['replaces_qty'], 3);
            $primary = Database::fetch('SELECT id, return_id, replaced_qty FROM purchase_return_lines WHERE id = ? FOR UPDATE', [(int)$gl['replaces_return_line_id']]);
            if ($primary) {
                $take = min($rem, (float)$primary['replaced_qty']);
                if ($take > 0.0004) {
                    Database::execute('UPDATE purchase_return_lines SET replaced_qty = ROUND(GREATEST(replaced_qty - ?, 0), 3) WHERE id = ?', [$take, (int)$primary['id']]);
                    $touchedPrIds[] = (int)$primary['return_id'];
                    $rem = round($rem - $take, 3);
                }
            }
            if ($rem > 0.0004 && $gl['po_line_id'] !== null) {
                $others = Database::fetchAll(
                    "SELECT prl.id, prl.return_id, prl.replaced_qty
                       FROM purchase_return_lines prl
                       JOIN purchase_returns pr ON pr.id = prl.return_id
                       JOIN goods_receipt_lines orig ON orig.id = prl.grn_line_id
                      WHERE orig.po_line_id = ? AND pr.settlement = 'replacement' AND pr.status IN ('awaiting_replacement','replaced') AND prl.replaced_qty > 0
                      ORDER BY pr.id DESC, prl.id DESC FOR UPDATE",
                    [(int)$gl['po_line_id']]
                );
                foreach ($others as $o) {
                    $take = min($rem, (float)$o['replaced_qty']);
                    if ($take <= 0.0004) continue;
                    Database::execute('UPDATE purchase_return_lines SET replaced_qty = ROUND(GREATEST(replaced_qty - ?, 0), 3) WHERE id = ?', [$take, (int)$o['id']]);
                    $touchedPrIds[] = (int)$o['return_id'];
                    $rem = round($rem - $take, 3);
                    if ($rem <= 0.0004) break;
                }
            }
        }
        foreach (array_values(array_unique($touchedPrIds)) as $prId) {
            Database::execute("UPDATE purchase_returns SET status = 'awaiting_replacement', version = version + 1 WHERE id = ? AND status = 'replaced'", [$prId]);
        }
    }

    /** Check whether cancelling this replacement GRN would clash with a return already converted to a debit note. */
    private static function b2ConvertedReplacementNo(int $grnId): ?string
    {
        $no = Database::value(
            "SELECT pr.return_no
               FROM goods_receipt_lines gl
               JOIN purchase_return_lines prl ON prl.id = gl.replaces_return_line_id
               JOIN purchase_returns pr ON pr.id = prl.return_id
              WHERE gl.grn_id = ? AND pr.status IN ('dispatched', 'credited')
              LIMIT 1",
            [$grnId]
        );
        return $no !== null ? (string)$no : null;
    }

    /** Synchronise a PO's status across ordered / part_received / received after replacement convert-to-DN. */
    public static function b2SyncPoStatus(int $poId): void
    {
        self::refreshPoStatus($poId, ['ordered', 'part_received', 'received', 'closed']);
    }

    // ── V3-5 Credit Purchase ─────────────────────────────────────────────────

    // POST /purchase-orders/{id}/advance
    public function b1RecordAdvance(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $amount = $in->money('amount', true, false, 99999999.99, 'Amount');
        $method = $in->enum('method', array_keys(Settings::PAYMENT_METHODS), true, null, 'Method');
        $purpose = $in->enum('purpose', array_keys(self::PAYMENT_PURPOSES), false, 'advance', 'Payment for') ?? 'advance';
        $date = $in->has('date')
            ? $in->date('date', true, 'Date')
            : ($in->has('payment_date') ? $in->date('payment_date', true, 'Date') : date('Y-m-d'));
        $ref = $in->str('reference', false, 80, 'Reference');
        $notes = $in->str('notes', false, 500, 'Notes');
        $accountId = $in->int('account_id', false, 1);
        $in->done();
        if (in_array($method, ['upi', 'bank', 'cheque'], true) && !$ref) {
            throw AppException::validation(['reference' => 'Enter the UPI / bank / cheque reference']);
        }
        Idempotency::run($request, 'purchase_orders.advance', function () use ($request, $id, $amount, $method, $purpose, $date, $ref, $notes, $accountId) {
            $po = $this->lockPo($request, $id);
            if (!in_array($po['status'], ['ordered', 'part_received', 'received', 'closed'], true)) {
                throw AppException::invalidState('Payments can only be recorded for placed or closed purchase orders.');
            }
            $m = self::b1PoPaymentMetrics($po);
            if ($po['status'] === 'closed' && $m['payable_ceiling'] <= 0.004) {
                throw AppException::invalidState('This closed purchase order has no received or billed amount left to pay.');
            }
            $maxAllowed = $m['remaining_payable'];
            if ($amount > $maxAllowed + 0.004) {
                throw AppException::validation(['amount' => 'Payment exceeds PO remaining amount (₹' . number_format($maxAllowed, 2) . ')']);
            }
            $purposeLabel = self::PAYMENT_PURPOSES[$purpose];
            $pid = AccountsController::b1InsertPayment($request, [
                'direction'    => 'out',
                'party_id'     => (int)$po['supplier_id'],
                'po_id'        => $id,
                'purpose'      => $purpose,
                'payment_date' => $date,
                'amount'       => $amount,
                'method'       => $method,
                'reference'    => $ref,
                'notes'        => $notes ?: "{$purposeLabel} against {$po['po_no']}",
                'account_id'   => $accountId,
                'location_id'  => (int)$po['location_id'],
            ]);
            Audit::log($request, 'po_advance_recorded', 'payments', $pid, null, [
                'po_id' => $id, 'po_no' => $po['po_no'], 'amount' => $amount, 'method' => $method, 'purpose' => $purpose,
            ]);
            return [self::loadPo($id), "{$purposeLabel} of ₹" . number_format($amount, 2) . " recorded against {$po['po_no']}", 201];
        }, true);
    }

    private static function b1EnrichPoList(array $rows): array
    {
        if (!$rows) return [];
        $poIds = array_map(fn($r) => (int)$r['id'], $rows);
        $in = implode(',', array_fill(0, count($poIds), '?'));
        $billsByPo = [];
        foreach (Database::fetchAll(
            "SELECT po_id, COUNT(*) AS cnt,
                    COALESCE(SUM(GREATEST(total - paid, 0)), 0) AS open_bal,
                    MIN(IF(total - paid > 0.004, due_date, NULL)) AS next_due,
                    COALESCE(MAX(IF(total - paid > 0.004 AND due_date IS NOT NULL AND due_date < CURDATE(), DATEDIFF(CURDATE(), due_date), 0)), 0) AS overdue_days
               FROM supplier_bills
              WHERE po_id IN ($in) AND status <> 'cancelled'
              GROUP BY po_id",
            $poIds
        ) as $b) {
            $billsByPo[(int)$b['po_id']] = $b;
        }
        $advByPo = [];
        foreach (Database::fetchAll(
            "SELECT po_id, COALESCE(SUM(amount), 0) AS paid
               FROM payments
              WHERE po_id IN ($in) AND direction = 'out' AND status = 'posted' AND refund_of_id IS NULL
                AND (purpose IS NULL OR purpose = 'advance')
              GROUP BY po_id",
            $poIds
        ) as $a) {
            $advByPo[(int)$a['po_id']] = (float)$a['paid'];
        }
        foreach ($rows as &$r) {
            $pid = (int)$r['id'];
            $mode = (string)($r['payment_mode'] ?? 'credit');
            $supCd = $r['supplier_credit_days'] ?? null;
            $cd = $r['credit_days'] !== null ? (int)$r['credit_days'] : ($supCd !== null ? (int)$supCd : null);
            $advPct = $r['advance_pct'] !== null ? (float)$r['advance_pct'] : null;
            $b = $billsByPo[$pid] ?? null;
            $advPaid = $advByPo[$pid] ?? 0.0;
            $advReq = ($mode === 'advance' && $advPct !== null) ? round((float)$r['total'] * $advPct / 100, 2) : 0.0;
            $overDays = 0;
            $nextDue = null;
            $state = 'not_billed';
            if ($b && (int)$b['cnt'] > 0) {
                if ((float)$b['open_bal'] > 0.004) {
                    $overDays = (int)$b['overdue_days'];
                    $nextDue = $b['next_due'];
                    $state = $overDays > 0 ? 'overdue' : 'due';
                } else {
                    $state = 'paid';
                }
            } elseif ($mode === 'advance' && $advReq > 0.004 && $advPaid + 0.004 < $advReq && in_array($r['status'], ['ordered', 'part_received', 'received'], true)) {
                $state = 'advance_due';
            }
            unset($r['supplier_credit_days']);
            $r['payment_mode'] = $mode;
            $r['credit_days'] = $cd;
            $r['advance_pct'] = $advPct;
            $r['next_due_date'] = $nextDue;
            $r['payment_state'] = $state;
            $r['overdue_days'] = $overDays;
            $r['advance_due'] = $state === 'advance_due' ? round($advReq - $advPaid, 2) : 0.0;
        }
        unset($r);
        return $rows;
    }

    /** Unified PO payment & ceiling calculation — avoids double-counting PO advances already allocated to PO bills (GA2-03). */
    private static function b1PoPaymentMetrics(array $po): array
    {
        $id = (int)$po['id'];
        $advances = Cast::rows(Database::fetchAll(
            "SELECT p.id, p.payment_no, p.payment_date AS date, p.method, p.purpose, p.amount, p.reference, p.status,
                    COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id), 0) AS allocated
               FROM payments p
              WHERE p.po_id = ? AND p.direction = 'out' AND p.refund_of_id IS NULL AND p.status = 'posted'
              ORDER BY p.payment_date ASC, p.id ASC",
            [$id]
        ), ['amount', 'allocated'], [], ['id']);

        $advTotal = 0.0;
        $directPaid = 0.0;
        $advUnalloc = 0.0;
        foreach ($advances as &$a) {
            $purp = $a['purpose'] ?? 'advance';
            $a['purpose'] = $purp;
            $a['purpose_label'] = self::PAYMENT_PURPOSES[$purp] ?? ucfirst((string)$purp);
            if ($purp === 'advance') {
                $advTotal = round($advTotal + $a['amount'], 2);
            }
            $directPaid = round($directPaid + $a['amount'], 2);
            $advUnalloc = round($advUnalloc + max(0.0, $a['amount'] - $a['allocated']), 2);
        }
        unset($a);

        $today = date('Y-m-d');
        $rawBills = Database::fetchAll(
            'SELECT id, grn_id, bill_no, bill_date, due_date, credit_days, total, paid, status FROM supplier_bills WHERE po_id = ? ORDER BY id',
            [$id]
        );
        $billsOut = [];
        $payBills = [];
        $billed = 0.0;
        $billedPaid = 0.0;
        $nextDueDate = null;
        $anyOverdue = false;
        foreach ($rawBills as $b) {
            $tot = round((float)$b['total'], 2);
            $pd = round((float)$b['paid'], 2);
            $bal = $b['status'] === 'cancelled' ? 0.0 : round(max($tot - $pd, 0.0), 2);
            $overDays = ($b['status'] !== 'cancelled' && $bal > 0.004 && $b['due_date'] !== null && $b['due_date'] < $today)
                ? (int)round((strtotime($today) - strtotime($b['due_date'])) / 86400)
                : 0;
            $billsOut[] = [
                'id' => (int)$b['id'], 'grn_id' => $b['grn_id'] !== null ? (int)$b['grn_id'] : null,
                'bill_no' => $b['bill_no'], 'bill_date' => $b['bill_date'], 'due_date' => $b['due_date'],
                'credit_days' => $b['credit_days'] !== null ? (int)$b['credit_days'] : null,
                'total' => $tot, 'paid' => $pd, 'balance' => $bal, 'status' => $b['status'], 'overdue_days' => $overDays,
            ];
            if ($b['status'] !== 'cancelled') {
                if ($overDays > 0) $anyOverdue = true;
                if ($bal > 0.004 && $b['due_date'] !== null && ($nextDueDate === null || $b['due_date'] < $nextDueDate)) {
                    $nextDueDate = $b['due_date'];
                }
                $billed = round($billed + $tot, 2);
                $billedPaid = round($billedPaid + $pd, 2);
                $payBills[] = [
                    'id' => (int)$b['id'], 'grn_id' => $b['grn_id'] !== null ? (int)$b['grn_id'] : null,
                    'bill_no' => $b['bill_no'], 'bill_date' => $b['bill_date'], 'due_date' => $b['due_date'],
                    'total' => $tot, 'paid' => $pd, 'balance' => $bal, 'status' => $b['status'], 'overdue_days' => $overDays,
                ];
            }
        }
        $reconciledPaid = round($billedPaid + $advUnalloc, 2);
        $directAllocated = round(max(0.0, $directPaid - $advUnalloc), 2);
        $billOnlyPaid = round(max(0.0, $billedPaid - $directAllocated), 2);
        if (($po['status'] ?? '') === 'closed') {
            $receivedVal = round((float)Database::value(
                'SELECT COALESCE(SUM(ROUND(LEAST(received_qty, qty) * rate * (1 - discount_pct / 100) * (1 + tax_rate / 100), 2)), 0)
                   FROM purchase_order_lines WHERE po_id = ?',
                [$id]
            ), 2);
            $payableCeiling = round(max($billed, $receivedVal + (float)$po['freight']), 2);
        } else {
            $payableCeiling = round(max((float)$po['total'], $billed), 2);
        }
        $remainingPayable = round(max($payableCeiling - $reconciledPaid, 0.0), 2);
        return [
            'advances' => $advances,
            'adv_total' => $advTotal,
            'direct_paid' => $directPaid,
            'bill_only_paid' => $billOnlyPaid,
            'adv_unalloc' => $advUnalloc,
            'reconciled_paid' => $reconciledPaid,
            'bills_out' => $billsOut,
            'pay_bills' => $payBills,
            'billed' => $billed,
            'billed_paid' => $billedPaid,
            'next_due_date' => $nextDueDate,
            'any_overdue' => $anyOverdue,
            'payable_ceiling' => $payableCeiling,
            'remaining_payable' => $remainingPayable,
        ];
    }

    private static function b1HydratePo(array $po): array
    {
        $id = (int)$po['id'];
        $mode = (string)($po['payment_mode'] ?? 'credit');
        $supDays = $po['supplier_credit_days'] ?? null;
        $creditDays = $po['credit_days'] !== null ? (int)$po['credit_days'] : ($supDays !== null ? (int)$supDays : null);
        $po['supplier_credit_days'] = $supDays !== null ? (int)$supDays : null;
        $advPct = $po['advance_pct'] !== null ? (float)$po['advance_pct'] : null;

        $m = self::b1PoPaymentMetrics($po);
        $po['bills'] = $m['bills_out'];
        $effDays = $mode === 'on_delivery' ? 0 : (int)($creditDays ?? 0);
        $expDue = $po['expected_date'] ? date('Y-m-d', strtotime($po['expected_date'] . " +{$effDays} days")) : null;
        $advReq = ($mode === 'advance' && $advPct !== null) ? round((float)$po['total'] * $advPct / 100, 2) : 0.0;
        $po['payment'] = [
            'mode' => $mode,
            'credit_days' => $creditDays,
            'advance_pct' => $advPct,
            'terms' => $po['payment_terms'],
            'expected_due_date' => $expDue,
            'advance_required' => $advReq,
            'advance_paid' => $m['adv_total'],
            'direct_paid' => $m['direct_paid'],
            'bill_only_paid' => $m['bill_only_paid'],
            'unallocated_advance' => $m['adv_unalloc'],
            'paid_total' => $m['reconciled_paid'],
            'payable_ceiling' => $m['payable_ceiling'],
            'remaining_payable' => $m['remaining_payable'],
            'advances' => $m['advances'],
            'bills' => $m['pay_bills'],
            'billed' => $m['billed'],
            'paid' => $m['reconciled_paid'],
            'balance' => round(max($m['billed'] - $m['billed_paid'], 0.0), 2),
            'next_due_date' => $m['next_due_date'],
            'overdue' => $m['any_overdue'],
        ];
        $credit = VendorController::b1CreditSummary((int)$po['supplier_id'], $id);
        $overCredit = $credit['limit'] !== null && ($credit['used'] + (float)$po['total']) > $credit['limit'] + 0.004;
        $po['vendor_credit'] = $credit + ['over_credit_limit' => $overCredit];
        $po['needs_approval'] = in_array($po['status'], ['draft'], true) && (self::needsApproval((float)$po['total'], null) || $overCredit);
        return $po;
    }

    private static function b1NormalizePayment(string $mode, bool $hasCreditDays, ?int $creditDays, ?float $advancePct, ?string $terms, array $sup): array
    {
        if ($mode === 'on_delivery') {
            $days = 0;
            $adv = null;
        } else {
            if ($hasCreditDays) {
                if ($creditDays === null) throw AppException::validation(['credit_days' => 'Enter credit days (0 to 365)']);
                $days = $creditDays;
            } else {
                $days = $sup['credit_days'] !== null ? (int)$sup['credit_days'] : null;
            }
            if ($mode === 'advance') {
                if ($advancePct === null || $advancePct < 1 || $advancePct > 100) {
                    throw AppException::validation(['advance_pct' => 'Enter advance % (1 to 100)']);
                }
                $adv = round($advancePct, 2);
            } else {
                $adv = null;
            }
        }
        return [
            'payment_mode' => $mode,
            'credit_days' => $days,
            'advance_pct' => $adv,
            'payment_terms' => self::b1PaymentTerms($mode, $days, $adv, $terms, $sup['payment_terms'] ?? null),
        ];
    }

    private static function b1PaymentTerms(string $mode, ?int $creditDays, ?float $advancePct, ?string $customTerms, ?string $fallbackTerms): ?string
    {
        if ($customTerms !== null && trim($customTerms) !== '') return trim($customTerms);
        if ($mode === 'on_delivery') return 'Payment on delivery';
        if ($mode === 'advance' && $advancePct !== null) {
            $pct = rtrim(rtrim(number_format($advancePct, 2, '.', ''), '0'), '.');
            return "{$pct}% advance, balance " . ($creditDays ?? 0) . ' days from bill date';
        }
        if ($creditDays !== null) return "{$creditDays} days credit from bill date";
        return $fallbackTerms;
    }

    private static function b1ResolveAmendPayment(array $po, bool $hasMode, ?string $mode, bool $hasDays, ?int $creditDays, bool $hasAdvPct, ?float $advancePct, bool $hasTerms, ?string $terms): array
    {
        if (!$hasMode && !$hasDays && !$hasAdvPct) {
            return $hasTerms ? ['payment_terms' => $terms] : [];
        }
        $newMode = $hasMode && $mode !== null ? $mode : (string)($po['payment_mode'] ?? 'credit');
        if ($newMode === 'on_delivery') {
            $newDays = 0;
            $newAdv = null;
        } else {
            if ($hasDays) {
                if ($creditDays === null) throw AppException::validation(['credit_days' => 'Enter credit days (0 to 365)']);
                $newDays = $creditDays;
            } else {
                $newDays = $po['credit_days'] !== null ? (int)$po['credit_days'] : null;
            }
            if ($newMode === 'advance') {
                $newAdv = $hasAdvPct ? $advancePct : ($po['advance_pct'] !== null ? (float)$po['advance_pct'] : null);
                if ($newAdv === null || $newAdv < 1 || $newAdv > 100) {
                    throw AppException::validation(['advance_pct' => 'Enter advance % (1 to 100)']);
                }
                $newAdv = round($newAdv, 2);
            } else {
                $newAdv = null;
            }
        }
        $set = ['payment_mode' => $newMode, 'credit_days' => $newDays, 'advance_pct' => $newAdv];
        $set['payment_terms'] = $hasTerms
            ? self::b1PaymentTerms($newMode, $newDays, $newAdv, $terms, null)
            : self::b1PaymentTerms($newMode, $newDays, $newAdv, null, $po['payment_terms']);
        return $set;
    }
}
