<?php
declare(strict_types=1);

/**
 * PU-c RFQs and supplier quotations — ask several vendors for rates in one go, record what each quoted
 * (rate, discount, GST, lead days, validity, freight), compare them side by side and award lines to vendors;
 * the award makes one draft PO per vendor at the quoted rates.
 *
 *   draft → sent → awarded            closed (nobody chosen)            cancelled
 *
 * A vendor row is invited → quoted | declined. A quote can be revised until the RFQ is closed.
 */
class RfqController
{
    private const SORT = ['rfq_no' => 'r.rfq_no', 'date' => 'r.created_at', 'needed' => '(r.needed_by IS NULL) ASC, r.needed_by', 'sent' => '(r.sent_at IS NULL) ASC, r.sent_at', 'status' => 'r.status', 'title' => 'r.title'];

    // GET /rfqs?status=draft|sent|part_awarded|awarded|closed&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $status = (string)$request->query('status', '');
        if ($status === 'closed') $where .= " AND r.status IN ('closed','cancelled')";
        elseif (in_array($status, ['draft', 'sent', 'part_awarded', 'awarded'], true)) { $where .= ' AND r.status = ?'; $params[] = $status; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (r.rfq_no LIKE ? OR r.title LIKE ? OR EXISTS (SELECT 1 FROM rfq_vendors rv JOIN parties p ON p.id = rv.supplier_id WHERE rv.rfq_id = r.id AND p.name LIKE ?))';
            array_push($params, "%$search%", "%$search%", "%$search%");
        }
        $where .= self::rfqScopeSql($request->user, 'r', 'q', $params);
        [$rows, $pg] = ListQuery::run($request,
            "r.id, r.rfq_no, r.title, r.needed_by, r.status, r.samples_needed, r.requisition_id, r.sent_at, r.created_at, q.req_no,
             (SELECT COUNT(*) FROM rfq_lines x WHERE x.rfq_id = r.id) AS line_count,
             (SELECT COUNT(*) FROM rfq_vendors v WHERE v.rfq_id = r.id) AS vendor_count,
             (SELECT COUNT(*) FROM rfq_vendors v WHERE v.rfq_id = r.id AND v.status = 'quoted') AS quoted_count,
             (SELECT COUNT(*) FROM rfq_lines x WHERE x.rfq_id = r.id AND x.awarded_supplier_id IS NOT NULL) AS awarded_lines",
            'FROM rfqs r LEFT JOIN purchase_requisitions q ON q.id = r.requisition_id' . $where,
            $params, self::SORT, 'date', 'desc');
        $cp = [];
        $cScope = self::rfqScopeSql($request->user, 'r', 'q', $cp);
        $c = Cast::counts('SELECT r.status AS k, COUNT(*) AS c FROM rfqs r LEFT JOIN purchase_requisitions q ON q.id = r.requisition_id WHERE 1 = 1' . $cScope . ' GROUP BY r.status', $cp);
        Response::paginated(Cast::rows($rows, [], ['samples_needed'], ['requisition_id', 'line_count', 'vendor_count', 'quoted_count', 'awarded_lines']), $pg, 200, ['summary' => ['counts' => [
            'all' => array_sum($c), 'draft' => $c['draft'] ?? 0, 'sent' => $c['sent'] ?? 0, 'part_awarded' => $c['part_awarded'] ?? 0, 'awarded' => $c['awarded'] ?? 0, 'closed' => ($c['closed'] ?? 0) + ($c['cancelled'] ?? 0),
        ]]]);
    }

    // GET /rfqs/{id}  (?vendor=<rfq_vendor id> narrows `vendors` to that one, for the vendor's letter)
    public function show(Request $request): void
    {
        $rfq = self::load((int)$request->param('id'));
        self::assertRfqScope($request, $rfq);
        Response::success($rfq);
    }

    /**
     * POST /rfqs  (Idempotency-Key required)
     * { title, needed_by?, requisition_id?, location_id?, notes?, supplier_ids: [], lines?: [{ variant_id, qty, requisition_line_id? }] }
     * With a requisition and no lines, the requisition's pending lines are used.
     */
    public function store(Request $request): void
    {
        $d = $this->read($request);
        if ($d['head']['location_id'] !== null) Scope::assert($request, (int)$d['head']['location_id'], 'the delivery location');
        Idempotency::run($request, 'rfqs.create', function () use ($request, $d) {
            $head = $d['head'] + ['rfq_no' => Sequence::next('rfq'), 'status' => 'draft', 'created_by' => (int)$request->user['user_id']];
            $id = Database::insert('rfqs', $head);
            $this->writeChildren($id, $d);
            Audit::log($request, 'rfq_created', 'rfqs', $id, null, ['rfq_no' => $head['rfq_no'], 'vendors' => count($d['suppliers']), 'lines' => count($d['lines'])]);
            return [self::load($id), 'RFQ ' . $head['rfq_no'] . ' saved as draft', 201];
        }, true);
    }

    // PUT /rfqs/{id} — a draft only.
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->read($request);
        if ($d['head']['location_id'] !== null) Scope::assert($request, (int)$d['head']['location_id'], 'the delivery location');
        $loaded = EditVersion::from($request->body());
        $r = Database::transaction(function () use ($request, $id, $d, $loaded) {
            $row = $this->lock($request, $id);
            if ($loaded !== null && (int)$row['version'] !== $loaded) throw EditVersion::conflict('RFQ ' . $row['rfq_no']);
            if ($row['status'] !== 'draft') throw AppException::invalidState('Only a draft RFQ can be edited (this one is ' . $row['status'] . ').');
            Database::update('rfqs', $d['head'] + ['version' => (int)$row['version'] + 1], ['id' => $id]);
            Database::execute('DELETE FROM rfq_vendors WHERE rfq_id = ?', [$id]);
            Database::execute('DELETE FROM rfq_lines WHERE rfq_id = ?', [$id]);
            $this->writeChildren($id, $d);
            Audit::log($request, 'rfq_updated', 'rfqs', $id);
            return self::load($id);
        });
        Response::success($r, 'RFQ saved');
    }

    // POST /rfqs/{id}/vendors { supplier_id } — invite one more vendor (draft, sent or part_awarded).
    public function addVendor(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $sid = $in->int('supplier_id', true, 1, PHP_INT_MAX, 'Supplier');
        $in->done();
        $r = Database::transaction(function () use ($request, $id, $sid) {
            $row = $this->lock($request, $id);
            if (!in_array($row['status'], ['draft', 'sent', 'part_awarded'], true)) throw AppException::invalidState('Suppliers can be added while the RFQ is a draft, sent or partially awarded.');
            self::assertSuppliers([$sid]);
            if (Database::value('SELECT 1 FROM rfq_vendors WHERE rfq_id = ? AND supplier_id = ?', [$id, $sid])) throw AppException::conflict('That supplier is already on this RFQ.');
            Database::insert('rfq_vendors', ['rfq_id' => $id, 'supplier_id' => $sid]);
            Audit::log($request, 'rfq_vendor_added', 'rfqs', $id, null, ['supplier_id' => $sid]);
            return self::load($id);
        });
        Response::success($r, 'Supplier added');
    }

    /** POST /rfqs/{id}/send — marks it sent and gives each vendor's WhatsApp message. */
    public function send(Request $request): void
    {
        $id = (int)$request->param('id');
        $r = Database::transaction(function () use ($request, $id) {
            $row = $this->lock($request, $id);
            if ($row['status'] !== 'draft') throw AppException::invalidState('This RFQ is already ' . $row['status'] . '.');
            if (!Database::value('SELECT 1 FROM rfq_lines WHERE rfq_id = ?', [$id])) throw AppException::validation(['lines' => 'Add at least one item before sending']);
            if (!Database::value('SELECT 1 FROM rfq_vendors WHERE rfq_id = ?', [$id])) throw AppException::validation(['supplier_ids' => 'Choose at least one supplier to ask']);
            Database::execute("UPDATE rfqs SET status = 'sent', sent_at = NOW(), version = version + 1 WHERE id = ?", [$id]);
            Audit::log($request, 'rfq_sent', 'rfqs', $id);
            return self::load($id);
        });
        $r['messages'] = self::messages($r);
        Response::success($r, 'RFQ ' . $r['rfq_no'] . ' sent');
    }

    /**
     * POST /rfqs/{id}/vendors/{vendorRowId}/quote
     * { valid_until?, lead_days?, freight?, payment_mode?, credit_days?, advance_pct?, payment_terms?, notes?, lines: [{ rfq_line_id, rate, discount_pct?, tax_rate?, remarks? }] }
     * Records the vendor's quote, or revises it (already-awarded line quotes are preserved on partially awarded RFQs).
     */
    public function quote(Request $request): void
    {
        $id = (int)$request->param('id');
        $rowId = (int)$request->param('vendorRowId');
        $in = new Input($request->body());
        $valid = $in->date('valid_until', false, 'Valid until');
        $lead = $in->int('lead_days', false, 0, 365, 'Lead days');
        $freight = $in->money('freight', false, true) ?? 0.0;
        $paymentMode = $in->enum('payment_mode', ['credit', 'advance', 'on_delivery'], false, null, 'Payment mode');
        $creditDays = $in->int('credit_days', false, 0, 365, 'Credit days');
        $advancePct = $in->num('advance_pct', false, 0, 100, 'Advance %');
        $terms = $in->str('payment_terms', false, 120);
        $notes = $in->str('notes', false, 255);
        $lines = [];
        foreach ($in->rows('lines', true, 200, 'quoted line') as $i => $raw) {
            $li = new Input($raw);
            $lines[] = [
                'rfq_line_id' => $li->int('rfq_line_id', true, 1, PHP_INT_MAX, 'RFQ line'), 'rate' => $li->money('rate', true, false, 9999999.99, 'Rate'),
                'discount_pct' => $li->num('discount_pct', false, 0, 100) ?? 0.0, 'tax_rate' => $li->num('tax_rate', false, 0, 28), 'remarks' => $li->str('remarks', false, 255),
            ];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        if ($paymentMode === 'advance' && ($advancePct === null || $advancePct < 1 || $advancePct > 100)) {
            throw AppException::validation(['advance_pct' => 'Enter advance % (1 to 100)']);
        }
        if ($paymentMode === 'on_delivery') {
            $creditDays = 0;
            $advancePct = null;
        } elseif ($paymentMode !== 'advance') {
            $advancePct = null;
        }
        if ($valid !== null && $valid < date('Y-m-d')) throw AppException::validation(['valid_until' => 'The quote is already past its valid-until date']);
        $r = Database::transaction(function () use ($request, $id, $rowId, $valid, $lead, $freight, $paymentMode, $creditDays, $advancePct, $terms, $notes, $lines) {
            $rfq = $this->lock($request, $id);
            $hasOpenLines = (bool)Database::value('SELECT 1 FROM rfq_lines WHERE rfq_id = ? AND awarded_supplier_id IS NULL LIMIT 1', [$id]);
            if (!in_array($rfq['status'], ['sent', 'part_awarded'], true) && !($rfq['status'] === 'awarded' && $hasOpenLines)) {
                throw AppException::invalidState($rfq['status'] === 'draft' ? 'Send the RFQ before recording quotes.' : 'This RFQ is ' . str_replace('_', ' ', $rfq['status']) . ', so quotes can no longer be changed.');
            }
            $rv = Database::fetch('SELECT * FROM rfq_vendors WHERE id = ? AND rfq_id = ? FOR UPDATE', [$rowId, $id]);
            if (!$rv) throw AppException::notFound('Supplier on this RFQ');
            $seen = [];
            $awardedLineIds = array_map('intval', Database::fetchColumn('SELECT id FROM rfq_lines WHERE rfq_id = ? AND awarded_supplier_id IS NOT NULL', [$id]));
            $awardedSet = array_fill_keys($awardedLineIds, true);
            $toWrite = [];
            foreach ($lines as $i => $l) {
                $rl = Database::fetch('SELECT rl.id, rl.variant_id FROM rfq_lines rl WHERE rl.id = ? AND rl.rfq_id = ?', [$l['rfq_line_id'], $id]);
                if (!$rl) throw AppException::validation(["lines.$i.rfq_line_id" => 'A line does not belong to this RFQ']);
                if (isset($seen[$l['rfq_line_id']])) throw AppException::validation(["lines.$i.rfq_line_id" => 'The same line is quoted twice']);
                $seen[$l['rfq_line_id']] = true;
                if (isset($awardedSet[$l['rfq_line_id']])) continue;
                $l['tax_rate'] ??= (float)(Database::value('SELECT i.tax_rate FROM items i JOIN item_variants v ON v.item_id = i.id WHERE v.id = ?', [(int)$rl['variant_id']]) ?? 0);
                $toWrite[] = $l;
            }
            if ($awardedLineIds) {
                Database::execute('DELETE FROM rfq_quotes WHERE rfq_vendor_id = ? AND rfq_line_id NOT IN (' . Database::placeholders($awardedLineIds) . ')', array_merge([$rowId], $awardedLineIds));
            } else {
                Database::execute('DELETE FROM rfq_quotes WHERE rfq_vendor_id = ?', [$rowId]);
            }
            foreach ($toWrite as $l) Database::insert('rfq_quotes', ['rfq_vendor_id' => $rowId] + $l);
            Database::update('rfq_vendors', [
                'status' => 'quoted', 'quoted_at' => date('Y-m-d H:i:s'), 'valid_until' => $valid, 'lead_days' => $lead, 'freight' => $freight,
                'payment_mode' => $paymentMode, 'credit_days' => $creditDays, 'advance_pct' => $advancePct, 'payment_terms' => $terms, 'notes' => $notes,
            ], ['id' => $rowId]);
            Audit::log($request, $rv['status'] === 'quoted' ? 'rfq_quote_revised' : 'rfq_quote_recorded', 'rfqs', $id, null, ['supplier_id' => (int)$rv['supplier_id'], 'lines' => count($toWrite)]);
            return self::load($id);
        });
        Response::success($r, 'Quote recorded');
    }

    // POST /rfqs/{id}/vendors/{vendorRowId}/decline { reason? }
    public function decline(Request $request): void
    {
        $id = (int)$request->param('id');
        $rowId = (int)$request->param('vendorRowId');
        $in = new Input($request->body());
        $reason = $in->str('reason', false, 255, 'Reason');
        $in->done();
        $r = Database::transaction(function () use ($request, $id, $rowId, $reason) {
            $rfq = $this->lock($request, $id);
            if (!in_array($rfq['status'], ['sent', 'part_awarded'], true)) throw AppException::invalidState('This RFQ is ' . str_replace('_', ' ', $rfq['status']) . '.');
            $rv = Database::fetch('SELECT * FROM rfq_vendors WHERE id = ? AND rfq_id = ? FOR UPDATE', [$rowId, $id]);
            if (!$rv) throw AppException::notFound('Supplier on this RFQ');
            if (Database::value('SELECT 1 FROM rfq_lines WHERE rfq_id = ? AND awarded_supplier_id = ?', [$id, (int)$rv['supplier_id']])) throw AppException::invalidState('This supplier already has lines awarded.');
            Database::execute('DELETE FROM rfq_quotes WHERE rfq_vendor_id = ?', [$rowId]);
            Database::update('rfq_vendors', ['status' => 'declined', 'notes' => $reason, 'quoted_at' => null, 'valid_until' => null, 'lead_days' => null, 'freight' => 0], ['id' => $rowId]);
            Audit::log($request, 'rfq_vendor_declined', 'rfqs', $id, null, ['supplier_id' => (int)$rv['supplier_id'], 'reason' => $reason]);
            return self::load($id);
        });
        Response::success($r, 'Marked as declined');
    }

    // GET /rfqs/{id}/compare
    public function compare(Request $request): void
    {
        $cmp = self::comparison((int)$request->param('id'));
        $row = Database::fetch('SELECT location_id, requisition_id, created_by FROM rfqs WHERE id = ?', [(int)$request->param('id')]);
        if ($row) self::assertRfqScope($request, $row);
        Response::success($cmp);
    }

    /**
     * POST /rfqs/{id}/award  (Idempotency-Key required)
     * { awards: [{ rfq_line_id, supplier_id, reason? }], reason?, location_id?, expected_date?, confirm_expired? }
     * One draft PO per vendor, at the rates they quoted. A line is awarded once.
     */
    public function award(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $awards = [];
        foreach ($in->rows('awards', true, 200, 'award') as $i => $raw) {
            $a = new Input($raw);
            $awards[] = [
                'rfq_line_id' => $a->int('rfq_line_id', true, 1),
                'supplier_id' => $a->int('supplier_id', true, 1),
                'reason' => $a->str('reason', false, 255, 'Reason'),
            ];
            $in->absorb($a, "awards.$i");
        }
        $topReason = $in->str('reason', false, 255, 'Reason');
        $locOverride = $in->int('location_id', false, 1);
        $eta = $in->date('expected_date', false, 'Expected arrival');
        $confirmExpired = $in->bool('confirm_expired');
        $in->done();
        Idempotency::run($request, 'rfqs.award', function () use ($request, $id, $awards, $topReason, $locOverride, $eta, $confirmExpired) {
            $rfq = $this->lock($request, $id);
            if (!in_array($rfq['status'], ['sent', 'part_awarded', 'awarded'], true)) throw AppException::invalidState('Only a sent or partially awarded RFQ can be awarded (this one is ' . str_replace('_', ' ', $rfq['status']) . ').');
            $reqId = $rfq['requisition_id'] !== null ? (int)$rfq['requisition_id'] : null;
            $req = $reqId !== null ? RequisitionController::lockAndReconcile($reqId) : null;
            $loc = $locOverride ?? ($rfq['location_id'] !== null ? (int)$rfq['location_id'] : null);
            if ($loc === null && $req) $loc = (int)$req['location_id'];
            if (!$loc) throw AppException::validation(['location_id' => 'Choose where the goods should be delivered']);
            PurchaseController::assertDeliveryLocation($loc);
            Scope::assert($request, $loc, 'the delivery location');

            $cmp = self::comparison($id);
            $cmpLines = array_column($cmp['lines'], null, 'rfq_line_id');
            $samplesNeeded = (bool)$rfq['samples_needed'];
            $today = date('Y-m-d');

            $validated = [];
            $seen = [];
            $awardedQty = [];
            foreach ($awards as $i => $a) {
                if (isset($seen[$a['rfq_line_id']])) throw AppException::validation(["awards.$i.rfq_line_id" => 'The same line is awarded twice']);
                $seen[$a['rfq_line_id']] = true;
                $rl = Database::fetch('SELECT * FROM rfq_lines WHERE id = ? AND rfq_id = ? FOR UPDATE', [$a['rfq_line_id'], $id]);
                if (!$rl) throw AppException::validation(["awards.$i.rfq_line_id" => 'A line does not belong to this RFQ']);
                $variant = Stock::variant((int)$rl['variant_id']);
                $label = $variant['label'];
                if ($rl['awarded_supplier_id'] !== null) throw AppException::validation(["awards.$i.rfq_line_id" => "$label is already awarded."]);
                $rl['plan_fabric_id'] = null;
                if ($rl['requisition_line_id'] !== null) {
                    $reqLineId = (int)$rl['requisition_line_id'];
                    $reqLine = Database::fetch(
                        'SELECT * FROM purchase_requisition_lines WHERE id = ? AND requisition_id = ? FOR UPDATE',
                        [$reqLineId, $reqId]
                    );
                    if (!$reqLine || (int)$reqLine['variant_id'] !== (int)$rl['variant_id']) {
                        throw AppException::validation(["awards.$i.rfq_line_id" => "$label does not match its requisition line."]);
                    }
                    if (!in_array($req['status'], ['approved', 'part_converted', 'converted'], true)) {
                        throw AppException::invalidState('This requisition is ' . str_replace('_', ' ', $req['status']) . '.');
                    }
                    $pending = max(0.0, RequisitionController::pending($reqLine) - ($awardedQty[$reqLineId] ?? 0.0));
                    if ((float)$rl['qty'] > $pending + 0.0005) {
                        throw AppException::validation(["awards.$i.rfq_line_id" => sprintf('%s: only %s %s is still pending on this requisition.', $label, Stock::fmt($pending), $variant['uom'])]);
                    }
                    $awardedQty[$reqLineId] = round(($awardedQty[$reqLineId] ?? 0.0) + (float)$rl['qty'], 3);
                    $rl['plan_fabric_id'] = $reqLine['plan_fabric_id'];
                }
                $rv = Database::fetch("SELECT rv.*, p.name AS supplier_name FROM rfq_vendors rv JOIN parties p ON p.id = rv.supplier_id WHERE rv.rfq_id = ? AND rv.supplier_id = ? AND rv.status = 'quoted'", [$id, $a['supplier_id']]);
                $q = $rv ? Database::fetch('SELECT * FROM rfq_quotes WHERE rfq_vendor_id = ? AND rfq_line_id = ?', [(int)$rv['id'], $a['rfq_line_id']]) : null;
                if (!$q) throw AppException::validation(["awards.$i.supplier_id" => "That supplier has not quoted for $label."]);
                if ($rv['valid_until'] !== null && $rv['valid_until'] < $today && !$confirmExpired) {
                    throw AppException::validation(["awards.$i.supplier_id" => "{$rv['supplier_name']}'s quote expired on {$rv['valid_until']}. Confirm awarding an expired quote or revise the quote first."]);
                }

                $sample = Database::fetch('SELECT * FROM rfq_samples WHERE rfq_vendor_id = ? AND rfq_line_id = ? ORDER BY round_no DESC, id DESC LIMIT 1', [(int)$rv['id'], (int)$rl['id']]);
                if ($sample && $sample['status'] === 'rejected') {
                    throw AppException::validation(["awards.$i.supplier_id" => "Cannot award $label: latest sample {$sample['sample_no']} was rejected."]);
                }
                $validated[] = [
                    'i' => $i, 'a' => $a, 'rl' => $rl, 'rv' => $rv, 'q' => $q,
                    'sample' => $sample, 'label' => $label, 'reason' => $a['reason'] ?? $topReason,
                ];
            }

            $bySupplier = [];
            foreach ($validated as $v) {
                $i = $v['i'];
                $a = $v['a'];
                $sample = $v['sample'];
                $label = $v['label'];
                $lineReason = $v['reason'];
                if ($samplesNeeded && (!$sample || $sample['status'] !== 'approved')) {
                    Permission::assert($request, 'purchase.approve');
                    if ($lineReason === null) {
                        throw AppException::validation(["awards.$i.reason" => "Give a reason to award $label without an approved sample."]);
                    }
                }
                $recId = $cmpLines[$a['rfq_line_id']]['recommended_supplier_id'] ?? null;
                if ($recId !== null && (int)$recId !== (int)$a['supplier_id'] && $lineReason === null) {
                    throw AppException::validation(["awards.$i.reason" => "Give a reason to award $label to someone other than the recommended supplier."]);
                }

                $bySupplier[$a['supplier_id']]['rv'] = $v['rv'];
                $bySupplier[$a['supplier_id']]['lines'][] = ['rl' => $v['rl'], 'q' => $v['q'], 'sample' => $sample, 'reason' => $lineReason, 'label' => $label];
            }
            $made = [];
            foreach ($bySupplier as $sid => $g) {
                $rv = $g['rv'];
                // Freight is the vendor's for the whole quote; a PO carries the share of the lines awarded to them.
                $quotedValue = (float)Database::value('SELECT COALESCE(SUM(x.qty * q.rate * (1 - q.discount_pct / 100)),0) FROM rfq_quotes q JOIN rfq_lines x ON x.id = q.rfq_line_id WHERE q.rfq_vendor_id = ?', [(int)$rv['id']]);
                $awardedValue = 0.0;
                $lines = [];
                $reasonNotes = [];
                foreach ($g['lines'] as $x) {
                    $awardedValue += (float)$x['rl']['qty'] * PurchaseRates::net((float)$x['q']['rate'], (float)$x['q']['discount_pct']);
                    $poLine = [
                        'variant_id' => (int)$x['rl']['variant_id'], 'qty' => (float)$x['rl']['qty'], 'rate' => (float)$x['q']['rate'], 'discount_pct' => (float)$x['q']['discount_pct'],
                        'tax_rate' => (float)$x['q']['tax_rate'], 'requisition_line_id' => $x['rl']['requisition_line_id'] !== null ? (int)$x['rl']['requisition_line_id'] : null,
                        'plan_fabric_id' => $x['rl']['plan_fabric_id'] !== null ? (int)$x['rl']['plan_fabric_id'] : null,
                        'plan_id' => ($x['rl']['plan_fabric_id'] === null && $x['rl']['requisition_line_id'] !== null && !empty($req['plan_id'])) ? (int)$req['plan_id'] : null,
                    ];
                    if ($x['sample'] && $x['sample']['status'] === 'approved') {
                        $poLine['rfq_sample_id'] = (int)$x['sample']['id'];
                    }
                    if ($x['reason'] !== null) $reasonNotes[] = $x['label'] . ': ' . $x['reason'];
                    $lines[] = $poLine;
                }
                $freight = $quotedValue > 0 ? round((float)$rv['freight'] * $awardedValue / $quotedValue, 2) : 0.0;
                $sup = Database::fetch('SELECT lead_days FROM parties WHERE id = ?', [$sid]);
                $lead = $rv['lead_days'] !== null ? (int)$rv['lead_days'] : PurchaseController::leadDays($sup);
                $notes = 'Awarded from ' . $rfq['rfq_no'] . ' (' . $rfq['title'] . ')';
                if ($reasonNotes) $notes .= "\nAward reason: " . implode('; ', array_unique($reasonNotes));
                $poHeader = [
                    'supplier_id' => $sid, 'location_id' => $loc, 'expected_date' => $eta ?? date('Y-m-d', strtotime("+$lead days")),
                    'payment_terms' => $rv['payment_terms'], 'freight' => $freight, 'notes' => mb_substr($notes, 0, 2000), 'rfq_id' => $id,
                ];
                if (!empty($rv['payment_mode'])) $poHeader['payment_mode'] = $rv['payment_mode'];
                if ($rv['credit_days'] !== null) $poHeader['credit_days'] = (int)$rv['credit_days'];
                if ($rv['advance_pct'] !== null) $poHeader['advance_pct'] = (float)$rv['advance_pct'];
                $poId = PurchaseController::createDraft($request, $poHeader, $lines);
                foreach ($g['lines'] as $x) Database::execute('UPDATE rfq_lines SET awarded_supplier_id = ?, po_id = ?, award_reason = ? WHERE id = ?', [$sid, $poId, $x['reason'], (int)$x['rl']['id']]);
                $made[] = $poId;
            }
            $unawarded = (int)Database::value('SELECT COUNT(*) FROM rfq_lines WHERE rfq_id = ? AND awarded_supplier_id IS NULL', [$id]);
            $nextStatus = $unawarded > 0 ? 'part_awarded' : 'awarded';
            Database::execute('UPDATE rfqs SET status = ?, awarded_at = NOW(), location_id = ?, version = version + 1 WHERE id = ?', [$nextStatus, $loc, $id]);
            RequisitionController::resync(array_map('intval', Database::fetchColumn('SELECT requisition_line_id FROM rfq_lines WHERE rfq_id = ? AND requisition_line_id IS NOT NULL', [$id])));
            Audit::log($request, 'rfq_awarded', 'rfqs', $id, null, ['pos' => $made, 'lines' => count($awards), 'status' => $nextStatus, 'confirm_expired' => $confirmExpired]);
            $out = self::load($id);
            $out['purchase_orders'] = array_map(fn($p) => ['id' => $p, 'po_no' => Database::value('SELECT po_no FROM purchase_orders WHERE id = ?', [$p])], $made);
            return [$out, count($made) . ' draft PO' . (count($made) === 1 ? '' : 's') . ' created from ' . $rfq['rfq_no'], 201];
        }, true);
    }

    // POST /rfqs/{id}/close { reason } — nobody chosen (or close the unawarded remainder).  POST /rfqs/{id}/cancel { reason } — before any award.
    public function close(Request $request): void
    {
        $this->finish($request, 'closed', ['sent', 'part_awarded']);
    }

    public function cancel(Request $request): void
    {
        $this->finish($request, 'cancelled', ['draft', 'sent']);
    }

    // ── Samples (V3-3) ───────────────────────────────────────────────────────

    /** POST /rfqs/{id}/samples { rfq_vendor_id, rfq_line_id, requested_on?, sample_ref?, notes? } */
    public function requestSample(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $rvId = $in->int('rfq_vendor_id', true, 1, PHP_INT_MAX, 'Supplier');
        $rlId = $in->int('rfq_line_id', true, 1, PHP_INT_MAX, 'RFQ line');
        $reqOn = $in->date('requested_on', false, 'Requested date');
        $sampleRef = $in->str('sample_ref', false, 80, 'Sample reference');
        $notes = $in->str('notes', false, 255, 'Notes');
        $in->done();
        Idempotency::run($request, 'rfqs.request_sample', function () use ($request, $id, $rvId, $rlId, $reqOn, $sampleRef, $notes) {
            $rfq = $this->lock($request, $id);
            if (!in_array($rfq['status'], ['sent', 'part_awarded', 'awarded'], true)) {
                throw AppException::invalidState($rfq['status'] === 'draft' ? 'Send the RFQ before requesting samples.' : 'This RFQ is ' . str_replace('_', ' ', $rfq['status']) . '.');
            }
            $rv = Database::fetch('SELECT * FROM rfq_vendors WHERE id = ? AND rfq_id = ? FOR UPDATE', [$rvId, $id]);
            if (!$rv) throw AppException::validation(['rfq_vendor_id' => 'That supplier is not on this RFQ']);
            if ($rv['status'] === 'declined') throw AppException::invalidState('This supplier declined the RFQ.');
            $rl = Database::fetch('SELECT * FROM rfq_lines WHERE id = ? AND rfq_id = ?', [$rlId, $id]);
            if (!$rl) throw AppException::validation(['rfq_line_id' => 'That line does not belong to this RFQ']);
            $latest = Database::fetch('SELECT id, round_no, status FROM rfq_samples WHERE rfq_vendor_id = ? AND rfq_line_id = ? ORDER BY round_no DESC, id DESC LIMIT 1 FOR UPDATE', [$rvId, $rlId]);
            if ($latest && $latest['status'] !== 'rejected') {
                throw AppException::conflict('A sample is already active for this supplier and item (only rejected samples can be retried).');
            }
            $roundNo = $latest ? ((int)$latest['round_no'] + 1) : 1;
            $no = Sequence::next('rfq_sample');
            $sampleId = Database::insert('rfq_samples', [
                'rfq_id' => $id,
                'rfq_vendor_id' => $rvId,
                'rfq_line_id' => $rlId,
                'round_no' => $roundNo,
                'sample_no' => $no,
                'status' => 'requested',
                'sample_ref' => $sampleRef,
                'requested_on' => $reqOn ?? date('Y-m-d'),
                'notes' => $notes,
                'created_by' => (int)$request->user['user_id'],
            ]);
            Audit::log($request, 'rfq_sample_requested', 'rfq_samples', $sampleId, null, ['rfq_id' => $id, 'sample_no' => $no, 'round_no' => $roundNo, 'rfq_vendor_id' => $rvId, 'rfq_line_id' => $rlId]);
            return [self::loadSample($sampleId), "Sample $no" . ($roundNo > 1 ? " (round $roundNo)" : '') . ' requested', 201];
        }, true);
    }

    /** POST /rfq-samples/{id}/receive { sample_ref?, received_on?, notes? } */
    public function receiveSample(Request $request): void
    {
        $sampleId = (int)$request->param('id');
        $in = new Input($request->body());
        $sampleRef = $in->str('sample_ref', false, 80, 'Sample reference');
        $receivedOn = $in->date('received_on', false, 'Received date');
        $notes = $in->str('notes', false, 255, 'Notes');
        $in->done();
        Idempotency::run($request, 'rfq_samples.receive', function () use ($request, $sampleId, $sampleRef, $receivedOn, $notes) {
            $s = Database::fetch('SELECT * FROM rfq_samples WHERE id = ? FOR UPDATE', [$sampleId]);
            if (!$s) throw AppException::notFound('Sample');
            $rfq = $this->lock($request, (int)$s['rfq_id']);
            if (in_array($rfq['status'], ['closed', 'cancelled'], true)) {
                throw AppException::invalidState('This RFQ is ' . $rfq['status'] . '.');
            }
            if ($s['status'] !== 'requested') {
                throw AppException::invalidState("Sample {$s['sample_no']} is already {$s['status']}.");
            }
            Database::update('rfq_samples', [
                'status' => 'received',
                'sample_ref' => $sampleRef ?? $s['sample_ref'],
                'received_on' => $receivedOn ?? date('Y-m-d'),
                'notes' => $notes ?? $s['notes'],
            ], ['id' => $sampleId]);
            Audit::log($request, 'rfq_sample_received', 'rfq_samples', $sampleId, ['status' => 'requested'], ['status' => 'received', 'sample_ref' => $sampleRef ?? $s['sample_ref']]);
            return [self::loadSample($sampleId), "Sample {$s['sample_no']} received"];
        }, true);
    }

    /** POST /rfq-samples/{id}/check { checks: [{ criterion, value?, ok }], score (1-5), notes?, decision: approved|rejected } */
    public function checkSample(Request $request): void
    {
        $sampleId = (int)$request->param('id');
        $in = new Input($request->body());
        $decision = $in->enum('decision', ['approved', 'rejected'], true, null, 'Decision');
        $score = $in->int('score', true, 1, 5, 'Score');
        $notes = $in->str('notes', false, 255, 'Notes');
        $checks = [];
        foreach ($in->rows('checks', false, 30, 'check') as $i => $raw) {
            $ci = new Input($raw);
            $checks[] = [
                'criterion' => $ci->str('criterion', true, 60, 'Criterion'),
                'value' => $ci->str('value', false, 80, 'Value'),
                'ok' => $ci->bool('ok', true),
            ];
            $in->absorb($ci, "checks.$i");
        }
        $in->done();
        if ($decision === 'rejected' && $notes === null) {
            throw AppException::validation(['notes' => 'Give a reason when rejecting a sample']);
        }
        Idempotency::run($request, 'rfq_samples.check', function () use ($request, $sampleId, $decision, $score, $notes, $checks) {
            $s = Database::fetch('SELECT * FROM rfq_samples WHERE id = ? FOR UPDATE', [$sampleId]);
            if (!$s) throw AppException::notFound('Sample');
            $rfq = $this->lock($request, (int)$s['rfq_id']);
            if (in_array($rfq['status'], ['closed', 'cancelled'], true)) {
                throw AppException::invalidState('This RFQ is ' . $rfq['status'] . '.');
            }
            if ($s['status'] !== 'received') {
                throw AppException::invalidState($s['status'] === 'requested'
                    ? "Mark sample {$s['sample_no']} as received before checking it."
                    : "Sample {$s['sample_no']} is already {$s['status']}.");
            }
            $json = json_encode($checks, JSON_UNESCAPED_UNICODE);
            Database::update('rfq_samples', [
                'status' => $decision,
                'score' => $score,
                'checks' => $json,
                'notes' => $notes,
                'checked_by' => (int)$request->user['user_id'],
                'checked_at' => date('Y-m-d H:i:s'),
            ], ['id' => $sampleId]);
            Audit::log($request, 'rfq_sample_' . $decision, 'rfq_samples', $sampleId, ['status' => 'received'], ['status' => $decision, 'score' => $score, 'notes' => $notes]);
            return [self::loadSample($sampleId), "Sample {$s['sample_no']} $decision"];
        }, true);
    }

    public static function loadSample(int $sampleId): array
    {
        $s = Database::fetch(
            "SELECT s.*, rv.supplier_id, p.name AS supplier_name, " . Stock::LABEL_SQL . " AS label, i.item_type, u.name AS checked_by_name,
                    (SELECT f.id FROM files f WHERE f.entity_type = 'rfq_sample' AND f.entity_id = s.id AND f.deleted_at IS NULL ORDER BY f.id DESC LIMIT 1) AS photo_id,
                    (SELECT COUNT(*) FROM files f WHERE f.entity_type = 'rfq_sample' AND f.entity_id = s.id AND f.deleted_at IS NULL) AS photo_count
               FROM rfq_samples s
               JOIN rfq_vendors rv ON rv.id = s.rfq_vendor_id
               JOIN parties p ON p.id = rv.supplier_id
               JOIN rfq_lines rl ON rl.id = s.rfq_line_id
               JOIN item_variants v ON v.id = rl.variant_id
               JOIN items i ON i.id = v.item_id
               LEFT JOIN users u ON u.user_id = s.checked_by
              WHERE s.id = ?",
            [$sampleId]
        );
        if (!$s) throw AppException::notFound('Sample');
        $s = Cast::row($s, [], [], ['id', 'rfq_id', 'rfq_vendor_id', 'rfq_line_id', 'supplier_id', 'round_no', 'score', 'checked_by', 'created_by', 'photo_id', 'photo_count']);
        $s['sample_criteria'] = self::sampleCriteriaFor((string)$s['item_type']);
        $rawChecks = $s['checks'] ? (json_decode((string)$s['checks'], true) ?: []) : [];
        $s['checks'] = self::enrichChecks($rawChecks, $s['sample_criteria']);
        return $s;
    }

    private function finish(Request $request, string $to, array $from): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        $r = Database::transaction(function () use ($request, $id, $to, $from, $reason) {
            $row = $this->lock($request, $id);
            if (!in_array($row['status'], $from, true)) throw AppException::invalidState('This RFQ is ' . str_replace('_', ' ', $row['status']) . ', so it cannot be ' . $to . '.');
            $hasAwarded = (bool)Database::value('SELECT 1 FROM rfq_lines WHERE rfq_id = ? AND awarded_supplier_id IS NOT NULL LIMIT 1', [$id]);
            if ($to === 'cancelled' && $hasAwarded) throw AppException::invalidState('Lines of this RFQ are already awarded.');
            if ($to === 'closed' && $hasAwarded) {
                $unawarded = (int)Database::value('SELECT COUNT(*) FROM rfq_lines WHERE rfq_id = ? AND awarded_supplier_id IS NULL', [$id]);
                if ($unawarded === 0) throw AppException::invalidState('All lines of this RFQ are already awarded.');
            }
            Database::execute('UPDATE rfqs SET status = ?, close_reason = ?, version = version + 1 WHERE id = ?', [$to, $reason, $id]);
            Audit::log($request, 'rfq_' . $to, 'rfqs', $id, ['status' => $row['status']], ['reason' => $reason]);
            return self::load($id);
        });
        Response::success($r, 'RFQ ' . $to);
    }

    // ── Internals ────────────────────────────────────────────────────────────

    public static function load(int $id): array
    {
        $r = Database::fetch(
            'SELECT r.*, q.req_no, l.name AS location_name, u.name AS created_by_name FROM rfqs r LEFT JOIN purchase_requisitions q ON q.id = r.requisition_id
               LEFT JOIN locations l ON l.id = r.location_id LEFT JOIN users u ON u.user_id = r.created_by WHERE r.id = ?', [$id]
        );
        if (!$r) throw AppException::notFound('RFQ');
        $r = Cast::row($r, [], ['samples_needed'], ['requisition_id', 'location_id', 'version', 'created_by']);
        $lines = Cast::rows(Database::fetchAll(
            'SELECT x.*, ' . Stock::LABEL_SQL . ' AS label, v.variant_sku, i.uom, i.item_type, s.name AS awarded_supplier_name, po.po_no FROM rfq_lines x
               JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN parties s ON s.id = x.awarded_supplier_id LEFT JOIN purchase_orders po ON po.id = x.po_id
              WHERE x.rfq_id = ? ORDER BY x.id', [$id]
        ), ['qty'], [], ['id', 'rfq_id', 'variant_id', 'requisition_line_id', 'awarded_supplier_id', 'po_id']);
        $criteriaByLine = [];
        foreach ($lines as &$line) {
            $line['sample_criteria'] = self::sampleCriteriaFor((string)$line['item_type']);
            $criteriaByLine[(int)$line['id']] = $line['sample_criteria'];
        }
        unset($line);
        $r['lines'] = $lines;
        $vendors = Database::fetchAll(
            'SELECT rv.*, p.name AS supplier_name, p.code AS supplier_code, p.mobile, p.city, p.gstin FROM rfq_vendors rv JOIN parties p ON p.id = rv.supplier_id WHERE rv.rfq_id = ? ORDER BY rv.id', [$id]
        );
        foreach ($vendors as &$v) {
            $v['quotes'] = Cast::rows(Database::fetchAll('SELECT rfq_line_id, rate, discount_pct, tax_rate, remarks FROM rfq_quotes WHERE rfq_vendor_id = ?', [(int)$v['id']]), ['rate', 'discount_pct', 'tax_rate'], [], ['rfq_line_id']);
            $v['expired'] = $v['valid_until'] !== null && $v['valid_until'] < date('Y-m-d');
        }
        unset($v);
        $r['vendors'] = Cast::rows($vendors, ['freight', 'advance_pct'], ['expired'], ['id', 'rfq_id', 'supplier_id', 'lead_days', 'credit_days']);
        $samples = Cast::rows(Database::fetchAll(
            "SELECT s.*, rv.supplier_id, u.name AS checked_by_name,
                    (SELECT f.id FROM files f WHERE f.entity_type = 'rfq_sample' AND f.entity_id = s.id AND f.deleted_at IS NULL ORDER BY f.id DESC LIMIT 1) AS photo_id,
                    (SELECT COUNT(*) FROM files f WHERE f.entity_type = 'rfq_sample' AND f.entity_id = s.id AND f.deleted_at IS NULL) AS photo_count
               FROM rfq_samples s
               JOIN rfq_vendors rv ON rv.id = s.rfq_vendor_id
               LEFT JOIN users u ON u.user_id = s.checked_by
              WHERE s.rfq_id = ? ORDER BY s.round_no ASC, s.id ASC", [$id]
        ), [], [], ['id', 'rfq_id', 'rfq_vendor_id', 'rfq_line_id', 'supplier_id', 'round_no', 'score', 'checked_by', 'created_by', 'photo_id', 'photo_count']);
        foreach ($samples as &$sp) {
            $rawChecks = $sp['checks'] ? (json_decode((string)$sp['checks'], true) ?: []) : [];
            $sp['checks'] = self::enrichChecks($rawChecks, $criteriaByLine[(int)$sp['rfq_line_id']] ?? []);
        }
        unset($sp);
        $r['samples'] = $samples;
        $r['pos'] = Cast::rows(Database::fetchAll('SELECT id, po_no, status, total, supplier_id FROM purchase_orders WHERE rfq_id = ? ORDER BY id DESC', [$id]), ['total'], [], ['supplier_id']);
        return $r;
    }

    /** Quality-check criteria for an item type (drives both sample dialog and API checks). */
    public static function sampleCriteriaFor(string $itemType): array
    {
        if ($itemType === 'fabric') {
            return [
                ['key' => 'gsm', 'label' => 'GSM', 'needs_value' => true, 'placeholder' => 'e.g. 220'],
                ['key' => 'width', 'label' => 'Width', 'needs_value' => true, 'placeholder' => 'e.g. 58"'],
                ['key' => 'colour', 'label' => 'Colour match', 'needs_value' => false],
                ['key' => 'shrinkage', 'label' => 'Shrinkage after wash', 'needs_value' => true, 'placeholder' => 'e.g. 1.5%'],
                ['key' => 'feel', 'label' => 'Hand feel', 'needs_value' => false],
            ];
        }
        return [
            ['key' => 'size', 'label' => 'Size', 'needs_value' => true, 'placeholder' => 'e.g. 32 mm'],
            ['key' => 'material', 'label' => 'Material', 'needs_value' => false],
            ['key' => 'finish', 'label' => 'Finish', 'needs_value' => false],
            ['key' => 'packing', 'label' => 'Packing', 'needs_value' => false],
        ];
    }

    /** Attach human-readable criterion labels to stored sample check rows. */
    public static function enrichChecks(array $checks, array $criteria): array
    {
        $labels = [];
        foreach ($criteria as $cr) {
            if (isset($cr['key'], $cr['label'])) {
                $labels[(string)$cr['key']] = (string)$cr['label'];
            }
        }
        $out = [];
        foreach ($checks as $c) {
            if (!is_array($c) || !isset($c['criterion'])) continue;
            $key = (string)$c['criterion'];
            $out[] = [
                'criterion' => $key,
                'label'     => $c['label'] ?? ($labels[$key] ?? ucfirst($key)),
                'value'     => $c['value'] ?? null,
                'ok'        => (bool)($c['ok'] ?? false),
            ];
        }
        return $out;
    }

    /** Lines × vendors: net rate, landed rate (net + GST + freight share/unit), sample, lowest_price, best_quality, recommended. */
    public static function comparison(int $id): array
    {
        $rfq = self::load($id);
        $today = date('Y-m-d');
        $samplesNeeded = (bool)$rfq['samples_needed'];
        $criteriaByLine = [];
        foreach ($rfq['lines'] as $l) {
            $criteriaByLine[(int)$l['id']] = $l['sample_criteria'] ?? [];
        }
        $sampleMap = [];
        foreach ($rfq['samples'] as $sp) {
            $sampleMap[$sp['rfq_vendor_id']][$sp['rfq_line_id']] = [
                'id' => $sp['id'],
                'sample_no' => $sp['sample_no'],
                'round_no' => (int)($sp['round_no'] ?? 1),
                'status' => $sp['status'],
                'score' => $sp['score'],
                'sample_ref' => $sp['sample_ref'],
                'notes' => $sp['notes'],
                'checks' => self::enrichChecks($sp['checks'] ?? [], $criteriaByLine[(int)$sp['rfq_line_id']] ?? []),
                'checked_by_name' => $sp['checked_by_name'] ?? null,
                'checked_at' => $sp['checked_at'] ?? null,
                'received_on' => $sp['received_on'] ?? null,
                'photo_id' => $sp['photo_id'] ?? null,
                'photo_count' => (int)($sp['photo_count'] ?? 0),
            ];
        }
        $totals = [];
        foreach ($rfq['vendors'] as $v) {
            $net = 0.0;
            foreach ($v['quotes'] as $q) {
                $line = null;
                foreach ($rfq['lines'] as $l) if ($l['id'] === $q['rfq_line_id']) $line = $l;
                if ($line) $net += $line['qty'] * PurchaseRates::net($q['rate'], $q['discount_pct']);
            }
            $totals[$v['id']] = $net;
        }
        $lines = [];
        $summary = [];
        foreach ($rfq['vendors'] as $v) $summary[$v['id']] = ['rfq_vendor_id' => $v['id'], 'supplier_id' => $v['supplier_id'], 'name' => $v['supplier_name'], 'status' => $v['status'], 'lead_days' => $v['lead_days'],
            'valid_until' => $v['valid_until'], 'expired' => $v['expired'], 'freight' => $v['freight'], 'payment_mode' => $v['payment_mode'] ?? null, 'credit_days' => $v['credit_days'] ?? null, 'advance_pct' => $v['advance_pct'] ?? null, 'payment_terms' => $v['payment_terms'], 'lines_quoted' => 0, 'goods' => 0.0, 'tax' => 0.0, 'lowest_lines' => 0];
        foreach ($rfq['lines'] as $l) {
            $cells = [];
            foreach ($rfq['vendors'] as $v) {
                if ($v['status'] !== 'quoted') continue;
                foreach ($v['quotes'] as $q) {
                    if ($q['rfq_line_id'] !== $l['id']) continue;
                    $net = PurchaseRates::net($q['rate'], $q['discount_pct']);
                    $amount = round($l['qty'] * $net, 2);
                    $gstPerUnit = round($net * (float)$q['tax_rate'] / 100, 4);
                    $freightShare = $totals[$v['id']] > 0 ? (float)$v['freight'] * $amount / $totals[$v['id']] : 0.0;
                    $perUnit = $l['qty'] > 0 ? round($freightShare / $l['qty'], 4) : 0.0;
                    $landedRate = round($net + $gstPerUnit + $perUnit, 4);
                    $sp = $sampleMap[$v['id']][$l['id']] ?? null;
                    $cells[] = [
                        'rfq_vendor_id' => $v['id'], 'supplier_id' => $v['supplier_id'], 'supplier_name' => $v['supplier_name'], 'rate' => $q['rate'], 'discount_pct' => $q['discount_pct'], 'net_rate' => $net,
                        'tax_rate' => $q['tax_rate'], 'gst_per_unit' => $gstPerUnit, 'freight_per_unit' => $perUnit, 'landed_rate' => $landedRate, 'amount' => $amount,
                        'lead_days' => $v['lead_days'], 'payment_terms' => $v['payment_terms'],
                        'valid_until' => $v['valid_until'], 'expired' => $v['valid_until'] !== null && $v['valid_until'] < $today, 'remarks' => $q['remarks'],
                        'sample' => $sp,
                        'lowest' => false, 'lowest_price' => false, 'best_quality' => false, 'recommended' => false, 'fastest' => false,
                        'awarded' => $l['awarded_supplier_id'] === $v['supplier_id'],
                    ];
                    $s = &$summary[$v['id']];
                    $s['lines_quoted']++;
                    $s['goods'] += $amount;
                    $s['tax'] += round($amount * $q['tax_rate'] / 100, 2);
                    unset($s);
                }
            }
            $live = array_values(array_filter($cells, fn($c) => !$c['expired']));
            $recSupplierId = null;
            $lowPriceSupplierId = null;
            if ($live) {
                $min = min(array_column($live, 'landed_rate'));
                $leads = array_filter(array_column($live, 'lead_days'), fn($x) => $x !== null);
                $fast = $leads ? min($leads) : null;
                $approvedScores = array_values(array_filter(array_map(
                    fn($c) => ($c['sample'] !== null && $c['sample']['status'] === 'approved' && $c['sample']['score'] !== null) ? (int)$c['sample']['score'] : null,
                    $live
                ), fn($x) => $x !== null));
                $maxScore = $approvedScores ? max($approvedScores) : null;

                $pool = $samplesNeeded
                    ? array_values(array_filter($live, fn($c) => $c['sample'] !== null && $c['sample']['status'] === 'approved'))
                    : array_values(array_filter($live, fn($c) => ($c['sample']['status'] ?? null) !== 'rejected'));
                if ($pool) {
                    usort($pool, function ($a, $b) {
                        $diff = $a['landed_rate'] <=> $b['landed_rate'];
                        if (abs($a['landed_rate'] - $b['landed_rate']) >= 0.00005) return $diff;
                        $sa = (int)($a['sample']['score'] ?? 0);
                        $sb = (int)($b['sample']['score'] ?? 0);
                        if ($sa !== $sb) return $sb <=> $sa;
                        $la = $a['lead_days'] ?? PHP_INT_MAX;
                        $lb = $b['lead_days'] ?? PHP_INT_MAX;
                        if ($la !== $lb) return $la <=> $lb;
                        return $a['rfq_vendor_id'] <=> $b['rfq_vendor_id'];
                    });
                    $recSupplierId = (int)$pool[0]['supplier_id'];
                }

                foreach ($cells as &$c) {
                    if ($c['expired']) continue;
                    $isLowest = abs($c['landed_rate'] - $min) < 0.00005;
                    $c['lowest'] = $isLowest;
                    $c['lowest_price'] = $isLowest;
                    if ($isLowest && $lowPriceSupplierId === null) $lowPriceSupplierId = (int)$c['supplier_id'];
                    $c['fastest'] = $fast !== null && $c['lead_days'] === $fast && count($live) > 1;
                    $c['best_quality'] = $maxScore !== null && $c['sample'] !== null && $c['sample']['status'] === 'approved' && (int)$c['sample']['score'] === $maxScore;
                    $c['recommended'] = $recSupplierId !== null && (int)$c['supplier_id'] === $recSupplierId;
                    if ($c['lowest']) $summary[$c['rfq_vendor_id']]['lowest_lines']++;
                }
                unset($c);
            }
            $lines[] = [
                'rfq_line_id' => $l['id'], 'variant_id' => $l['variant_id'], 'label' => $l['label'], 'uom' => $l['uom'], 'item_type' => $l['item_type'], 'qty' => $l['qty'],
                'awarded_supplier_id' => $l['awarded_supplier_id'], 'awarded_supplier_name' => $l['awarded_supplier_name'], 'award_reason' => $l['award_reason'], 'po_no' => $l['po_no'],
                'recommended_supplier_id' => $recSupplierId, 'lowest_price_supplier_id' => $lowPriceSupplierId, 'sample_criteria' => $l['sample_criteria'], 'quotes' => $cells,
            ];
        }
        $vendors = [];
        foreach ($summary as $s) {
            $s['goods'] = round($s['goods'], 2);
            $s['tax'] = round($s['tax'], 2);
            $s['total'] = round($s['goods'] + $s['tax'] + (float)$s['freight'], 2);
            $s['covers_all'] = $s['status'] === 'quoted' && $s['lines_quoted'] === count($rfq['lines']);
            $vendors[] = $s;
        }
        return ['id' => $rfq['id'], 'rfq_no' => $rfq['rfq_no'], 'title' => $rfq['title'], 'status' => $rfq['status'], 'needed_by' => $rfq['needed_by'], 'samples_needed' => $samplesNeeded, 'lines' => $lines, 'vendors' => $vendors];
    }

    /** One message per vendor: the text, their number and a wa.me link. */
    private static function messages(array $rfq): array
    {
        $shop = (string)(Settings::get('business_name', '') ?: Settings::get('shop_name', '') ?: 'RV Clothing');
        $out = [];
        foreach ($rfq['vendors'] as $v) {
            $items = [];
            foreach ($rfq['lines'] as $i => $l) $items[] = ($i + 1) . '. ' . $l['label'] . ' - ' . rtrim(rtrim(number_format($l['qty'], 3, '.', ''), '0'), '.') . ' ' . $l['uom'];
            $text = "Hello {$v['supplier_name']},\nRequest for quotation {$rfq['rfq_no']} from $shop.\n" . implode("\n", $items)
                . ($rfq['needed_by'] ? "\nNeeded by: {$rfq['needed_by']}" : '')
                . "\nPlease send your rate, GST, lead time, freight and how long the rate is valid."
                . ($rfq['samples_needed'] ? "\nPlease send a sample / swatch of each item with your quote." : '')
                . ' Thank you.';
            $phone = preg_replace('/\D/', '', (string)($v['mobile'] ?? ''));
            $out[] = ['rfq_vendor_id' => $v['id'], 'supplier_id' => $v['supplier_id'], 'name' => $v['supplier_name'], 'phone' => $phone ?: null, 'text' => $text,
                'wa_url' => $phone ? 'https://wa.me/91' . substr($phone, -10) . '?text=' . rawurlencode($text) : null];
        }
        return $out;
    }

    private function writeChildren(int $id, array $d): void
    {
        foreach ($d['lines'] as $l) Database::insert('rfq_lines', ['rfq_id' => $id] + $l);
        foreach ($d['suppliers'] as $s) Database::insert('rfq_vendors', ['rfq_id' => $id, 'supplier_id' => $s]);
    }

    private static function assertSuppliers(array $ids): void
    {
        foreach ($ids as $sid) {
            $p = Database::fetch('SELECT is_supplier, is_active FROM parties WHERE id = ?', [$sid]);
            if (!$p || !(int)$p['is_supplier'] || !(int)$p['is_active']) throw AppException::validation(['supplier_ids' => 'Every supplier must be an active contact marked as supplier']);
        }
    }

    /** @return array{head: array, lines: array, suppliers: int[]} */
    private function read(Request $request): array
    {
        $in = new Input($request->body());
        $reqId = $in->int('requisition_id', false, 1);
        $title = $in->str('title', false, 160, 'Title');
        $head = [
            'needed_by'      => $in->date('needed_by', false, 'Needed by'),
            'location_id'    => $in->int('location_id', false, 1),
            'notes'          => $in->str('notes', false, 2000),
            'requisition_id' => $reqId,
            'samples_needed' => $in->bool('samples_needed', true) ? 1 : 0,
        ];
        $suppliers = $in->ids('supplier_ids', false, 50, 'supplier');
        $lines = [];
        foreach ($in->rows('lines', false, 200, 'item') as $i => $raw) {
            $li = new Input($raw);
            $lines[] = ['variant_id' => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item'), 'qty' => $li->qty('qty', true, false, 'Qty'), 'requisition_line_id' => $li->int('requisition_line_id', false, 1)];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        if ($reqId !== null) {
            $req = Database::fetch('SELECT id, req_no, status, location_id, needed_by FROM purchase_requisitions WHERE id = ?', [$reqId]);
            if (!$req) throw AppException::validation(['requisition_id' => 'Requisition not found']);
            if (!in_array($req['status'], ['approved', 'part_converted'], true)) throw AppException::validation(['requisition_id' => 'Ask for quotes only on an approved requisition (this one is ' . str_replace('_', ' ', $req['status']) . ').']);
            $head['location_id'] ??= (int)$req['location_id'];
            $head['needed_by'] ??= $req['needed_by'];
            $title ??= 'Quotes for ' . $req['req_no'];
            if (!$lines) {
                foreach (Database::fetchAll('SELECT id, variant_id, qty - ordered_qty - closed_qty - covered_qty AS pending FROM purchase_requisition_lines WHERE requisition_id = ?', [$reqId]) as $x) {
                    if ((float)$x['pending'] > 0.0005) $lines[] = ['variant_id' => (int)$x['variant_id'], 'qty' => round((float)$x['pending'], 3), 'requisition_line_id' => (int)$x['id']];
                }
            }
        }
        if ($title === null) throw AppException::validation(['title' => 'Title is required']);
        $head['title'] = $title;
        if (!$lines) throw AppException::validation(['lines' => 'Add at least one item']);
        $seen = [];
        foreach ($lines as $i => $l) {
            if ($l['requisition_line_id'] !== null) {
                $reqVariant = Database::value('SELECT variant_id FROM purchase_requisition_lines WHERE id = ? AND requisition_id = ?', [$l['requisition_line_id'], $reqId]);
                if (!$reqVariant) throw AppException::validation(["lines.$i.requisition_line_id" => 'That line is not on the requisition']);
                if ((int)$reqVariant !== $l['variant_id']) throw AppException::validation(["lines.$i.variant_id" => 'Choose the same item as the requisition line']);
            }
            $v = Stock::variant($l['variant_id']);
            Stock::assertWholeUnits($v, $l['qty']);
            if (isset($seen[$l['variant_id']])) throw AppException::validation(["lines.$i.variant_id" => $v['label'] . ' is on the RFQ twice']);
            $seen[$l['variant_id']] = true;
        }
        if ($head['location_id'] !== null) Stock::location($head['location_id']);
        self::assertSuppliers($suppliers);
        return ['head' => $head, 'lines' => $lines, 'suppliers' => $suppliers];
    }

    private static function rfqScopeSql(?array $user, string $rfqAlias, string $reqAlias, array &$params): string
    {
        $ids = Scope::locations($user);
        if ($ids === null) return '';
        if (!$ids) return ' AND 1 = 0';
        $ph = Database::placeholders($ids);
        array_push($params, ...$ids, ...$ids);
        return " AND ($rfqAlias.location_id IN ($ph) OR ($rfqAlias.location_id IS NULL AND $reqAlias.location_id IN ($ph)))";
    }

    private static function assertRfqScope(Request $request, array $rfq): void
    {
        if (Scope::locations($request->user) === null) return;
        $loc = $rfq['location_id'] !== null ? (int)$rfq['location_id'] : null;
        if ($loc === null && !empty($rfq['requisition_id'])) {
            $locVal = Database::value('SELECT location_id FROM purchase_requisitions WHERE id = ?', [(int)$rfq['requisition_id']]);
            $loc = $locVal !== null ? (int)$locVal : null;
        }
        if ($loc !== null) {
            Scope::assert($request, $loc, 'this RFQ\'s location');
            return;
        }
        if ((int)($rfq['created_by'] ?? 0) !== (int)($request->user['user_id'] ?? -1)) {
            Audit::denied($request, 'rfq:unscoped');
            throw AppException::forbidden('This RFQ has no delivery location assigned and requires all-location access.');
        }
    }

    private function lock(Request $request, int $id): array
    {
        $row = Database::fetch('SELECT * FROM rfqs WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('RFQ');
        self::assertRfqScope($request, $row);
        return $row;
    }
}
