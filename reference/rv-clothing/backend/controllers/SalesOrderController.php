<?php
declare(strict_types=1);

/**
 * SL-01 Sales Orders — one queue for school wholesale, hospital B2B, website
 * B2C and manual bulk sales. Checks (blueprint SL-01):
 *   • a 50-piece order with 20 available reserves 20 and plans 30 (Reserve,
 *     then Create job for the shortfall)
 *   • a personalised line needs an approved proof before production
 *   • the same website order id never creates a second ERP order
 *   • a promised date earlier than stock, production and fabric allow needs an
 *     explicit confirmation (FR-040)
 */
class SalesOrderController
{
    private const SORT = ['so_no' => 'so.so_no', 'date' => 'so.order_date', 'required' => 'so.required_date', 'customer' => 'p.name', 'total' => 'so.total', 'status' => 'so.status'];
    private const TABS = [
        'to_allocate'      => "('confirmed','draft')",
        'pending_approval' => "('pending_approval')",
        'to_produce'       => "('to_produce')",
        'ready'            => "('ready')",
        'dispatched'       => "('part_dispatched','dispatched','delivered')",
        'credit_hold'      => "('credit_hold')",
        'cancelled'        => "('cancelled')",
    ];

    // GET /sales-orders?status=&channel=&party_id=&school_id=&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $status = (string)$request->query('status', '');
        if (isset(self::TABS[$status])) $where .= ' AND so.status IN ' . self::TABS[$status];
        $channel = (string)$request->query('channel', '');
        if (in_array($channel, ['school', 'wholesale', 'institution', 'website', 'retail'], true)) { $where .= ' AND so.channel = ?'; $params[] = $channel; }
        if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND so.party_id = ?'; $params[] = $pid; }
        if ($sid = (int)$request->query('school_id', 0)) { $where .= ' AND so.school_id = ?'; $params[] = $sid; }
        // Orders holding reserved stock of an item (brief v2 S4: where re-allocation can take it from).
        if ($hv = (int)$request->query('holding_variant_id', 0)) { $where .= ' AND EXISTS (SELECT 1 FROM sales_order_lines hl WHERE hl.so_id = so.id AND hl.variant_id = ? AND hl.reserved_qty > 0)'; $params[] = $hv; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (so.so_no LIKE ? OR p.name LIKE ? OR so.customer_po_ref LIKE ? OR so.external_order_id LIKE ? OR p.mobile LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%"); }
        $where .= Scope::sql($request->user, 'so.fulfil_location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "so.id, so.so_no, so.channel, so.order_date, so.required_date, so.status, so.total, so.source, so.party_id, p.name AS customer_name, sc.name AS school_name,
             (SELECT GROUP_CONCAT(DISTINCT i.name SEPARATOR ', ') FROM sales_order_lines sl JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id WHERE sl.so_id = so.id) AS items,
             (SELECT SUM(qty) FROM sales_order_lines WHERE so_id = so.id) AS qty,
             (SELECT SUM(sl.qty - " . SalesOrderService::SHORT_QTY . ") FROM sales_order_lines sl WHERE so_id = so.id) AS available_qty,
             (SELECT SUM(" . SalesOrderService::SHORT_QTY . ") FROM sales_order_lines sl WHERE so_id = so.id) AS short_qty,
             (SELECT COUNT(*) FROM sales_order_lines WHERE so_id = so.id AND (printed_name IS NOT NULL OR logo_ref IS NOT NULL) AND proof_approved = 0) AS proofs_pending,
             (so.status NOT IN ('dispatched','delivered','cancelled') AND so.required_date < CURDATE()) AS overdue, so.revision_no",
            'FROM sales_orders so JOIN parties p ON p.id = so.party_id LEFT JOIN schools sc ON sc.id = so.school_id' . $where,
            $params, self::SORT, 'date', 'desc');
        $cp = [];
        $c = Cast::counts('SELECT so.status AS k, COUNT(*) AS c FROM sales_orders so WHERE 1 = 1' . Scope::sql($request->user, 'so.fulfil_location_id', $cp) . ' GROUP BY so.status', $cp);
        Response::paginated(Cast::rows($rows, ['total', 'qty', 'available_qty', 'short_qty'], ['overdue'], ['proofs_pending', 'party_id', 'revision_no']), $pg, 200, ['summary' => ['counts' => [
            'all' => array_sum($c), 'to_allocate' => ($c['confirmed'] ?? 0) + ($c['draft'] ?? 0),
            'pending_approval' => $c['pending_approval'] ?? 0, 'to_produce' => $c['to_produce'] ?? 0,
            'ready' => $c['ready'] ?? 0, 'dispatched' => ($c['part_dispatched'] ?? 0) + ($c['dispatched'] ?? 0) + ($c['delivered'] ?? 0),
            'credit_hold' => $c['credit_hold'] ?? 0, 'cancelled' => $c['cancelled'] ?? 0,
            'backorders' => self::backorderCount($request),
        ]]]);
    }

    // GET /sales-orders/{id}
    public function show(Request $request): void
    {
        $so = self::load((int)$request->param('id'), $request->user);
        Scope::assert($request, (int)$so['fulfil_location_id']);
        Response::success($so);
    }

    /**
     * POST /sales-orders  (Idempotency-Key required)
     * { channel, party_id, school_id?, ship_to?, fulfil_location_id, order_date, required_date, discount_amount?,
     *   delivery_method?, advance_receipt?: {amount, method, location_id, payment_date?, reference?}, customer_po_ref?, notes?, confirm?, accept_date?,
     *   lines: [{ variant_id, qty, rate?, discount_pct?, override_reason?, printed_name?, role_title?, logo_ref?, placement?, proof_approved? }] }
     */
    public function store(Request $request): void
    {
        $d = $this->read($request);
        if ($d['legacy_advance'] > 0) throw AppException::validation(['advance_amount' => 'Record money received as an order receipt']);
        Scope::assert($request, $d['header']['fulfil_location_id']);
        $this->promiseGate($d);
        Idempotency::run($request, 'sales_orders.create', function () use ($request, $d) {
            $h = $d['header'];
            $h['so_no'] = Sequence::next('sales_order');
            $h['status'] = $d['confirm'] ? 'confirmed' : 'draft';
            $h['created_by'] = (int)$request->user['user_id'];
            if (empty($h['origin_location_id'])) {
                $mine = Scope::locations($request->user);
                $h['origin_location_id'] = $mine && count($mine) === 1 ? $mine[0] : (int)$h['fulfil_location_id'];
            }
            if (!array_key_exists('salesperson_id', $h)) $h['salesperson_id'] = Database::value('SELECT id FROM staff WHERE user_id = ? AND is_active = 1', [(int)$request->user['user_id']]) ?: null;
            $id = Database::insert('sales_orders', $h);
            foreach ($d['lines'] as $l) Database::insert('sales_order_lines', ['so_id' => $id] + $l);
            if ($r = $d['receipt']) {
                if (!Permission::canAny($request->user, ['payments.record', 'advances.collect', 'pos.use'])) {
                    throw AppException::forbidden('You do not have permission to record order payments.');
                }
                Scope::assert($request, $r['location_id'], 'the receipt location');
                if (!(int)Stock::location($r['location_id'])['is_active']) throw AppException::validation(['advance_receipt.location_id' => 'Choose an active receipt location']);
                OrderPayments::take($request, ['id' => $id] + $h, $r['location_id'], $r['method'], $r['amount'], 'advance', $r['reference'], $r['payment_date']);
            }
            Audit::log($request, 'so_created', 'sales_orders', $id, null, ['so_no' => $h['so_no'], 'channel' => $h['channel'], 'total' => $h['total']] + ($d['overrides'] ? ['price_overrides' => $d['overrides']] : []));
            $discGate = $d['confirm'] ? SalesOrderService::discountGate($request, $id, 'confirm', $d['discount_eval'], $h['discount_reason']) : ['hold' => false, 'approval_id' => null];
            $gate = ($d['confirm'] && !$discGate['hold']) ? CreditControl::gate($request, $id, 'confirm') : null;
            $reserved = ($d['confirm'] && !$discGate['hold'] && !$gate['hold']) ? SalesOrderService::reserve($id, $request) : [];
            if ($d['confirm'] && !$discGate['hold'] && (!$gate || !$gate['hold'])) {
                SalesOrderService::notifyConfirmed($id);
            }
            $so = self::load($id, $request->user);
            $msg = $d['confirm'] ? "Order {$h['so_no']} confirmed" : "Draft {$h['so_no']} saved";
            if ($discGate['hold']) $msg = "Order {$h['so_no']} saved — waiting for discount exception approval.";
            elseif ($gate && $gate['hold']) $msg = "Order {$h['so_no']} saved but held — over the customer's credit limit. It is waiting for an approval.";
            elseif ($d['confirm']) $msg .= $so['short_qty'] > 0 ? ' — reserved ' . Stock::fmt(array_sum($reserved)) . ', short ' . Stock::fmt($so['short_qty']) : ' — fully reserved';
            return [self::withCredit($so, $gate, $discGate), $msg, 201];
        }, true);
    }

    // PUT /sales-orders/{id} — lines and header while nothing has been dispatched.
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->read($request);
        if ($d['receipt']) throw AppException::validation(['advance_receipt' => 'Record money on an existing order in Collection.']);
        $loaded = EditVersion::from($request->body());
        $this->promiseGate($d);
        [$so, $gate, $discGate] = Database::transaction(function () use ($request, $id, $d, $loaded) {
            $row = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Sales order');
            Scope::assert($request, (int)$row['fulfil_location_id']);
            if ($d['legacy_advance'] > 0 && $d['legacy_advance'] !== (float)$row['advance_amount']) throw AppException::validation(['advance_amount' => 'Record money received as an order receipt']);
            EditVersion::assert($row, $loaded, 'Sales order ' . $row['so_no']);
            if ($row['status'] === 'pending_approval' && Database::value("SELECT 1 FROM approval_requests WHERE kind = 'sales_discount' AND ref_type = 'sales_order' AND ref_id = ? AND status = 'pending_approval'", [$id])) {
                throw AppException::invalidState('This order is waiting for a discount approval. Cancel it, or wait for the decision.');
            }
            if ($row['status'] === 'credit_hold') throw AppException::invalidState('This order is waiting for a credit approval. Cancel it, or wait for the decision.');
            if (!in_array($row['status'], ['draft', 'pending_approval', 'confirmed', 'ready', 'to_produce'], true)) throw AppException::invalidState('An order already dispatched or cancelled cannot be edited.');
            if ($row['source'] === 'website') throw AppException::invalidState('A website order is changed on the website, not here.');
            if ((float)Database::value('SELECT COALESCE(SUM(dispatched_qty),0) FROM sales_order_lines WHERE so_id = ?', [$id]) > 0) throw AppException::invalidState('Goods have already left for this order — use Amend instead.');
            $existing = array_column(Database::fetchAll('SELECT id, variant_id FROM sales_order_lines WHERE so_id = ? FOR UPDATE', [$id]), 'variant_id', 'id');
            $keep = [];
            foreach ($d['line_ids'] as $i => $lineId) {
                if (!$lineId) continue;
                if (!isset($existing[$lineId]) || (int)$existing[$lineId] !== $d['lines'][$i]['variant_id'] || isset($keep[$lineId])) {
                    throw AppException::validation(["lines.$i.so_line_id" => 'Choose an existing line for its original SKU only once']);
                }
                $keep[$lineId] = true;
            }
            SalesOrderService::release($id);
            $remove = array_keys(array_diff_key($existing, $keep));
            if ($remove) Database::execute('DELETE FROM sales_order_lines WHERE id IN (' . Database::placeholders($remove) . ')', $remove);
            $h = $d['header'];
            if ($row['status'] === 'pending_approval' || ($d['confirm'] && $row['status'] === 'draft')) {
                $h['status'] = 'confirmed';
                $h['hold_note'] = null;
            }
            $h['discount_approved'] = 0;
            EditVersion::update('sales_orders', $h, $id, (int)$row['version'], 'Sales order ' . $row['so_no']);
            foreach ($d['lines'] as $i => $l) {
                $lineId = $d['line_ids'][$i];
                if ($lineId) Database::update('sales_order_lines', $l, ['id' => $lineId]);
                else Database::insert('sales_order_lines', ['so_id' => $id] + $l);
            }
            // Legacy clients submit replacement lines without identifying the original order lines.
            if (!$keep) MeasurementController::relink($id);
            OrderPayments::watchOverpaid($id);
            StitchController::followOrder($request, $id);
            Audit::log($request, 'so_updated', 'sales_orders', $id, ['total' => $row['total']], ['total' => $h['total']]);
            // An open order (confirmed now, or edited while confirmed) checks discount guardrails then credit limit.
            $open = $row['status'] !== 'draft' || $d['confirm'];
            $discGate = $open ? SalesOrderService::discountGate($request, $id, 'confirm', $d['discount_eval'], $h['discount_reason']) : ['hold' => false, 'approval_id' => null];
            $gate = ($open && !$discGate['hold']) ? CreditControl::gate($request, $id, 'confirm') : null;
            if ($open && !$discGate['hold'] && (!$gate || !$gate['hold'])) {
                SalesOrderService::reserve($id, $request);
                if ($row['status'] === 'draft') SalesOrderService::notifyConfirmed($id);
            }
            return [self::load($id, $request->user), $gate, $discGate];
        });
        $msg = !empty($discGate['hold'])
            ? 'Order saved — waiting for discount exception approval'
            : ($gate && $gate['hold'] ? 'Order saved but held — over the customer\'s credit limit' : 'Order saved');
        Response::success(self::withCredit($so, $gate, $discGate), $msg);
    }

    // GET /sales-orders/tracking — every open order: its stage, who has it, pending pieces and delivery date.
    public function tracking(Request $request): void
    {
        Response::success(OrderTracking::board($request));
    }

    // GET /sales-orders/options?item_id=&school_id= — order form defaults and patterns for the selected garment.
    public function options(Request $request): void
    {
        $itemId = (int)$request->query('item_id', 0);
        $schoolId = (int)$request->query('school_id', 0) ?: null;
        $patterns = $itemId > 0 ? Cast::rows(Database::fetchAll(
            "SELECT id, code, name FROM patterns WHERE item_id = ? AND is_active = 1
              AND (school_id IS NULL OR school_id <=> ?) ORDER BY (school_id IS NULL), name, id", [$itemId, $schoolId]
        ), [], [], ['id']) : [];
        Response::success(['freight_tax_rate' => (float)Settings::num('sales_freight_tax_rate', 18), 'garment_gst' => array_combine(['limit', 'above'], Pricing::garmentSlab()), 'patterns' => $patterns]);
    }

    // POST /sales-orders/{id}/purchase (Idempotency-Key required) { supplier_id, po_id?, location_id?, expected_date?, lines:[{so_line_id, qty, rate?}] }
    public function purchase(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $data = ['supplier_id' => $in->int('supplier_id', true, 1, PHP_INT_MAX, 'Supplier'), 'po_id' => $in->int('po_id', false, 1),
            'location_id' => $in->int('location_id', false, 1), 'expected_date' => $in->date('expected_date', false, 'Expected date'), 'lines' => []];
        foreach ($in->rows('lines', true, 100, 'line') as $i => $r) {
            $li = new Input($r);
            $data['lines'][] = ['so_line_id' => $li->int('so_line_id', true, 1), 'qty' => $li->qty('qty', true, false, 'Qty'), 'rate' => $li->money('rate', false, true)];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        Idempotency::run($request, 'sales_orders.purchase', function () use ($request, $id, $data) {
            $po = Database::transaction(fn() => OrderTracking::raisePurchase($request, $id, $data));
            $message = $data['po_id'] ? "Added to draft PO {$po['po_no']}" : "Draft purchase order {$po['po_no']} raised for the order";
            return [['po' => $po, 'order' => self::load($id, $request->user)], $message, $data['po_id'] ? 200 : 201];
        }, true);
    }

    // POST /sales-orders/{id}/confirm
    public function confirm(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $acceptDate = $in->bool('accept_date');
        $in->done();
        [$so, $gate, $discGate] = Database::transaction(function () use ($request, $id, $acceptDate) {
            $row = $this->lock($request, $id);
            if ($row['status'] !== 'draft') throw AppException::invalidState('Only a draft is confirmed.');
            $lines = Database::fetchAll('SELECT * FROM sales_order_lines WHERE so_id = ? ORDER BY id', [$id]);
            $schoolId = $row['school_id'] !== null ? (int)$row['school_id'] : null;
            $this->assertEarlyPromise(
                (string)$row['required_date'],
                $lines,
                (int)$row['fulfil_location_id'],
                $schoolId,
                $acceptDate
            );
            $priceChannel = Pricing::channelFor($row['channel']);
            $partyId = (int)$row['party_id'];
            $lineCaps = [];
            $priceQty = Pricing::quantities($lines);
            foreach ($lines as $lk => $l) {
                $pr = Pricing::resolve((int)$l['variant_id'], $priceChannel, $schoolId, $partyId, $priceQty[$lk], $row['order_date']);
                $lineCaps[] = $pr['discount_cap'] ?? null;
            }
            $totalsCheck = SalesOrderService::totals($lines, (float)$row['discount_amount'], (float)$row['freight_charge'], (float)$row['freight_tax_rate']);
            $discEval = SalesOrderService::evaluateDiscounts($lines, (float)$row['discount_amount'], $row['discount_reason'], $lineCaps, $totalsCheck['before_discount']);
            Database::execute("UPDATE sales_orders SET status = 'confirmed', version = version + 1 WHERE id = ?", [$id]);
            $discGate = SalesOrderService::discountGate($request, $id, 'confirm', $discEval, $row['discount_reason']);
            $gate = !$discGate['hold'] ? CreditControl::gate($request, $id, 'confirm') : null;
            if (!$discGate['hold'] && (!$gate || !$gate['hold'])) {
                SalesOrderService::reserve($id, $request);
                SalesOrderService::notifyConfirmed($id);
            }
            Audit::log($request, 'so_confirmed', 'sales_orders', $id);
            return [self::load($id, $request->user), $gate, $discGate];
        });
        $msg = !empty($discGate['hold'])
            ? 'Order held — waiting for discount exception approval.'
            : ($gate && $gate['hold'] ? 'Order held — over the customer\'s credit limit. It is waiting for an approval.' : 'Order confirmed');
        Response::success(self::withCredit($so, $gate, $discGate), $msg);
    }

    /**
     * POST /sales-orders/{id}/recheck-credit — an order on credit hold, once the customer has paid or the limit was raised:
     * if the check now passes the order is released; otherwise a new override request is made (when none is waiting).
     */
    public function recheckCredit(Request $request): void
    {
        $id = (int)$request->param('id');
        [$so, $released, $gate] = Database::transaction(function () use ($request, $id) {
            $row = $this->lock($request, $id);
            if ($row['status'] !== 'credit_hold') throw AppException::invalidState('This order is not on credit hold.');
            if (Database::value("SELECT 1 FROM approval_requests WHERE kind = 'credit_override' AND ref_type = 'sales_order' AND ref_id = ? AND status = 'pending_approval'", [$id])) {
                throw AppException::conflict('A credit override for this order is already waiting for approval.');
            }
            $check = CreditControl::check((int)$row['party_id'], CreditControl::orderOpenValue($id), $id);
            if ($check['level'] !== 'block' || (int)$row['credit_overridden'] === 1) {
                Database::execute("UPDATE sales_orders SET status = 'confirmed', hold_note = NULL, version = version + 1 WHERE id = ?", [$id]);
                SalesOrderService::reserve($id, $request);
                SalesOrderService::notifyConfirmed($id);
                Audit::log($request, 'so_credit_released', 'sales_orders', $id, ['status' => 'credit_hold'], ['by' => 'recheck']);
                return [self::load($id, $request->user), true, ['hold' => false, 'warning' => $check['reasons'] ? implode(' ', $check['reasons']) : null, 'check' => $check, 'approval_id' => null]];
            }
            $gate = CreditControl::gate($request, $id, 'confirm');
            return [self::load($id, $request->user), false, $gate];
        });
        Response::success(self::withCredit($so, $gate), $released ? 'Released — the customer is within the limit now' : 'Still over the limit — a new approval request was made');
    }

    // POST /sales-orders/{id}/reserve — take whatever has become free since.
    public function reserve(Request $request): void
    {
        $id = (int)$request->param('id');
        [$so, $got] = Database::transaction(function () use ($request, $id) {
            $this->lock($request, $id);
            $got = SalesOrderService::reserve($id, $request);
            return [self::load($id, $request->user), $got];
        });
        Response::success($so, $got ? 'Reserved ' . Stock::fmt(array_sum($got)) . ' more' : 'Nothing more is free to reserve');
    }

    // POST /sales-orders/{id}/proof { so_line_id, approved: bool } — personalisation proof sign-off.
    public function proof(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $line = $in->int('so_line_id', true, 1);
        $ok = $in->bool('approved', true);
        $in->done();
        $so = Database::transaction(function () use ($request, $id, $line, $ok) {
            $this->lock($request, $id);
            if (Database::execute('UPDATE sales_order_lines SET proof_approved = ? WHERE id = ? AND so_id = ?', [$ok ? 1 : 0, $line, $id]) === 0
                && !Database::value('SELECT 1 FROM sales_order_lines WHERE id = ? AND so_id = ?', [$line, $id])) throw AppException::notFound('Order line');
            Audit::log($request, $ok ? 'proof_approved' : 'proof_unapproved', 'sales_orders', $id, null, ['so_line_id' => $line]);
            return self::load($id, $request->user);
        });
        Response::success($so, $ok ? 'Proof approved' : 'Proof approval removed');
    }

    // GET /sales-orders/{id}/shortfall — what to send to production (prefills PR-02).
    public function shortfall(Request $request): void
    {
        $id = (int)$request->param('id');
        $so = Database::fetch('SELECT id, fulfil_location_id, school_id FROM sales_orders WHERE id = ?', [$id]);
        if (!$so) throw AppException::notFound('Sales order');
        Scope::assert($request, (int)$so['fulfil_location_id']);
        $rows = SalesOrderService::shortfall($id);
        foreach ($rows as &$r) {
            $workNeeded = $r['fit_type'] === 'standard' ? $r['short_qty'] : $r['fit_pending'];
            $card = $r['fit_type'] === 'standard' && $so['school_id'] !== null ? ProductionPlans::comingFor((int)$so['school_id'], (int)$r['variant_id'], $id) : null;
            $open = max(0, $workNeeded - $r['in_production']);
            $r['on_card_qty'] = $card ? min($open, $card['qty']) : 0;
            $r['card_nos'] = $card && $r['on_card_qty'] > 0 ? $card['plans'] : [];
            $r['to_make'] = round($open - $r['on_card_qty'], 3);
            $r['blocked'] = $r['customizable'] && ($r['printed_name'] !== null || $r['logo_ref'] !== null) && !$r['proof_approved'] ? 'Proof not approved' : null;
        }
        Response::success(['so_id' => $id, 'school_id' => ((int)($so['school_id'] ?? 0)) ?: null, 'lines' => $rows]);
    }

    // POST /sales-orders/promise { fulfil_location_id, school_id?, lines:[{variant_id, qty}] } — for the form.
    public function promise(Request $request): void
    {
        $in = new Input($request->body());
        $loc = $in->int('fulfil_location_id', true, 1);
        $school = $in->int('school_id', false, 1);
        $rows = $in->rows('lines', true, 200);
        $in->done();
        $lines = [];
        foreach ($rows as $r) if ((int)($r['variant_id'] ?? 0) > 0 && (float)($r['qty'] ?? 0) > 0) $lines[] = ['variant_id' => (int)$r['variant_id'], 'qty' => (float)$r['qty']];
        Response::success(SalesOrderService::promise($lines, $loc, $school));
    }

    // GET /sales-orders/{id}/cancel-preview
    public function cancelPreview(Request $request): void
    {
        $id = (int)$request->param('id');
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ?', [$id]);
        if (!$so) throw AppException::notFound('Sales order');
        Scope::assert($request, (int)$so['fulfil_location_id']);
        Response::success(self::buildCancelPreview($so));
    }

    private static function buildCancelPreview(array $so): array
    {
        $id = (int)$so['id'];
        $wos = Database::fetchAll(
            "SELECT id, wo_no, status, planned_pcs FROM work_orders WHERE sales_order_id = ? AND status <> 'cancelled' ORDER BY id",
            [$id]
        );
        $activeWos = array_values(array_filter($wos, fn($w) => in_array($w['status'], ['fabric_issued', 'in_progress', 'part_received'], true)));
        $openWos = array_values(array_filter($wos, fn($w) => in_array($w['status'], ['draft', 'released'], true)));
        $completedWos = array_values(array_filter($wos, fn($w) => in_array($w['status'], ['completed', 'closed'], true)));

        $pos = Database::fetchAll(
            "SELECT DISTINCT po.id, po.po_no, po.status,
                    (SELECT COUNT(*) FROM purchase_order_lines pl2 WHERE pl2.po_id = po.id AND (pl2.so_id IS NULL OR pl2.so_id <> ?)) AS other_lines
               FROM purchase_order_lines pl
               JOIN purchase_orders po ON po.id = pl.po_id
              WHERE pl.so_id = ? AND po.status <> 'cancelled'
              ORDER BY po.id",
            [$id, $id]
        );
        $openPos = array_values(array_filter($pos, fn($p) => in_array($p['status'], ['draft', 'pending_approval', 'ordered', 'part_received'], true)));
        $receivedPos = array_values(array_filter($pos, fn($p) => in_array($p['status'], ['received', 'closed'], true)));

        $stitches = Database::fetchAll(
            "SELECT id, job_no, status, batch_no, qty FROM stitch_jobs WHERE so_id = ? AND status <> 'cancelled' ORDER BY id",
            [$id]
        );
        $todoStitches = array_values(array_filter($stitches, fn($s) => $s['status'] === 'to_do'));
        $outsideOrDoneStitches = array_values(array_filter($stitches, fn($s) => in_array($s['status'], ['sent_out', 'stitched'], true)));
        $checkedStitches = array_values(array_filter($stitches, fn($s) => $s['status'] === 'checked'));

        $measurements = (int)Database::value("SELECT COUNT(*) FROM measurement_records WHERE so_id = ?", [$id]);

        $orderPays = Database::fetchAll(
            "SELECT op.id, op.receipt_no, op.amount, op.method, p.id AS payment_id, p.payment_no, p.amount AS paid_amount,
                    COALESCE((SELECT SUM(pa.amount) FROM payment_allocations pa WHERE pa.payment_id = p.id), 0) AS allocated_amount,
                    COALESCE((SELECT SUM(r.amount) FROM payments r WHERE r.refund_of_id = p.id AND r.status = 'posted'), 0) AS refunded_amount
               FROM order_payments op
               JOIN payments p ON p.id = op.payment_id
              WHERE op.so_id = ? AND p.status = 'posted'",
            [$id]
        );
        $unallocatedOrderPay = 0.0;
        foreach ($orderPays as $op) {
            $unalloc = max(0.0, round((float)$op['paid_amount'] - (float)$op['allocated_amount'] - (float)$op['refunded_amount'], 2));
            $unallocatedOrderPay = round($unallocatedOrderPay + $unalloc, 2);
        }
        $studentDeposit = (float)Database::value("SELECT COALESCE(SUM(IF(kind = 'refund', -amount, amount)), 0) FROM student_advances WHERE kind IN ('deposit','refund') AND sales_order_id = ?", [$id]);
        $legacyAdvance = (float)$so['advance_amount'];
        $hasBlockers = !empty($activeWos) || !empty($openWos) || !empty($openPos) || !empty($outsideOrDoneStitches) || $unallocatedOrderPay > 0.004 || $studentDeposit > 0.004;

        return [
            'has_dependents' => $hasBlockers,
            'work_orders' => ['active' => $activeWos, 'open' => $openWos, 'completed' => $completedWos],
            'purchase_orders' => ['open' => $openPos, 'received' => $receivedPos],
            'stitch_jobs' => ['to_do' => $todoStitches, 'sent_out_or_stitched' => $outsideOrDoneStitches, 'checked' => $checkedStitches],
            'measurements_count' => $measurements,
            'advances' => [
                'unallocated_order_payments' => $unallocatedOrderPay,
                'order_payments_count' => count($orderPays),
                'student_deposit' => round($studentDeposit, 2),
                'legacy_advance' => round($legacyAdvance, 2),
            ],
        ];
    }

    // POST /sales-orders/{id}/cancel { reason, work_order_action?, po_action?, stitch_action?, advance_action? }
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $woAction = $in->enum('work_order_action', ['cancel_open', 'keep'], false, null, 'Work card action');
        $poAction = $in->enum('po_action', ['cancel_draft', 'unlink', 'keep'], false, null, 'Purchase order action');
        $stitchAction = $in->enum('stitch_action', ['cancel_todo', 'keep'], false, null, 'Marking action');
        $advanceAction = $in->enum('advance_action', ['refund_task', 'keep_credit'], false, null, 'Advance action');
        $in->done();
        $so = Database::transaction(function () use ($request, $id, $reason, $woAction, $poAction, $stitchAction, $advanceAction) {
            $row = $this->lock($request, $id, true);
            if (in_array($row['status'], ['part_dispatched', 'dispatched', 'delivered', 'cancelled'], true)) {
                throw AppException::invalidState('Goods have left for this order — record a sales return instead.');
            }
            Database::fetchAll('SELECT id FROM work_orders WHERE sales_order_id = ? ORDER BY id FOR UPDATE', [$id]);
            Database::fetchAll('SELECT po.id FROM purchase_orders po WHERE EXISTS (SELECT 1 FROM purchase_order_lines pl WHERE pl.po_id = po.id AND pl.so_id = ?) ORDER BY po.id FOR UPDATE', [$id]);
            Database::fetchAll('SELECT id FROM stitch_jobs WHERE so_id = ? ORDER BY id FOR UPDATE', [$id]);
            // A shop manager may cancel what was booked at their own counter; anything else is for the sales office.
            if (!Permission::can($request->user, 'sales.manage') && ($row['origin_location_id'] === null || !Scope::allows($request->user, (int)$row['origin_location_id']))) {
                throw AppException::forbidden('Only the sales office can cancel an order that was not booked at your counter.');
            }
            $preview = self::buildCancelPreview($row);
            $activeWos = $preview['work_orders']['active'];
            if ($activeWos && !Permission::can($request->user, 'production.approve')) {
                throw AppException::businessRule('Production has started (' . implode(', ', array_column($activeWos, 'wo_no')) . '). A production approver must cancel this order.');
            }
            $outsideOrDone = $preview['stitch_jobs']['sent_out_or_stitched'];
            if ($outsideOrDone && $stitchAction !== 'keep') {
                $batches = array_values(array_unique(array_filter(array_column($outsideOrDone, 'batch_no'))));
                $batchStr = $batches ? ' (' . implode(', ', $batches) . ')' : '';
                throw AppException::businessRule('Dhobi marking jobs are currently sent out or unstitched-unchecked' . $batchStr . '. Receive/check them first or confirm keeping them on the batch.');
            }

            $needsPrompt = [];
            if (($preview['work_orders']['active'] || $preview['work_orders']['open']) && $woAction === null) {
                $needsPrompt[] = 'linked Work Cards';
            }
            if ($preview['purchase_orders']['open'] && $poAction === null) {
                $needsPrompt[] = 'linked Purchase Orders';
            }
            if (($preview['advances']['unallocated_order_payments'] > 0.004 || $preview['advances']['student_deposit'] > 0.004) && $advanceAction === null) {
                $needsPrompt[] = 'collected advances';
            }
            if ($needsPrompt) {
                throw new AppException(
                    'Choose how to handle ' . implode(', ', $needsPrompt) . ' before cancelling ' . $row['so_no'] . '.',
                    409,
                    'cancel_reconciliation_required',
                    ['reconciliation' => $preview]
                );
            }

            $cancelledWos = [];
            $unlinkedWos = [];
            if ($woAction === 'cancel_open' && $preview['work_orders']['open']) {
                Permission::assert($request, 'production.manage');
            }
            if ($woAction === 'cancel_open') {
                foreach ($preview['work_orders']['open'] as $wo) {
                    $card = Database::fetch('SELECT * FROM work_orders WHERE id = ?', [(int)$wo['id']]);
                    $why = mb_substr('Cancelled with order ' . $row['so_no'] . ': ' . $reason, 0, 255);
                    Database::execute("UPDATE work_orders SET status = 'cancelled', close_note = ?, version = version + 1 WHERE id = ?", [$why, (int)$wo['id']]);
                    ProductionPlans::onWoEnded($card, 'cancelled', WoReservations::releaseAll((int)$wo['id']));
                    Audit::log($request, 'wo_cancelled', 'work_orders', (int)$wo['id'], ['status' => $card['status']], ['reason' => $why, 'status' => 'cancelled']);
                    $cancelledWos[] = $wo['wo_no'];
                }
                foreach ($preview['work_orders']['active'] as $wo) {
                    Database::execute('UPDATE work_orders SET sales_order_id = NULL, version = version + 1 WHERE id = ?', [(int)$wo['id']]);
                    $unlinkedWos[] = $wo['wo_no'];
                }
            } elseif ($woAction === 'keep') {
                foreach (array_merge($preview['work_orders']['open'], $preview['work_orders']['active']) as $wo) {
                    Database::execute('UPDATE work_orders SET sales_order_id = NULL, version = version + 1 WHERE id = ?', [(int)$wo['id']]);
                    $unlinkedWos[] = $wo['wo_no'];
                }
            }

            $cancelledPos = [];
            $unlinkedPos = [];
            if (in_array($poAction, ['cancel_draft', 'unlink'], true)) {
                foreach ($preview['purchase_orders']['open'] as $po) {
                    $poId = (int)$po['id'];
                    if ($poAction === 'cancel_draft' && $po['status'] === 'draft' && (int)$po['other_lines'] === 0
                        && !Database::value("SELECT 1 FROM payments WHERE po_id = ? AND status = 'posted' LIMIT 1", [$poId])
                        && !Database::value("SELECT 1 FROM goods_receipts WHERE po_id = ? AND status <> 'cancelled' LIMIT 1", [$poId])) {
                        Permission::assert($request, 'purchase.manage');
                        Database::execute("UPDATE purchase_orders SET status = 'cancelled', cancel_reason = ?, version = version + 1 WHERE id = ?", [$reason, $poId]);
                        Audit::log($request, 'po_cancelled', 'purchase_orders', $poId, ['status' => 'draft'], ['reason' => $reason, 'so_id' => $id]);
                        $cancelledPos[] = $po['po_no'];
                    } else {
                        Database::execute('UPDATE purchase_order_lines SET so_id = NULL, so_line_id = NULL WHERE po_id = ? AND so_id = ? AND received_qty <= 0.0005', [(int)$po['id'], $id]);
                        $unlinkedPos[] = $po['po_no'];
                    }
                }
            }

            $cancelledStitches = [];
            foreach ($preview['stitch_jobs']['to_do'] as $sj) {
                if ($stitchAction !== 'keep') {
                    Database::execute("UPDATE stitch_jobs SET status = 'cancelled' WHERE id = ?", [(int)$sj['id']]);
                    $cancelledStitches[] = $sj['job_no'];
                }
            }

            $detachedMeasurements = Database::execute('UPDATE measurement_records SET so_id = NULL, so_line_id = NULL, version = version + 1 WHERE so_id = ?', [$id]);

            $refundTaskCreated = false;
            $refundable = $preview['advances']['unallocated_order_payments'] + max(0.0, $preview['advances']['student_deposit']);
            if ($advanceAction === 'refund_task' && $refundable > 0.004) {
                Database::insert('sync_issues', [
                    'source' => 'sales',
                    'issue_type' => 'payment',
                    'ref_type' => 'sales_order',
                    'ref_id' => $id,
                    'location_id' => (int)$row['fulfil_location_id'],
                    'details' => sprintf('Review refund of unallocated advance ₹%s after cancelling %s (%s)', number_format($refundable, 2), $row['so_no'], $reason),
                    'status' => 'open',
                ]);
                $refundTaskCreated = true;
            }

            // Kept for the next order: it goes to the student's own advance, not to the shared counter account.
            if ($advanceAction === 'keep_credit' && $row['student_id'] !== null) OrderPayments::keepForStudent($request, $row);
            Database::execute('UPDATE sales_orders SET student_credit = 0 WHERE id = ?', [$id]);

            SalesOrderService::release($id);
            Database::execute(
                "UPDATE approval_requests SET status = 'cancelled', decision_note = 'Order cancelled'
                  WHERE kind IN ('credit_override','sales_discount') AND ref_type = 'sales_order' AND ref_id = ? AND status = 'pending_approval'",
                [$id]
            );
            Database::execute("UPDATE sales_orders SET status = 'cancelled', cancel_reason = ?, hold_note = NULL, version = version + 1 WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'so_cancelled', 'sales_orders', $id, ['status' => $row['status']], [
                'reason' => $reason,
                'work_orders_cancelled' => $cancelledWos,
                'work_orders_unlinked' => $unlinkedWos,
                'purchase_orders_cancelled' => $cancelledPos,
                'purchase_orders_unlinked' => $unlinkedPos,
                'stitch_jobs_cancelled' => $cancelledStitches,
                'measurements_detached' => $detachedMeasurements,
                'advance_action' => $advanceAction,
                'refund_task_created' => $refundTaskCreated,
            ]);
            $loaded = self::load($id, $request->user);
            $loaded['cancel_reconciliation'] = [
                'work_orders_cancelled' => $cancelledWos,
                'work_orders_unlinked' => $unlinkedWos,
                'purchase_orders_cancelled' => $cancelledPos,
                'purchase_orders_unlinked' => $unlinkedPos,
                'stitch_jobs_cancelled' => $cancelledStitches,
                'measurements_detached' => $detachedMeasurements,
                'advance_action' => $advanceAction,
                'refund_task_created' => $refundTaskCreated,
            ];
            return $loaded;
        });
        Response::success($so, 'Order cancelled and reservations released');
    }

    // POST /sales-orders/{id}/payments (Idempotency-Key required) — take an advance or payment directly from the order page (GA3-04).
    public function recordPayment(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Received at');
        $method = $in->enum('method', OrderPayments::METHODS, true, null, 'Paid by');
        $amount = $in->money('amount', true, false, 99999999.99, 'Amount');
        $date = $in->date('payment_date', false, 'Payment date') ?? date('Y-m-d');
        $ref = $in->str('reference', false, 80, 'Reference');
        $in->done();
        if (in_array($method, ['upi', 'card', 'bank'], true) && !$ref) {
            throw AppException::validation(['reference' => 'Enter the UPI / card / bank reference']);
        }
        if ($date > date('Y-m-d')) {
            throw AppException::validation(['payment_date' => 'Receipt date cannot be in the future']);
        }
        Scope::assert($request, $loc, 'where the money is received');
        if (!(int)Stock::location($loc)['is_active']) {
            throw AppException::validation(['location_id' => 'Choose an active receipt location']);
        }
        Idempotency::run($request, 'sales_orders.payment', function () use ($request, $id, $loc, $method, $amount, $date, $ref) {
            $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$id]);
            if (!$so) throw AppException::notFound('Sales order');
            Scope::assert($request, (int)$so['fulfil_location_id']);
            if ($so['status'] === 'cancelled') throw AppException::invalidState('A cancelled order cannot take a payment.');
            $pos = OrderPayments::position($so);
            if ($amount > $pos['balance'] + 0.004) {
                throw AppException::businessRule(sprintf('Only %s is due on %s.', number_format($pos['balance'], 2), $so['so_no']));
            }
            $handed = (float)Database::value('SELECT COALESCE(SUM(dispatched_qty),0) FROM sales_order_lines WHERE so_id = ?', [$id]);
            $receipt = OrderPayments::take($request, $so, $loc, $method, $amount, $handed > 0 ? 'balance' : 'advance', $ref, $date);
            $newBalance = max(0.0, round($pos['balance'] - $amount, 2));
            $party = Database::fetch('SELECT name, mobile FROM parties WHERE id = ?', [(int)$so['party_id']]);
            Notify::send('payment_received', $party['mobile'] ?? null, [
                'payment_no' => $receipt['receipt_no'],
                'so_no' => $so['so_no'],
                'invoice_no' => '',
                'customer_name' => (string)($party['name'] ?? ''),
                'amount' => number_format($amount, 2),
                'balance' => number_format($newBalance, 2),
            ], 'order_payment', (int)$receipt['id'], $loc);
            $loaded = self::load($id, $request->user);
            $loaded['receipt'] = $receipt;
            return [$loaded, sprintf('%s: ₹%s received', $receipt['receipt_no'], number_format($amount, 2)), 201];
        }, true);
    }

    public static function load(int $id, ?array $user = null): array
    {
        $so = Database::fetch(
            'SELECT so.*, p.name AS customer_name, p.mobile AS customer_mobile, p.gstin AS customer_gstin, p.address AS customer_address,
                    sc.name AS school_name, l.name AS location_name, u.name AS created_by_name, cl.name AS collect_location_name, ol.name AS origin_location_name,
                    st.name AS student_name, st.student_code, st.admission_no AS student_admission_no, sp.name AS salesperson_name
               FROM sales_orders so JOIN parties p ON p.id = so.party_id LEFT JOIN schools sc ON sc.id = so.school_id LEFT JOIN students st ON st.id = so.student_id LEFT JOIN staff sp ON sp.id = so.salesperson_id
               JOIN locations l ON l.id = so.fulfil_location_id LEFT JOIN locations cl ON cl.id = so.collect_location_id LEFT JOIN locations ol ON ol.id = so.origin_location_id LEFT JOIN users u ON u.user_id = so.created_by WHERE so.id = ?', [$id]
        );
        if (!$so) throw AppException::notFound('Sales order');
        $so = Cast::row($so, ['discount_amount', 'freight_charge', 'freight_tax_rate', 'freight_tax_amount', 'advance_amount', 'subtotal', 'tax_amount', 'total'], ['credit_overridden', 'discount_approved'], ['party_id', 'school_id', 'student_id', 'fulfil_location_id', 'version', 'revision_no', 'salesperson_id', 'collect_location_id', 'origin_location_id']);
        // Teams CRM links a sales order back to its opportunity and source quotation (D11).
        $opp = Database::fetch(
            'SELECT o.id, o.quotation_id, q.quote_no
               FROM lead_opportunities o
               LEFT JOIN quotations q ON q.id = o.quotation_id
              WHERE o.sales_order_id = ?
              ORDER BY o.id DESC
              LIMIT 1',
            [$id]
        );
        $so['quotation_id'] = null;
        $so['quotation_no'] = null;
        if ($opp) {
            if ($opp['quotation_id'] !== null && $opp['quote_no'] !== null) {
                $so['quotation_id'] = (int)$opp['quotation_id'];
                $so['quotation_no'] = (string)$opp['quote_no'];
            } else {
                $wonQuote = Database::fetch(
                    "SELECT id, quote_no FROM quotations WHERE opportunity_id = ? AND status = 'won' ORDER BY id DESC LIMIT 1",
                    [(int)$opp['id']]
                );
                if ($wonQuote) {
                    $so['quotation_id'] = (int)$wonQuote['id'];
                    $so['quotation_no'] = (string)$wonQuote['quote_no'];
                }
            }
        }
        // The student's advance: what is held now and what this order has already used.
        $so['student_advance'] = $so['student_id'] ? [
            'balance' => AdvanceController::balance((int)$so['student_id']),
            'used_on_order' => (float)Database::value("SELECT COALESCE(SUM(amount),0) FROM student_advances WHERE kind = 'applied' AND sales_order_id = ?", [$id]),
            'taken_for_order' => (float)Database::value("SELECT COALESCE(SUM(amount),0) FROM student_advances WHERE kind = 'deposit' AND sales_order_id = ?", [$id]),
        ] : null;
        $so['lines'] = Cast::rows(Database::fetchAll(
            "SELECT sl.*, v.variant_sku, v.size, v.standard_cost, i.id AS item_id, i.name AS item_name, NULLIF(i.print_name, '') AS print_name, i.uom, i.item_type, i.tax_rate AS item_tax_rate, i.customizable, i.dhobi_mark, i.dhobi_stitch, pr.name AS price_rule_name, pr.discount_cap AS rule_discount_cap,
                    " . SalesOrderService::SHORT_QTY . " AS short_qty,
                    (SELECT COALESCE(SUM(b.on_hand - b.reserved),0) FROM stock_balances b WHERE b.variant_id = sl.variant_id AND b.location_id = ?) AS free_now,
                    (SELECT COUNT(*) FROM stitch_jobs sj WHERE sj.so_line_id = sl.id AND sj.status IN ('to_do','sent_out','stitched')) AS open_stitch_jobs,
                    (SELECT COUNT(*) FROM stitch_jobs sj WHERE sj.so_line_id = sl.id AND sj.status = 'sent_out') AS sent_out_jobs,
                    (SELECT COALESCE(SUM(sj.qty),0) FROM stitch_jobs sj WHERE sj.so_line_id = sl.id AND sj.status = 'checked') AS checked_stitch_qty
               FROM sales_order_lines sl JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN price_rules pr ON pr.id = sl.price_rule_id WHERE sl.so_id = ? ORDER BY sl.id", [(int)$so['fulfil_location_id'], $id]
        ), ['qty', 'rate', 'rule_rate', 'discount_pct', 'rule_discount_cap', 'tax_rate', 'item_tax_rate', 'amount', 'reserved_qty', 'dispatched_qty', 'returned_qty', 'short_closed_qty', 'short_qty', 'free_now', 'prepared_qty', 'packed_qty', 'at_point_qty', 'checked_stitch_qty'], ['proof_approved', 'customizable', 'tax_included'], ['variant_id', 'price_rule_id', 'pattern_id', 'open_stitch_jobs', 'sent_out_jobs']);
        $priceChannel = Pricing::channelFor($so['channel']);
        $canCost = $user !== null && Permission::canAny($user, ['costing.view', 'stock.valuation', 'reports.financial']);
        $avgCosts = $canCost && $so['lines'] ? Valuation::costs(array_column($so['lines'], 'variant_id')) : [];
        $totalKnownCost = 0.0;
        $totalKnownRevenue = 0.0;
        $uncostedLines = 0;
        foreach ($so['lines'] as &$sl) {
            if ($sl['rule_rate'] === null || $sl['rule_discount_cap'] === null) {
                $pr = Pricing::resolve((int)$sl['variant_id'], $priceChannel, $so['school_id'], (int)$so['party_id'], (float)$sl['qty'], $so['order_date']);
                if ($sl['rule_rate'] === null) $sl['rule_rate'] = $pr ? (float)$pr['rate'] : null;
                $sl['discount_cap'] = $sl['rule_discount_cap'] ?? ($pr['discount_cap'] ?? null);
            } else {
                $sl['discount_cap'] = $sl['rule_discount_cap'];
            }
            unset($sl['rule_discount_cap']);
            $sl['needs_marking'] = $so['student_id'] !== null && ($sl['dhobi_mark'] !== 'none' || (int)$sl['dhobi_stitch'] === 1);
            if ($canCost) {
                $uc = $avgCosts[(int)$sl['variant_id']] ?? ($sl['standard_cost'] !== null ? (float)$sl['standard_cost'] : null);
                $sl['unit_cost'] = $uc !== null ? round((float)$uc, 2) : null;
                $lineRev = (float)$sl['qty'] * (float)$sl['rate'] * (1 - (float)$sl['discount_pct'] / 100);
                // GST inside the price is not ours: the margin is on the price without it, as on the order form and in the margin reports.
                if ($sl['tax_included'] ?? true) $lineRev /= 1 + (float)$sl['tax_rate'] / 100;
                if ($uc !== null && $lineRev > 0) {
                    $lineCost = round($uc * (float)$sl['qty'], 2);
                    $sl['margin_pct'] = round(($lineRev - $lineCost) / $lineRev * 100, 1);
                    $totalKnownCost += $lineCost;
                    $totalKnownRevenue += $lineRev;
                } else {
                    $sl['margin_pct'] = null;
                    if ($uc === null) $uncostedLines++;
                }
            }
            unset($sl['standard_cost']);
        }
        unset($sl);
        if ($canCost) {
            $so['cost_summary'] = [
                'total_cost' => round($totalKnownCost, 2),
                'known_revenue' => round($totalKnownRevenue, 2),
                'margin_amount' => round($totalKnownRevenue - $totalKnownCost, 2),
                'margin_pct' => $totalKnownRevenue > 0 ? round(($totalKnownRevenue - $totalKnownCost) / $totalKnownRevenue * 100, 1) : null,
                'uncosted_lines' => $uncostedLines,
            ];
        }
        $so['short_qty'] = array_sum(array_column($so['lines'], 'short_qty'));
        // The order's pipeline (brief v2 S2): the goods' states apart from the money.
        $so['pipeline'] = OrderFlow::pipeline($so);
        $so['money'] = OrderPayments::position($so);
        $so['progress_log'] = Cast::rows(Database::fetchAll(
            "SELECT op.id, op.so_line_id, op.stage, op.qty, op.note, op.created_at, u.name AS user_name,
                    v.variant_sku, v.size, i.name AS item_name
               FROM order_progress op
               LEFT JOIN users u ON u.user_id = op.user_id
               LEFT JOIN sales_order_lines sl ON sl.id = op.so_line_id
               LEFT JOIN item_variants v ON v.id = sl.variant_id
               LEFT JOIN items i ON i.id = v.item_id
              WHERE op.so_id = ?
              ORDER BY op.id DESC LIMIT 100",
            [$id]
        ), ['qty'], [], ['so_line_id']);
        $refused = Database::fetchAll(
            "SELECT a.id, a.created_at, u.name AS user_name, a.new_value
               FROM audit_log a LEFT JOIN users u ON u.user_id = a.user_id
              WHERE a.entity = 'sales_orders' AND a.entity_id = ? AND a.action = 'so_progress_refused'
              ORDER BY a.id DESC LIMIT 100", [$id]);
        if ($refused) {
            foreach ($refused as $entry) {
                $event = json_decode($entry['new_value'], true);
                unset($entry['new_value']);
                if (is_array($event)) $so['progress_log'][] = $entry + $event + ['size' => null, 'variant_sku' => null];
            }
            usort($so['progress_log'], fn($a, $b) => strcmp($b['created_at'], $a['created_at']));
            $so['progress_log'] = array_slice($so['progress_log'], 0, 100);
        }
        $so['payments'] = Cast::rows(Database::fetchAll(
            "SELECT op.id, op.receipt_no, op.kind, op.method, op.amount, op.reference, op.created_at,
                    l.name AS location_name, p.id AS payment_id, p.payment_no, p.payment_date, p.status,
                    COALESCE((SELECT SUM(r.amount) FROM payments r WHERE r.refund_of_id = p.id AND r.status = 'posted'), 0) AS refunded_amount
               FROM order_payments op
               JOIN payments p ON p.id = op.payment_id
               LEFT JOIN locations l ON l.id = op.location_id
              WHERE op.so_id = ?
             UNION ALL
             SELECT p.id, NULL AS receipt_no, 'invoice_payment' AS kind, p.method, SUM(pa.amount) AS amount, p.reference, p.created_at,
                    l.name AS location_name, p.id AS payment_id, p.payment_no, p.payment_date, p.status,
                    0 AS refunded_amount
               FROM payment_allocations pa
               JOIN invoices inv ON inv.id = pa.doc_id AND pa.doc_type = 'invoice'
               JOIN payments p ON p.id = pa.payment_id
               LEFT JOIN locations l ON l.id = p.location_id
              WHERE inv.so_id = ? AND p.status = 'posted'
                AND p.id NOT IN (SELECT payment_id FROM order_payments WHERE so_id = ?)
              GROUP BY p.id, p.method, p.reference, p.created_at, l.name, p.payment_no, p.payment_date, p.status
             ORDER BY created_at DESC, id DESC",
            [$id, $id, $id]
        ), ['amount', 'refunded_amount'], [], ['payment_id']);
        $so['returns'] = Cast::rows(Database::fetchAll(
            "SELECT sr.id, sr.return_no, sr.return_date, sr.reason, sr.refund_type, sr.status, sr.credit_note_id,
                    cn.invoice_no AS credit_note_no, COALESCE(cn.total, (SELECT COALESCE(SUM(ROUND(x.qty * x.rate, 2)), 0) FROM sales_return_lines x WHERE x.return_id = sr.id)) AS amount
               FROM sales_returns sr
               LEFT JOIN invoices cn ON cn.id = sr.credit_note_id
              WHERE sr.so_id = ?
              ORDER BY sr.id DESC",
            [$id]
        ), ['amount'], [], ['credit_note_id']);
        $so['reservation_log'] = Cast::rows(Database::fetchAll(
            'SELECT r.*, v.variant_sku, so2.so_no AS other_so_no, u.name AS user_name FROM reservation_log r JOIN item_variants v ON v.id = r.variant_id
               LEFT JOIN sales_orders so2 ON so2.id = r.other_so_id LEFT JOIN users u ON u.user_id = r.user_id WHERE r.so_id = ? ORDER BY r.id DESC LIMIT 50', [$id]), ['qty'], [], ['other_so_id', 'variant_id']);
        $so['work_orders'] = Cast::rows(Database::fetchAll('SELECT w.id, w.wo_no, w.status, w.planned_pcs, w.due_date, w.current_stage, w.department, l.name AS unit_name, s.name AS assigned_name
              FROM work_orders w JOIN locations l ON l.id = w.unit_location_id LEFT JOIN staff s ON s.id = w.assigned_staff_id WHERE w.sales_order_id = ? ORDER BY w.id DESC', [$id]), ['planned_pcs']);
        // How each line is met and where it stands; the order's stage and who has it (requiremt2.md 6.3 §6–7).
        $so['tracking'] = OrderTracking::lines($id);
        $so['progress'] = OrderTracking::stage($so, $so['tracking']);
        $so['purchase_orders'] = Database::fetchAll("SELECT DISTINCT po.id, po.po_no, po.status, po.expected_date, sp.name AS supplier_name FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id JOIN parties sp ON sp.id = po.supplier_id WHERE pl.so_id = ? ORDER BY po.id DESC", [$id]);
        $so['measured_people'] = (int)Database::value("SELECT COUNT(DISTINCT customer_id) FROM measurement_records WHERE so_id = ? AND status IN ('approved','superseded')", [$id]);
        $so['dispatches'] = Database::fetchAll('SELECT id, dispatch_no, status, dispatch_date, carrier, tracking_no, invoice_id FROM dispatches WHERE so_id = ? ORDER BY id DESC', [$id]);
        $so['invoices'] = Cast::rows(Database::fetchAll("SELECT id, invoice_no, doc_type, invoice_date, total, paid, status FROM invoices WHERE so_id = ? ORDER BY id DESC", [$id]), ['total', 'paid']);
        $so['overdue'] = !in_array($so['status'], ['dispatched', 'delivered', 'cancelled'], true) && $so['required_date'] < date('Y-m-d');
        $so['revisions'] = Cast::rows(Database::fetchAll(
            'SELECT r.id, r.revision_no, r.action, r.reason, r.changes, r.total_before, r.total_after, r.created_at, u.name AS by_name, u.name AS created_by_name
               FROM sales_order_revisions r LEFT JOIN users u ON u.user_id = r.created_by WHERE r.so_id = ? ORDER BY r.revision_no DESC', [$id]), ['total_before', 'total_after'], [], ['revision_no']);
        foreach ($so['revisions'] as &$rv) $rv['changes'] = $rv['changes'] ? (json_decode((string)$rv['changes'], true) ?: []) : [];
        unset($rv);
        // The credit & discount approval requests waiting for a decision.
        $so['credit'] = null;
        $so['credit_approval'] = null;
        $so['discount_approval'] = null;
        if (!in_array($so['status'], ['dispatched', 'delivered', 'cancelled'], true)) {
            $so['credit'] = CreditControl::check((int)$so['party_id'], CreditControl::orderOpenValue($id), $id);
            $ap = Database::fetch("SELECT a.id, a.request_no, a.status, a.reason, a.decision_note, a.decided_at, u.name AS requested_by_name, d.name AS decided_by_name
                                     FROM approval_requests a LEFT JOIN users u ON u.user_id = a.requested_by LEFT JOIN users d ON d.user_id = a.decided_by
                                    WHERE a.kind = 'credit_override' AND a.ref_type = 'sales_order' AND a.ref_id = ? ORDER BY a.id DESC LIMIT 1", [$id]);
            $so['credit_approval'] = $ap ? Cast::row($ap, [], [], ['id']) : null;
            $dap = Database::fetch("SELECT a.id, a.request_no, a.status, a.reason, a.decision_note, a.decided_at, u.name AS requested_by_name, d.name AS decided_by_name
                                      FROM approval_requests a LEFT JOIN users u ON u.user_id = a.requested_by LEFT JOIN users d ON d.user_id = a.decided_by
                                     WHERE a.kind = 'sales_discount' AND a.ref_type = 'sales_order' AND a.ref_id = ? ORDER BY a.id DESC LIMIT 1", [$id]);
            $so['discount_approval'] = $dap ? Cast::row($dap, [], [], ['id']) : null;
        }
        return $so;
    }

    /** The order plus what the credit and discount checks said. */
    private static function withCredit(array $so, ?array $gate, ?array $discGate = null): array
    {
        $so['credit_hold'] = $so['status'] === 'credit_hold';
        $so['credit_warning'] = $gate['warning'] ?? null;
        $so['credit_approval_id'] = $gate['approval_id'] ?? null;
        $so['discount_hold'] = $so['status'] === 'pending_approval';
        $so['discount_approval_id'] = $discGate['approval_id'] ?? null;
        return $so;
    }

    // ── Amendment, short-close, backorders (SL-f) ───────────────────────────────────────────────

    /**
     * POST /sales-orders/{id}/amend { reason, required_date?, notes?, accept_date?,
     *   lines: [{ so_line_id?, variant_id?, qty, rate?, discount_pct?, override_reason?, … }] }
     * `lines` is the order's lines as they should now be (see SalesOrderService::amend).
     */
    public function amend(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason for the change');
        $required = $in->date('required_date', false, 'Required date');
        $notes = $in->has('notes') ? ($in->str('notes', false, 2000) ?? '') : null;
        $accept = $in->bool('accept_date');
        $loaded = EditVersion::from($request->body());
        $extraHeader = [];
        if ($in->has('discount_amount')) $extraHeader['discount_amount'] = $in->money('discount_amount', false, true) ?? 0.0;
        if ($in->has('discount_reason')) $extraHeader['discount_reason'] = $in->str('discount_reason', false, 255, 'Discount reason');
        if ($in->has('freight_charge')) $extraHeader['freight_charge'] = $in->money('freight_charge', false, true) ?? 0.0;
        if ($in->has('freight_tax_rate')) $extraHeader['freight_tax_rate'] = $in->num('freight_tax_rate', false, 0, 28, 'Freight GST %');
        $raw = [];
        foreach ($in->rows('lines', true, 300, 'Lines') as $i => $r) {
            $li = new Input($r);
            $lineId = $li->int('so_line_id', false, 1);
            $line = [
                'so_line_id'      => $lineId,
                'variant_id'      => $lineId ? null : $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item'),
                'qty'             => $li->qty('qty', true, false, 'Qty'),
                'rate'            => $li->money('rate', false, true),
                'discount_pct'    => $li->has('discount_pct') ? ($li->num('discount_pct', false, 0, 100) ?? 0.0) : ($lineId ? null : 0.0),
                'override_reason' => $li->str('override_reason', false, 120),
                'printed_name'    => $li->str('printed_name', false, 120),
                'role_title'      => $li->str('role_title', false, 120),
                'logo_ref'        => $li->str('logo_ref', false, 255),
                'placement'       => $li->str('placement', false, 80),
                'proof_approved'  => $li->bool('proof_approved') ? 1 : 0,
                // How the line is met and what kind of fit it is (requiremt2.md 6.3 §6).
                'fulfilment'      => $li->enum('fulfilment', array_keys(OrderTracking::METHODS), false, null, 'Method'),
                'fit_type'        => $li->enum('fit_type', MeasurementController::FITS, false, null, 'Fit'),
                'pattern_id'      => $li->int('pattern_id', false, 1),
                'line_note'       => $li->str('line_note', false, 255, 'Instructions'),
                'cloth_metres'    => ($cm = $li->num('cloth_metres', false, 0.05, 50, 'Cloth for one piece')) !== null ? number_format($cm, 3, '.', '') : null,
            ];
            if ($li->has('preview_ref')) $line['preview_ref'] = $li->str('preview_ref', false, 255);
            if ($lineId) {
                foreach (['printed_name', 'role_title', 'logo_ref', 'placement', 'proof_approved', 'pattern_id', 'line_note', 'cloth_metres'] as $key) {
                    if (!$li->has($key)) unset($line[$key]);
                }
            }
            $raw[] = $line;
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        // A new date earlier than stock and production allow needs the same explicit confirmation as a new order.
        if ($required && !$accept) {
            $cur = Database::fetch('SELECT required_date, fulfil_location_id, school_id FROM sales_orders WHERE id = ?', [$id]);
            if ($cur && $required < $cur['required_date']) {
                $open = [];
                foreach ($raw as $r) {
                    $vid = $r['variant_id'] ?? (int)Database::value('SELECT variant_id FROM sales_order_lines WHERE id = ? AND so_id = ?', [$r['so_line_id'], $id]);
                    $done = $r['so_line_id'] ? (float)Database::value('SELECT dispatched_qty FROM sales_order_lines WHERE id = ?', [$r['so_line_id']]) : 0.0;
                    if ($vid && $r['qty'] - $done > 0) $open[] = ['variant_id' => (int)$vid, 'qty' => $r['qty'] - $done];
                }
                $p = SalesOrderService::promise($open, (int)$cur['fulfil_location_id'], $cur['school_id'] !== null ? (int)$cur['school_id'] : null);
                if ($required < $p['earliest']) {
                    throw new AppException('The required date is earlier than stock and production allow (earliest ' . date('d M Y', strtotime($p['earliest'])) . '). Confirm the promised date to continue.', 409, 'promise_warning', ['promise' => $p]);
                }
            }
        }
        [$so, $res] = Database::transaction(function () use ($request, $id, $reason, $required, $notes, $raw, $extraHeader, $loaded) {
            $res = SalesOrderService::amend($request, $id, $reason, $required, $notes, $raw, $extraHeader, $loaded);
            OrderPayments::watchOverpaid($id);
            StitchController::followOrder($request, $id);
            return [self::load($id, $request->user), $res];
        });
        $msg = !empty($res['discount_hold'])
            ? 'Order amended (revision ' . $res['revision_no'] . ') — waiting for discount exception approval'
            : ($res['hold'] ? 'Order amended (revision ' . $res['revision_no'] . ') but held — the new value is over the customer\'s credit limit and waits for an approval'
                : 'Order amended — revision ' . $res['revision_no']);
        Response::success(self::withCredit($so, $res, !empty($res['discount_hold']) ? $res : null), $msg);
    }

    // POST /sales-orders/{id}/lines/{lineId}/short-close { reason }
    public function shortClose(Request $request): void
    {
        $id = (int)$request->param('id');
        $lineId = (int)$request->param('lineId');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        [$so, $res] = Database::transaction(function () use ($request, $id, $lineId, $reason) {
            $res = SalesOrderService::shortClose($request, $id, $lineId, $reason);
            return [self::load($id, $request->user), $res];
        });
        Response::success($so, 'Closed ' . Stock::fmt($res['closed']) . ' short — order is ' . str_replace('_', ' ', $res['status']));
    }

    /** What is still to ship, per line: open orders only. @return array{0:string,1:array} where and params */
    private static function backorderWhere(Request $request, array &$params): string
    {
        $where = " WHERE so.status IN ('confirmed','to_produce','ready','part_dispatched') AND sl.qty - sl.dispatched_qty > 0.0005";
        if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND so.party_id = ?'; $params[] = $pid; }
        if ($sid = (int)$request->query('school_id', 0)) { $where .= ' AND so.school_id = ?'; $params[] = $sid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (so.so_no LIKE ? OR p.name LIKE ? OR i.name LIKE ? OR v.variant_sku LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%"); }
        return $where . Scope::sql($request->user, 'so.fulfil_location_id', $params);
    }

    private static function backorderCount(Request $request): int
    {
        $p = [];
        $w = self::backorderWhere($request, $p);
        return (int)Database::value('SELECT COUNT(*) FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id JOIN parties p ON p.id = so.party_id JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id' . $w, $p);
    }

    // GET /sales-orders/backorders?party_id=&school_id=&search= — every line still to dispatch, with its age and the stock free for it.
    public function backorders(Request $request): void
    {
        $params = [];
        $where = self::backorderWhere($request, $params);
        [$rows, $pg] = ListQuery::run($request,
            "sl.id AS line_id, so.id AS so_id, so.so_no, so.status, so.channel, so.order_date, so.required_date, so.fulfil_location_id, p.name AS customer_name, sc.name AS school_name, l.name AS location_name,
             v.id AS variant_id, v.variant_sku, v.size, i.name AS item_name, i.uom, sl.qty, sl.dispatched_qty, sl.reserved_qty, (sl.qty - sl.dispatched_qty) AS pending_qty,
             " . SalesOrderService::SHORT_QTY . " AS short_qty,
             (SELECT COALESCE(SUM(b.on_hand - b.reserved),0) FROM stock_balances b WHERE b.variant_id = sl.variant_id AND b.location_id = so.fulfil_location_id) AS free_now,
             DATEDIFF(CURDATE(), so.order_date) AS age_days, GREATEST(DATEDIFF(CURDATE(), so.required_date), 0) AS days_late",
            'FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id JOIN parties p ON p.id = so.party_id JOIN locations l ON l.id = so.fulfil_location_id
             LEFT JOIN schools sc ON sc.id = so.school_id JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id' . $where,
            $params, ['age' => 'so.order_date', 'required' => 'so.required_date', 'so_no' => 'so.so_no', 'customer' => 'p.name', 'pending' => 'pending_qty', 'item' => 'i.name'], 'age', 'asc');
        $rows = array_map(function ($r) {
            $r['can_ship_now'] = max(0.0, (float)$r['pending_qty'] - (float)$r['short_qty']);
            return $r;
        }, $rows);
        $units = [];
        foreach ($rows as $r) $units[$r['uom']] = ($units[$r['uom']] ?? 0) + (float)$r['pending_qty'];
        Response::paginated(Cast::rows($rows, ['qty', 'dispatched_qty', 'reserved_qty', 'pending_qty', 'short_qty', 'free_now', 'can_ship_now'], [], ['line_id', 'so_id', 'fulfil_location_id', 'variant_id', 'age_days', 'days_late']), $pg, 200,
            ['summary' => ['counts' => ['backorders' => $pg['total']], 'pending_by_unit' => $units]]);
    }

    // ── Order confirmation / proforma (SL-e) ────────────────────────────────────────────────────

    /**
     * GET /sales-orders/{id}/print-data?type=confirmation|proforma — the order as a document: lines with HSN and the estimated
     * tax split for the place of supply, the advance already received, bank details and terms. A proforma invoice is the same
     * document asking for an advance, so it also says how much to pay now.
     */
    public function printData(Request $request): void
    {
        $id = (int)$request->param('id');
        $so = self::load($id, $request->user);
        Scope::assert($request, (int)$so['fulfil_location_id']);
        $type = (string)$request->query('type', 'confirmation') === 'proforma' ? 'proforma' : 'confirmation';
        $buyer = InvoicePrintController::buyer((int)$so['party_id'], $so['ship_to']);
        $pos = $so['shipping_state_code'] ?? $buyer['state_code'];
        $lines = [];
        $orderDiscount = (float)$so['discount_amount'];
        $freightCharge = (float)($so['freight_charge'] ?? 0);
        $freightTaxRate = (float)($so['freight_tax_rate'] ?? 0);
        $priced = SalesOrderService::totals(SalesOrderService::withSavedRates((int)$so['id'], $so['lines'], $orderDiscount), $orderDiscount, $freightCharge, $freightTaxRate);
        foreach ($so['lines'] as $i => $l) {
            $hsn = Database::value('SELECT it.hsn_code FROM item_variants v JOIN items it ON it.id = v.item_id WHERE v.id = ?', [$l['variant_id']]);
            $lines[] = InvoicePrintController::splitTax($priced['lines'][$i], $pos) + [
                'sr' => $i + 1, 'description' => ($l['print_name'] ?? '') !== '' ? $l['print_name'] : $l['item_name'], 'size' => $l['size'] !== '' ? $l['size'] : null, 'sku' => $l['variant_sku'], 'printed_name' => $l['printed_name'],
                'hsn' => $hsn, 'uom' => $l['uom'], 'qty' => $l['qty'], 'rate' => $l['rate'], 'discount_pct' => $l['discount_pct'],
            ];
        }
        [$t, $hsnSummary] = InvoicePrintController::totals($lines);
        $freightTax = $priced['freight_tax_amount'];
        if ($freightCharge > 0) {
            $fs = Gst::split($freightTax, $pos);
            $fHalf = round($freightTaxRate / 2, 2);
            $t['taxable'] = round($t['taxable'] + $freightCharge, 2);
            $t['cgst'] = round($t['cgst'] + $fs['cgst'], 2);
            $t['sgst'] = round($t['sgst'] + $fs['sgst'], 2);
            $t['igst'] = round($t['igst'] + $fs['igst'], 2);
            $t['tax'] = round($t['tax'] + $freightTax, 2);
            $t['total'] = round($t['total'] + $freightCharge + $freightTax, 2);
            $hsnSummary[] = [
                'hsn' => '9965', 'tax_rate' => $freightTaxRate,
                'cgst_rate' => $fs['intra'] ? $fHalf : 0.0, 'cgst' => $fs['cgst'],
                'sgst_rate' => $fs['intra'] ? $fHalf : 0.0, 'sgst' => $fs['sgst'],
                'igst_rate' => $fs['intra'] ? 0.0 : $freightTaxRate, 'igst' => $fs['igst'],
                'qty' => 1.0, 'taxable' => $freightCharge, 'tax' => $freightTax,
            ];
        }
        $total = $priced['total'];
        $received = $so['money']['advance'];
        $onAccount = (float)Database::value('SELECT ' . CreditControl::unallocatedSql() . ' FROM parties p WHERE p.id = ?', [(int)$so['party_id']]);
        $balance = $so['money']['balance'];
        Response::success([
            'type' => $type,
            'title' => $type === 'proforma' ? 'Proforma invoice' : 'Order confirmation',
            'order' => ['id' => (int)$so['id'], 'so_no' => $so['so_no'], 'status' => $so['status'], 'channel' => $so['channel'], 'order_date' => $so['order_date'], 'required_date' => $so['required_date'],
                'customer_po_ref' => $so['customer_po_ref'], 'delivery_method' => $so['delivery_method'], 'notes' => $so['notes'], 'location_name' => $so['location_name'],
                'school_name' => $so['school_name'], 'student_name' => $so['student_name'], 'revision_no' => $so['revision_no'], 'revised_at' => $so['revised_at'] ?? null,
                'revision_reason' => $so['revisions'][0]['reason'] ?? null, 'place_of_supply' => $pos, 'place_of_supply_label' => Gst::stateLabel($pos), 'intra_state' => Gst::isIntraState($pos),
                'salesperson' => $so['salesperson_name'], 'prepared_by' => $so['created_by_name']],
            'business' => InvoicePrintController::business(),
            'buyer' => $buyer,
            'lines' => $lines,
            'hsn_summary' => $hsnSummary,
            'totals' => $t + ['order_discount' => $orderDiscount, 'freight_charge' => $freightCharge, 'freight_tax_rate' => $freightTaxRate, 'freight_tax_amount' => $freightTax,
                'order_total' => $total, 'round_off' => round(round($total) - $total, 2), 'grand_total' => round($total),
                'advance_received' => $received, 'student_advance_applied' => $so['student_advance'] ? (float)$so['student_advance']['used_on_order'] : 0.0,
                'received' => $so['money']['received'], 'legacy_advance_unreconciled' => $so['money']['legacy_advance_unreconciled'],
                'balance_due' => $balance, 'on_account_with_us' => round($onAccount, 2),
                'advance_requested' => $type === 'proforma' ? $balance : 0.0],
        ]);
    }

    private function lock(Request $request, int $id, bool $orBookedHere = false): array
    {
        $row = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$id]);
        if (!$row) throw AppException::notFound('Sales order');
        if (!($orBookedHere && $row['origin_location_id'] !== null && Scope::allows($request->user, (int)$row['origin_location_id']))) Scope::assert($request, (int)$row['fulfil_location_id']);
        return $row;
    }

    /** FR-040: an early date needs `accept_date` (the planner's approved promise). */
    private function promiseGate(array $d): void
    {
        if (!$d['confirm']) return;
        $this->assertEarlyPromise(
            $d['header']['required_date'],
            $d['lines'],
            $d['header']['fulfil_location_id'],
            $d['header']['school_id'],
            (bool)$d['accept_date']
        );
    }

    private function assertEarlyPromise(string $requiredDate, array $lines, int $fulfilLocationId, ?int $schoolId, bool $acceptDate): void
    {
        if ($acceptDate) return;
        $p = SalesOrderService::promise(
            array_map(fn($l) => ['variant_id' => (int)$l['variant_id'], 'qty' => (float)$l['qty']], $lines),
            $fulfilLocationId,
            $schoolId
        );
        if ($requiredDate < $p['earliest']) {
            throw new AppException(
                'The required date is earlier than stock and production allow (earliest ' . date('d M Y', strtotime($p['earliest'])) . '). Confirm the promised date to continue.',
                409,
                'promise_warning',
                ['promise' => $p]
            );
        }
    }

    private function read(Request $request): array
    {
        $in = new Input($request->body());
        $channel = $in->enum('channel', ['school', 'wholesale', 'institution', 'website', 'retail'], true, null, 'Channel');
        $h = [
            'channel'            => $channel,
            'party_id'           => $in->int('party_id', true, 1, PHP_INT_MAX, 'Customer / school'),
            'school_id'          => $in->int('school_id', false, 1),
            // A student's own order (meeting 2): their advance settles it at delivery.
            'student_id'         => $in->int('student_id', false, 1),
            'ship_to'            => $in->str('ship_to', false, 255),
            'fulfil_location_id' => $in->int('fulfil_location_id', true, 1, PHP_INT_MAX, 'Ship-from location'),
            'order_date'         => $in->date('order_date', true, 'Order date'),
            'required_date'      => $in->date('required_date', true, 'Required date'),
            'discount_amount'    => $in->money('discount_amount', false, true) ?? 0.0,
            'discount_reason'    => $in->str('discount_reason', false, 255, 'Discount reason'),
            'freight_charge'     => $in->money('freight_charge', false, true) ?? 0.0,
            'freight_tax_rate'   => $in->num('freight_tax_rate', false, 0, 28, 'Freight GST %'),
            'delivery_method'    => $in->str('delivery_method', false, 40),
            'customer_po_ref'    => $in->str('customer_po_ref', false, 60),
            'notes'              => $in->str('notes', false, 2000),
            // Where and from when the customer collects (brief v2 S2): a shop, a stall or the school.
            'collect_location_id'=> $in->int('collect_location_id', false, 1),
            'collect_from'       => $in->date('collect_from', false, 'Collect from'),
        ];
        // Where the order was booked (brief v2 XBR-03); defaults to the user's own counter, else the ship-from location.
        if ($in->has('origin_location_id')) $h['origin_location_id'] = $in->int('origin_location_id', false, 1);
        if ($in->has('salesperson_id')) $h['salesperson_id'] = $in->int('salesperson_id', false, 1);
        $confirm = $in->bool('confirm');
        $accept = $in->bool('accept_date');
        $legacy = $in->money('advance_amount', false, true) ?? 0.0;
        $receipt = null;
        $rawReceipt = $request->body()['advance_receipt'] ?? null;
        if ($rawReceipt !== null) {
            $ri = new Input(is_array($rawReceipt) ? $rawReceipt : []);
            $receipt = ['amount' => $ri->money('amount', true), 'method' => $ri->enum('method', OrderPayments::METHODS, true),
                'location_id' => $ri->int('location_id', true, 1), 'payment_date' => $ri->date('payment_date', false), 'reference' => $ri->str('reference', false, 80)];
            if (in_array($receipt['method'], ['upi', 'card', 'bank'], true) && !$receipt['reference']) $ri->fail('reference', 'Enter the payment reference');
            if ($receipt['payment_date'] !== null && $receipt['payment_date'] > date('Y-m-d')) $ri->fail('payment_date', 'Receipt date cannot be in the future');
            $in->absorb($ri, 'advance_receipt');
        }
        if (!empty($h['salesperson_id']) && !Database::value('SELECT 1 FROM staff WHERE id = ? AND is_salesperson = 1', [$h['salesperson_id']])) $in->fail('salesperson_id', 'Choose a salesperson from the staff list');
        if ($h['student_id']) {
            $stu = Database::fetch('SELECT school_id FROM students WHERE id = ?', [$h['student_id']]);
            if (!$stu) $in->fail('student_id', 'Student not found');
            elseif ($h['school_id'] && (int)$stu['school_id'] !== (int)$h['school_id']) $in->fail('student_id', 'This student is at another school');
            elseif (!$h['school_id']) $h['school_id'] = (int)$stu['school_id'];
        }
        $rows = $in->rows('lines', true, 300, 'SKU / size / qty');
        $raw = [];
        $lineIds = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $lineIds[] = $li->int('so_line_id', false, 1);
            $raw[] = [
                'variant_id'      => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item'),
                'qty'             => $li->qty('qty', true, false, 'Qty'),
                'rate'            => $li->money('rate', false, true),
                'discount_pct'    => $li->num('discount_pct', false, 0, 100) ?? 0.0,
                'override_reason' => $li->str('override_reason', false, 120),
                'printed_name'    => $li->str('printed_name', false, 120),
                'role_title'      => $li->str('role_title', false, 120),
                'logo_ref'        => $li->str('logo_ref', false, 255),
                'placement'       => $li->str('placement', false, 80),
                'preview_ref'     => $li->str('preview_ref', false, 255),
                'proof_approved'  => $li->bool('proof_approved') ? 1 : 0,
                // How the line is met and what kind of fit it is (requiremt2.md 6.3 §6).
                'fulfilment'      => $li->enum('fulfilment', array_keys(OrderTracking::METHODS), false, null, 'Method'),
                'fit_type'        => $li->enum('fit_type', MeasurementController::FITS, false, 'standard', 'Fit'),
                'pattern_id'      => $li->int('pattern_id', false, 1),
                'line_note'       => $li->str('line_note', false, 255, 'Instructions'),
                'cloth_metres'    => ($cm = $li->num('cloth_metres', false, 0.05, 50, 'Cloth for one piece')) !== null ? number_format($cm, 3, '.', '') : null,
            ];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        if ($h['required_date'] < $h['order_date']) throw AppException::validation(['required_date' => 'Required date is before the order date']);
        $party = Database::fetch('SELECT id, is_customer, is_school, is_institution, is_active FROM parties WHERE id = ?', [$h['party_id']]);
        if (!$party || !(int)$party['is_active'] || !((int)$party['is_customer'] || (int)$party['is_school'] || (int)$party['is_institution'])) {
            throw AppException::validation(['party_id' => 'Choose an active customer, school or institution']);
        }
        $loc = Stock::location($h['fulfil_location_id']);
        if (!(int)$loc['tracks_stock']) throw AppException::validation(['fulfil_location_id' => 'Ship from a location that holds stock']);
        if ($h['collect_location_id']) {
            $cl = Stock::location($h['collect_location_id']);
            if (!(int)$cl['is_active'] || !(int)$cl['tracks_stock']) throw AppException::validation(['collect_location_id' => 'Collect at an active shop, stall or school stockroom']);
        }

        if ($h['freight_charge'] > 0) {
            $h['freight_tax_rate'] = $h['freight_tax_rate'] !== null ? round((float)$h['freight_tax_rate'], 2) : (float)Settings::num('sales_freight_tax_rate', 18);
        } else {
            $h['freight_tax_rate'] = 0.0;
        }
        $priced = SalesOrderService::priceLines(['channel' => $channel, 'school_id' => $h['school_id'], 'party_id' => $h['party_id'], 'order_date' => $h['order_date']], $raw, withFulfilment: true);
        $lines = $priced['lines'];
        $overrides = $priced['overrides'];
        $totals = SalesOrderService::totals($lines, $h['discount_amount'], (float)$h['freight_charge'], (float)$h['freight_tax_rate']);
        if ($h['discount_amount'] > $totals['before_discount']) throw AppException::validation(['discount_amount' => 'Discount is more than the order value']);
        $discountEval = SalesOrderService::evaluateDiscounts($lines, (float)$h['discount_amount'], $h['discount_reason'], $priced['line_caps'], $totals['before_discount']);
        $h += array_intersect_key($totals, array_flip(['subtotal', 'tax_amount', 'freight_tax_amount', 'total']));
        foreach ($lines as $i => &$line) $line['amount'] = $totals['lines'][$i]['total'];
        unset($line);
        if ($receipt && $receipt['amount'] > $h['total']) throw AppException::validation(['advance_receipt.amount' => 'Receipt is more than the order value']);
        return ['header' => $h, 'lines' => $lines, 'line_ids' => $lineIds, 'confirm' => $confirm, 'accept_date' => $accept, 'overrides' => $overrides, 'receipt' => $receipt, 'legacy_advance' => $legacy, 'discount_eval' => $discountEval];
    }
}
