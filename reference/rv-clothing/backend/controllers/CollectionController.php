<?php
declare(strict_types=1);

/**
 * SL-12 Collections — the collection desk of a location (developer brief v2 D1, D3; DEL-02, DEL-03, XBR-01–03).
 *
 *   GET  /collections?location_id=&tab=ready|upcoming|uninformed|all&search=   orders collected here; search by order, phone, student, dhobi no.
 *   GET  /collections/{id}?location_id=      the order on the desk: what is left, handed over before, money by location, calls, stitching
 *   POST /collections/{id}/payment           { location_id, method, amount, reference? }   an advance or part payment taken here
 *   POST /collections/{id}/handover          { location_id, lines: [{line_id, qty}], payments?: [{method, amount, reference?}], allow_unpaid?, reason? }
 *   POST /collections/{id}/notify            { phone? }   the "ready to collect" message, logged as a contact attempt
 *   GET  /contact-attempts?ref_type=&ref_id=  POST /contact-attempts { ref_type, ref_id, phone?, channel?, result, prefers?, note?, next_call_at? }
 *
 * A handover is a dispatch from this location, delivered at once: the sale counts here (D8); the money counts where
 * each payment was received. A second handover of the same pieces is refused (only what is still open can go). With a
 * balance unpaid the handover is refused unless someone with `collections.release_unpaid` allows it with a reason (D7).
 * Dhobi-stitched pieces go only once their stitching is checked (D2).
 */
class CollectionController
{
    private const SORT = ['so' => 'so.so_no', 'from' => '(so.collect_from IS NULL) ASC, so.collect_from', 'required' => 'so.required_date', 'customer' => 'customer_name'];
    // Ready = the goods are ready (or at the point) and no dhobi stitching is still open: an order waiting for its numbers to be
    // stitched and checked is upcoming, not ready, since it cannot be handed over yet (D2). A marked line whose marking was never
    // queued (nothing checked for its quantity) is not ready either: the handover would be refused at the desk.
    private const READY = "((so.status IN ('ready','part_dispatched') OR EXISTS (SELECT 1 FROM sales_order_lines rl WHERE rl.so_id = so.id AND rl.at_point_qty > rl.dispatched_qty))
        AND NOT EXISTS (SELECT 1 FROM stitch_jobs sj WHERE sj.so_id = so.id AND sj.status IN ('to_do','sent_out','stitched'))
        AND NOT EXISTS (SELECT 1 FROM sales_order_lines dl JOIN item_variants dv ON dv.id = dl.variant_id JOIN items di ON di.id = dv.item_id
                         WHERE dl.so_id = so.id AND so.student_id IS NOT NULL AND COALESCE(NULLIF(di.dhobi_mark, 'none'), IF(di.dhobi_stitch = 1, 'stitch', 'none')) <> 'none'
                           AND COALESCE((SELECT SUM(sj2.qty) FROM stitch_jobs sj2 WHERE sj2.so_line_id = dl.id AND sj2.status = 'checked'), 0) < dl.qty))";
    private const INFORMED = "EXISTS (SELECT 1 FROM contact_attempts ca WHERE ca.ref_type = 'order' AND ca.ref_id = so.id AND ca.result IN ('answered','message_sent'))";

    public function index(Request $request): void
    {
        $params = [];
        $where = " WHERE so.collect_location_id IS NOT NULL AND so.status NOT IN ('draft','cancelled','delivered','dispatched')";
        if ($loc = (int)$request->query('location_id', 0)) { Scope::assert($request, $loc); $where .= ' AND so.collect_location_id = ?'; $params[] = $loc; }
        $where .= Scope::sql($request->user, 'so.collect_location_id', $params);
        $base = $where;
        $baseParams = $params;
        $tab = (string)$request->query('tab', 'ready');
        if ($tab === 'ready') $where .= ' AND ' . self::READY;
        if ($tab === 'upcoming') $where .= ' AND NOT ' . self::READY;
        if ($tab === 'uninformed') $where .= ' AND ' . self::READY . ' AND NOT ' . self::INFORMED;
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (so.so_no LIKE ? OR p.name LIKE ? OR p.mobile LIKE ? OR st.name LIKE ? OR st.phone LIKE ? OR st.dhobi_no = ? OR st.student_code = ? OR st.admission_no = ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", $search, $search, $search);
        }
        $from = 'FROM sales_orders so JOIN parties p ON p.id = so.party_id LEFT JOIN students st ON st.id = so.student_id LEFT JOIN schools sc ON sc.id = so.school_id
                 LEFT JOIN locations cl ON cl.id = so.collect_location_id';
        [$rows, $pg] = ListQuery::run($request,
            "so.id, so.so_no, so.status, so.order_date, so.required_date, so.collect_from, so.total, so.advance_amount, so.student_id, so.collect_location_id, cl.name AS collect_location_name,
             p.name AS customer_name, COALESCE(st.phone, p.mobile) AS phone, st.name AS student_name, st.dhobi_no, sc.name AS school_name,
             (SELECT SUM(l.qty) FROM sales_order_lines l WHERE l.so_id = so.id) AS ordered, (SELECT SUM(l.dispatched_qty) FROM sales_order_lines l WHERE l.so_id = so.id) AS handed,
             (SELECT SUM(l.at_point_qty) FROM sales_order_lines l WHERE l.so_id = so.id) AS at_point,
             " . self::READY . " AS is_ready, " . self::INFORMED . " AS informed,
             (SELECT MAX(ca.created_at) FROM contact_attempts ca WHERE ca.ref_type = 'order' AND ca.ref_id = so.id) AS last_contact",
            $from . $where, $params, self::SORT, 'from', 'asc');
        foreach ($rows as &$r) {
            $pos = OrderPayments::position(['id' => $r['id'], 'total' => $r['total'], 'advance_amount' => $r['advance_amount']]);
            $r['received'] = $pos['received'];
            $r['balance'] = $pos['balance'];
        }
        unset($r);
        $c = Database::fetch("SELECT COALESCE(SUM(" . self::READY . "),0) AS ready, COALESCE(SUM(NOT " . self::READY . "),0) AS upcoming,
                                     COALESCE(SUM(" . self::READY . " AND NOT " . self::INFORMED . "),0) AS uninformed, COUNT(*) AS a $from $base", $baseParams);
        Response::paginated(Cast::rows($rows, ['total', 'ordered', 'handed', 'at_point', 'received', 'balance', 'advance_amount'], ['is_ready', 'informed'], ['student_id', 'collect_location_id']), $pg, 200,
            ['summary' => ['counts' => ['ready' => (int)$c['ready'], 'upcoming' => (int)$c['upcoming'], 'uninformed' => (int)$c['uninformed'], 'all' => (int)$c['a']]]]);
    }

    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        Response::success(self::desk($request, $id, (int)$request->query('location_id', 0) ?: null));
    }

    public function payment(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Received at');
        $method = $in->enum('method', OrderPayments::METHODS, true, null, 'Paid by');
        $amount = $in->money('amount', true, false, 9999999.99, 'Amount');
        $ref = $in->str('reference', false, 80, 'Reference');
        $in->done();
        Scope::assert($request, $loc, 'where the money is received');
        Idempotency::run($request, 'collections.payment', function () use ($request, $id, $loc, $method, $amount, $ref) {
            $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$id]);
            if (!$so) throw AppException::notFound('Sales order');
            if (in_array($so['status'], ['draft', 'cancelled'], true)) throw AppException::invalidState('The order is ' . $so['status'] . '.');
            $pos = OrderPayments::position($so);
            if ($amount > $pos['balance'] + 0.004) throw AppException::businessRule(sprintf('Only %s is due on %s.', number_format($pos['balance'], 2), $so['so_no']));
            $handed = (float)Database::value('SELECT COALESCE(SUM(dispatched_qty),0) FROM sales_order_lines WHERE so_id = ?', [$id]);
            $p = OrderPayments::take($request, $so, $loc, $method, $amount, $handed > 0 ? 'balance' : 'advance', $ref);
            return [self::desk($request, $id, $loc), sprintf('%s: %s received', $p['receipt_no'], number_format($amount, 2)), 201];
        }, true);
    }

    public function handover(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Handed over at');
        $rows = $in->rows('lines', true, 300, 'line');
        $pays = $in->rows('payments', false, 5, 'payment');
        $amountTaken = $in->money('amount_taken', false, true, 9999999.99, 'Amount taken');
        $allow = $in->bool('allow_unpaid', false);
        $reason = $in->str('reason', false, 255, 'Reason');
        $payPlan = [];
        foreach ($pays as $k => $p) {
            if (!is_array($p)) { $in->fail("payments.$k", 'Invalid payment row'); continue; }
            $pi = new Input($p);
            $amt = $pi->money('amount', false, true, 9999999.99, 'Amount') ?? 0.0;
            $method = $pi->enum('method', OrderPayments::METHODS, false, 'cash', 'Paid by');
            $ref = $pi->str('reference', false, 80, 'Reference');
            $in->absorb($pi, "payments.$k");
            if ($amt > 0 && $method !== null) {
                $payPlan[] = ['method' => $method, 'amount' => round($amt, 2), 'reference' => $ref];
            }
        }
        $payTotal = round(array_sum(array_column($payPlan, 'amount')), 2);
        if ($amountTaken !== null && abs($payTotal - $amountTaken) > 0.004) {
            $in->fail('payments', sprintf('Payment parts add up to %s, not %s.', number_format($payTotal, 2), number_format($amountTaken, 2)));
        }
        $in->done();
        Scope::assert($request, $loc, 'the collection desk');
        Idempotency::run($request, 'collections.handover', function () use ($request, $id, $loc, $rows, $payPlan, $payTotal, $allow, $reason) {
            $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$id]);
            if (!$so) throw AppException::notFound('Sales order');
            if (!in_array($so['status'], ['confirmed', 'to_produce', 'ready', 'part_dispatched'], true)) throw AppException::invalidState('The order is ' . str_replace('_', ' ', $so['status']) . '.');
            $lines = [];
            $all = [];
            foreach (Database::fetchAll('SELECT sl.*, i.dhobi_stitch, i.dhobi_mark FROM sales_order_lines sl JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id WHERE sl.so_id = ? FOR UPDATE', [$id]) as $l) $all[(int)$l['id']] = $l;
            foreach ($rows as $i => $r) {
                $lid = (int)($r['line_id'] ?? 0);
                $q = round((float)($r['qty'] ?? 0), 3);
                if ($q <= 0) continue;
                $l = $all[$lid] ?? null;
                if (!$l) throw AppException::validation(["lines.$i" => 'A line does not belong to this order']);
                $label = Stock::variant((int)$l['variant_id'])['label'];
                $open = round((float)$l['qty'] - (float)$l['dispatched_qty'], 3);
                // Pieces already handed over are not handed over again.
                if ($q > $open + 0.0005) throw AppException::businessRule(sprintf('%s: %s already handed over; only %s is left.', $label, Stock::fmt((float)$l['dispatched_qty']), Stock::fmt($open)));
                // Dhobi-stitched pieces go once their stitching is checked (D2).
                if (($l['dhobi_mark'] !== 'none' || (int)$l['dhobi_stitch']) && $so['student_id']) {
                    $ok = (float)Database::value("SELECT COALESCE(SUM(qty),0) FROM stitch_jobs WHERE so_line_id = ? AND status = 'checked'", [$lid]);
                    if ($ok + 0.0005 < (float)$l['dispatched_qty'] + $q) throw AppException::businessRule(sprintf('%s: dhobi marking is checked on %s only — mark and check the rest first.', $label, Stock::fmt(max(0, $ok - (float)$l['dispatched_qty']))));
                }
                $lines[] = ['so_line_id' => $lid, 'qty' => $q];
            }
            if (!$lines) throw AppException::validation(['lines' => 'Enter what is handed over']);
            // Money taken now, at this desk (supports split modes; each part posts to its own money account).
            $takenIds = [];
            if ($payTotal > 0) {
                $dueBefore = OrderPayments::position($so)['balance'];
                if ($payTotal > $dueBefore + 0.004) throw AppException::businessRule(sprintf('Only %s is due on %s.', number_format($dueBefore, 2), $so['so_no']));
                foreach ($payPlan as $p) {
                    $taken = OrderPayments::take($request, $so, $loc, $p['method'], $p['amount'], 'balance', $p['reference']);
                    $takenIds[] = (int)$taken['id'];
                }
            }
            // D7: the goods handed over (all handovers so far, and these) must be paid for, unless allowed with a reason.
            $sumAmt = array_sum(array_map(fn($l) => (float)$l['amount'], $all)) ?: 1;
            $handedValue = 0.0;
            foreach ($all as $lid => $l) {
                $now = (float)$l['dispatched_qty'] + array_sum(array_map(fn($x) => $x['so_line_id'] === $lid ? $x['qty'] : 0, $lines));
                $handedValue += (float)$so['total'] * ((float)$l['amount'] / $sumAmt) * ($now / max(0.001, (float)$l['qty']));
            }
            $pos = OrderPayments::position($so);
            $unpaid = round($handedValue - $pos['credited'] - $pos['received'], 2);
            if ($unpaid > 0.5) {
                if (!$allow || !$reason) throw AppException::businessRule(sprintf('%s is still to be paid for what is handed over. Take it, or a supervisor allows the handover with a reason.', number_format($unpaid, 2)));
                if (!Permission::can($request->user, 'collections.release_unpaid')) throw AppException::forbidden('Handing over with a balance unpaid needs a supervisor.');
            }
            [$out, , $status] = DispatchController::packCore($request, $id, $loc, $lines, 'barcoded');
            if ($status === 202) throw AppException::businessRule('The order is held over the customer\'s credit limit; it needs a credit approval first.');
            $did = (int)$out['id'];
            Database::execute("UPDATE dispatches SET status = 'delivered', delivered_at = NOW(), dispatch_date = CURDATE(), delivery_proof = ?, handover = 1,
                               unpaid_allowed = ?, unpaid_reason = ?, unpaid_allowed_by = ? WHERE id = ?",
                ['Handed over at the counter', $unpaid > 0.5 ? $unpaid : null, $unpaid > 0.5 ? $reason : null, $unpaid > 0.5 ? (int)$request->user['user_id'] : null, $did]);
            if ($takenIds) {
                Database::execute('UPDATE order_payments SET dispatch_id = ? WHERE id IN (' . Database::placeholders($takenIds) . ')', array_merge([$did], $takenIds));
            }
            OrderPayments::allocate($id);
            SalesOrderService::refresh($id);
            Audit::log($request, 'order_handover', 'sales_orders', $id, null, ['dispatch_id' => $did, 'dispatch_no' => $out['dispatch_no'], 'location_id' => $loc, 'unpaid' => max(0, $unpaid), 'reason' => $reason, 'paid_now' => $payTotal]);
            return [self::desk($request, $id, $loc) + ['last_handover_id' => $did, 'last_dispatch_no' => $out['dispatch_no']], $out['dispatch_no'] . ': handed over' . ($unpaid > 0.5 ? ' with ' . number_format($unpaid, 2) . ' unpaid' : ''), 201];
        }, true);
    }

    public function notify(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $phone = $in->phone('phone', false);
        $in->done();
        $out = Database::transaction(function () use ($request, $id, $phone) {
            $so = Database::fetch('SELECT so.*, p.mobile, p.name AS customer_name, st.phone AS student_phone, st.name AS student_name, cl.name AS collect_name FROM sales_orders so JOIN parties p ON p.id = so.party_id
                                     LEFT JOIN students st ON st.id = so.student_id LEFT JOIN locations cl ON cl.id = so.collect_location_id WHERE so.id = ? FOR UPDATE', [$id]);
            if (!$so) throw AppException::notFound('Sales order');
            $location = $so['collect_location_id'] ?? $so['fulfil_location_id'] ?? null;
            if ($location) Scope::assert($request, (int)$location);
            $to = $phone ?? $so['student_phone'] ?? $so['mobile'];
            if (!$to) throw AppException::validation(['phone' => 'No phone number on the order — enter one']);
            $outcome = Notify::send('order_ready', $to, [
                'so_no' => $so['so_no'], 'customer_name' => (string)($so['student_name'] ?? $so['customer_name']),
                'location' => (string)($so['collect_name'] ?? ''),
                'balance' => number_format(OrderPayments::position($so)['balance'], 2),
            ], 'sales_order', $id, $location ? (int)$location : null, true);
            $queued = $outcome['status'] === 'queued';
            $message = match ($outcome['status']) {
                'queued' => 'Ready message queued',
                'duplicate' => 'Ready message already queued or attempted today',
                'uncertain' => 'Review the previous ready message with the provider before resending',
                'opted_out' => 'Recipient opted out of service messages',
                'disabled' => 'Ready messaging is switched off',
                'invalid_phone' => 'Enter a valid mobile number to send a ready message',
                default => 'Could not queue the ready message',
            };
            $channel = $queued ? Database::value('SELECT channel FROM message_outbox WHERE id = ?', [$outcome['id']]) : null;
            Database::insert('contact_attempts', [
                'ref_type' => 'order', 'ref_id' => $id, 'phone' => Phone::normalise($to),
                'channel' => $channel === 'sms_http' ? 'sms' : 'whatsapp',
                'result' => $queued ? 'message_queued' : 'message_skipped',
                'message_outbox_id' => $queued ? $outcome['id'] : null,
                'note' => $message, 'created_by' => (int)$request->user['user_id'],
            ]);
            return [self::desk($request, $id, null) + ['notification' => $outcome], $message];
        });
        Response::success($out[0], $out[1]);
    }

    public function attempts(Request $request): void
    {
        $type = (string)$request->query('ref_type', 'order');
        $rid = (int)$request->query('ref_id', 0);
        if (!in_array($type, ['order', 'lead'], true) || !$rid) throw AppException::validation(['ref_id' => 'Name the order or lead']);
        Response::success(self::attemptsOf($type, $rid));
    }

    public function logAttempt(Request $request): void
    {
        $in = new Input($request->body());
        $type = $in->enum('ref_type', ['order', 'lead'], true, null, 'For');
        $rid = $in->int('ref_id', true, 1, PHP_INT_MAX, 'Order / lead');
        $d = [
            'phone' => $in->phone('phone', false),
            'channel' => $in->enum('channel', ['call', 'whatsapp', 'sms', 'visit'], false, 'call'),
            'result' => $in->enum('result', ['answered', 'no_answer', 'wrong_number', 'call_back', 'message_sent'], true, null, 'Result'),
            'prefers' => $in->enum('prefers', ['school', 'shop'], false, null, 'Prefers'),
            'note' => $in->str('note', false, 255),
            'next_call_at' => $in->str('next_call_at', false, 19, 'Call again'),
        ];
        $in->done();
        if ($d['next_call_at'] !== null && strtotime($d['next_call_at']) === false) throw AppException::validation(['next_call_at' => 'Not a date / time']);
        if ($type === 'order' && !Database::value('SELECT 1 FROM sales_orders WHERE id = ?', [$rid])) throw AppException::notFound('Sales order');
        if ($type === 'lead' && !Database::value('SELECT 1 FROM leads WHERE id = ?', [$rid])) throw AppException::notFound('Lead');
        $id = Database::insert('contact_attempts', $d + ['ref_type' => $type, 'ref_id' => $rid, 'created_by' => (int)$request->user['user_id'],
            'next_call_at' => $d['next_call_at'] ? date('Y-m-d H:i:s', strtotime($d['next_call_at'])) : null]);
        Response::success(['id' => $id, 'attempts' => self::attemptsOf($type, $rid)], 'Call logged', 201);
    }

    private static function attemptsOf(string $type, int $id): array
    {
        return Cast::rows(Database::fetchAll('SELECT ca.*, u.name AS by_name FROM contact_attempts ca LEFT JOIN users u ON u.user_id = ca.created_by
                                                WHERE ca.ref_type = ? AND ca.ref_id = ? ORDER BY ca.id DESC', [$type, $id]), [], [], ['ref_id', 'created_by']);
    }

    /** An order as the desk sees it. */
    public static function desk(Request $request, int $id, ?int $loc): array
    {
        $so = SalesOrderController::load($id);
        $here = $loc ?? $so['collect_location_id'] ?? null;
        if ($here) Scope::assert($request, (int)$here);
        $so['desk_location_id'] = $here;
        foreach ($so['lines'] as &$l) {
            $l['open_qty'] = round($l['qty'] - $l['dispatched_qty'], 3);
            $l['here_qty'] = $here ? (float)Stock::available($l['variant_id'], (int)$here) : null;
            $flags = Database::fetch('SELECT i.dhobi_stitch, i.dhobi_mark FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?', [$l['variant_id']]);
            $dm = $flags && $flags['dhobi_mark'] && $flags['dhobi_mark'] !== 'none' ? (string)$flags['dhobi_mark'] : (!empty($flags['dhobi_stitch']) ? 'stitch' : 'none');
            $l['dhobi_mark'] = $dm;
            $l['dhobi_stitch'] = $dm !== 'none';
            $l['stitch_checked'] = (float)Database::value("SELECT COALESCE(SUM(qty),0) FROM stitch_jobs WHERE so_line_id = ? AND status = 'checked'", [$l['id']]);
        }
        unset($l);
        $so['money'] = OrderPayments::position($so);
        $so['payments'] = Cast::rows(Database::fetchAll('SELECT op.*, l.name AS location_name, u.name AS by_name FROM order_payments op JOIN locations l ON l.id = op.location_id
                                                          LEFT JOIN users u ON u.user_id = op.received_by WHERE op.so_id = ? ORDER BY op.id DESC', [$id]), ['amount'], [], ['location_id', 'payment_id', 'received_by']);
        $so['handovers'] = Cast::rows(Database::fetchAll(
            "SELECT d.id, d.dispatch_no, d.status, d.handover, d.delivered_at, d.unpaid_allowed, d.unpaid_reason, l.name AS location_name,
                    (SELECT GROUP_CONCAT(CONCAT(TRIM(TRAILING '.000' FROM dl.qty), ' × ', i.name, IF(v.size IS NULL OR v.size = '', '', CONCAT(' ', v.size))) SEPARATOR ', ')
                       FROM dispatch_lines dl JOIN item_variants v ON v.id = dl.variant_id JOIN items i ON i.id = v.item_id WHERE dl.dispatch_id = d.id) AS items
               FROM dispatches d JOIN locations l ON l.id = d.location_id WHERE d.so_id = ? AND d.status <> 'cancelled' ORDER BY d.id DESC", [$id]), ['unpaid_allowed'], ['handover']);
        $so['attempts'] = self::attemptsOf('order', $id);
        $so['stitch_jobs'] = StitchController::forOrder($id);
        $so['student'] = $so['student_id'] ? Cast::row(Database::fetch('SELECT id, name, phone, dhobi_no, class_name FROM students WHERE id = ?', [(int)$so['student_id']]), [], [], ['id']) : null;
        $so['is_ready'] = (bool)Database::value('SELECT ' . self::READY . ' FROM sales_orders so WHERE so.id = ?', [$id]);
        return $so;
    }

    /** GET /collections/handovers/{id}/receipt — printable handover receipt (80 mm / A5). */
    public function receipt(Request $request): void
    {
        $did = (int)$request->param('id');
        $d = Database::fetch(
            "SELECT d.id, d.dispatch_no, d.so_id, d.location_id, d.status, d.handover, d.dispatch_date, d.delivered_at,
                    d.unpaid_allowed, d.unpaid_reason, d.unpaid_allowed_by,
                    so.so_no, so.status AS so_status, so.total AS so_total, so.advance_amount AS so_advance_amount,
                    so.student_credit, so.student_id, so.party_id, so.school_id,
                    p.name AS customer_name, p.mobile AS customer_mobile,
                    l.name AS location_name, l.address AS location_address,
                    u.name AS handed_over_by_name, au.name AS unpaid_allowed_by_name
               FROM dispatches d
               JOIN sales_orders so ON so.id = d.so_id
               JOIN parties p ON p.id = so.party_id
               JOIN locations l ON l.id = d.location_id
               LEFT JOIN users u ON u.user_id = d.packed_by
               LEFT JOIN users au ON au.user_id = d.unpaid_allowed_by
              WHERE d.id = ?",
            [$did]
        );
        if (!$d || !(int)$d['handover']) throw AppException::notFound('Collection handover');
        Scope::assert($request, (int)$d['location_id'], 'the collection desk');
        if ($d['status'] === 'cancelled') throw AppException::invalidState('This handover was cancelled.');

        $soId = (int)$d['so_id'];
        $items = Cast::rows(Database::fetchAll(
            'SELECT dl.id, dl.variant_id, dl.qty, v.size, i.name AS item_name, i.uom
               FROM dispatch_lines dl
               JOIN item_variants v ON v.id = dl.variant_id
               JOIN items i ON i.id = v.item_id
              WHERE dl.dispatch_id = ?
              ORDER BY i.name, v.sort_order, v.size, dl.id',
            [$did]
        ), ['qty'], [], ['id', 'variant_id']);

        $student = $d['student_id'] ? Cast::row(Database::fetch(
            'SELECT s.id, s.name, s.phone, s.dhobi_no, s.class_name, s.section, sc.name AS school_name
               FROM students s LEFT JOIN schools sc ON sc.id = s.school_id
              WHERE s.id = ?',
            [(int)$d['student_id']]
        ), [], [], ['id']) : null;

        $soRow = ['id' => $soId, 'total' => (float)$d['so_total'], 'advance_amount' => (float)$d['so_advance_amount'], 'student_credit' => (float)$d['student_credit'], 'status' => (string)$d['so_status']];
        $pos = OrderPayments::position($soRow);

        $deliveredAt = $d['delivered_at'];
        $handoverAuditId = null;
        $orderPayAudit = [];
        if ($deliveredAt !== null) {
            foreach (Database::fetchAll(
                "SELECT id, action, new_value FROM audit_log
                  WHERE entity = 'sales_orders' AND entity_id = ? AND action IN ('order_handover', 'order_payment')
                  ORDER BY id",
                [$soId]
            ) as $al) {
                $payload = json_decode((string)$al['new_value'], true);
                if (!is_array($payload)) continue;
                if ($al['action'] === 'order_handover' && (int)($payload['dispatch_id'] ?? 0) === $did && $handoverAuditId === null) {
                    $handoverAuditId = (int)$al['id'];
                } elseif ($al['action'] === 'order_payment' && isset($payload['id'])) {
                    $orderPayAudit[(int)$payload['id']] = (int)$al['id'];
                }
            }
        }

        $allOps = Cast::rows(Database::fetchAll(
            "SELECT op.id, op.receipt_no, op.kind, op.method, op.reference, op.dispatch_id, op.payment_id, op.created_at,
                    l.name AS location_name, u.name AS by_name, p.amount AS gross_amount
               FROM order_payments op
               JOIN payments p ON p.id = op.payment_id
               JOIN locations l ON l.id = op.location_id
               LEFT JOIN users u ON u.user_id = op.received_by
              WHERE op.so_id = ? AND p.status = 'posted'
              ORDER BY op.id",
            [$soId]
        ), ['gross_amount'], [], ['id', 'dispatch_id', 'payment_id']);

        $refundedBefore = [];
        $opPayIds = array_values(array_filter(array_unique(array_map(fn($op) => (int)($op['payment_id'] ?? 0), $allOps))));
        if ($opPayIds) {
            $refundRows = Database::fetchAll(
                "SELECT r.id, r.refund_of_id, r.amount, r.created_at
                   FROM payments r
                  WHERE r.refund_of_id IN (" . Database::placeholders($opPayIds) . ") AND r.status = 'posted'",
                $opPayIds
            );
            $sameSecRefundIds = [];
            foreach ($refundRows as $rf) {
                if ($deliveredAt !== null && $rf['created_at'] === $deliveredAt && $handoverAuditId !== null) {
                    $sameSecRefundIds[] = (int)$rf['id'];
                }
            }
            $refundAudit = [];
            if ($sameSecRefundIds) {
                foreach (Database::fetchAll(
                    "SELECT entity_id, MIN(id) AS aid FROM audit_log
                      WHERE entity = 'payments' AND action = 'payment_refunded' AND entity_id IN (" . Database::placeholders($sameSecRefundIds) . ")
                      GROUP BY entity_id",
                    $sameSecRefundIds
                ) as $ra) {
                    $refundAudit[(int)$ra['entity_id']] = (int)$ra['aid'];
                }
            }
            foreach ($refundRows as $rf) {
                $isBefore = $deliveredAt === null
                    || $rf['created_at'] < $deliveredAt
                    || ($rf['created_at'] === $deliveredAt && $handoverAuditId !== null && isset($refundAudit[(int)$rf['id']]) && $refundAudit[(int)$rf['id']] < $handoverAuditId);
                if ($isBefore) {
                    $pid = (int)$rf['refund_of_id'];
                    $refundedBefore[$pid] = round(($refundedBefore[$pid] ?? 0.0) + (float)$rf['amount'], 2);
                }
            }
        }

        $firstNowOpId = null;
        foreach ($allOps as $op) {
            if ($op['dispatch_id'] !== null && (int)$op['dispatch_id'] === $did) {
                $firstNowOpId = (int)$op['id'];
                break;
            }
        }

        $paidNow = [];
        $paidBeforeItems = [];
        $byMode = [];
        foreach ($allOps as $op) {
            $opDid = $op['dispatch_id'] !== null ? (int)$op['dispatch_id'] : null;
            $pid = (int)($op['payment_id'] ?? 0);
            $gross = (float)$op['gross_amount'];
            $amt = $opDid === $did ? $gross : round($gross - ($refundedBefore[$pid] ?? 0.0), 2);
            unset($op['gross_amount'], $op['payment_id']);
            $op['amount'] = $amt;
            if ($amt <= 0.004) continue;
            if ($opDid === $did) {
                $paidNow[] = $op;
                $m = (string)$op['method'];
                $byMode[$m] = round(($byMode[$m] ?? 0.0) + $amt, 2);
            } elseif ($opDid !== null) {
                if ($opDid < $did) $paidBeforeItems[] = $op;
            } elseif ($deliveredAt === null || $op['created_at'] < $deliveredAt) {
                $paidBeforeItems[] = $op;
            } elseif ($op['created_at'] === $deliveredAt) {
                $isBefore = $firstNowOpId !== null
                    ? (int)$op['id'] < $firstNowOpId
                    : ($handoverAuditId !== null && isset($orderPayAudit[(int)$op['id']]) && $orderPayAudit[(int)$op['id']] < $handoverAuditId);
                if ($isBefore) $paidBeforeItems[] = $op;
            }
        }

        $legacyAdvance = $pos['legacy_advance_amount'] > 0 ? OrderPayments::legacyPosted($soId) : 0.0;
        $studentTaken = (float)Database::value("SELECT COALESCE(SUM(IF(kind = 'refund', -amount, amount)),0) FROM student_advances WHERE kind IN ('deposit','refund') AND sales_order_id = ?", [$soId]);
        $studentTaken = round($studentTaken + (float)$soRow['student_credit'], 2);
        $studentApplied = (float)Database::value("SELECT COALESCE(SUM(a.amount),0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN invoices i ON i.id = a.doc_id AND a.doc_type = 'invoice' WHERE i.so_id = ? AND i.status <> 'cancelled' AND p.status = 'posted' AND p.method = 'advance'", [$soId]);
        $studentCredit = round(max($studentApplied, $studentTaken), 2);
        $otherRows = Database::fetchAll(
            "SELECT a.amount, a.created_at AS alloc_at, p.id AS payment_id, p.created_at AS pay_at, i.source_type, i.source_id
               FROM payment_allocations a
               JOIN payments p ON p.id = a.payment_id
               JOIN invoices i ON i.id = a.doc_id AND a.doc_type = 'invoice'
              WHERE i.so_id = ? AND p.status = 'posted' AND p.method <> 'advance'
                AND (p.reference IS NULL OR (p.reference NOT LIKE 'ADV:%' AND p.reference NOT LIKE 'ORD:%'))",
            [$soId]
        );
        $sameSecPayIds = [];
        foreach ($otherRows as $or) {
            $at = $or['alloc_at'] ?? $or['pay_at'];
            if ($or['source_type'] === 'dispatch' && (int)$or['source_id'] >= $did) continue;
            if ($deliveredAt !== null && $at === $deliveredAt && $handoverAuditId !== null) {
                $sameSecPayIds[] = (int)$or['payment_id'];
            }
        }
        $payAudit = [];
        if ($sameSecPayIds) {
            foreach (Database::fetchAll(
                "SELECT entity_id, MIN(id) AS aid FROM audit_log
                  WHERE entity = 'payments' AND action IN ('payment_received', 'payment_allocated') AND entity_id IN (" . Database::placeholders($sameSecPayIds) . ")
                  GROUP BY entity_id",
                $sameSecPayIds
            ) as $pa) {
                $payAudit[(int)$pa['entity_id']] = (int)$pa['aid'];
            }
        }
        $otherAllocated = 0.0;
        foreach ($otherRows as $or) {
            if ($or['source_type'] === 'dispatch' && (int)$or['source_id'] >= $did) continue;
            $at = $or['alloc_at'] ?? $or['pay_at'];
            $isBefore = $deliveredAt === null
                || $at < $deliveredAt
                || ($at === $deliveredAt && $handoverAuditId !== null && isset($payAudit[(int)$or['payment_id']]) && $payAudit[(int)$or['payment_id']] < $handoverAuditId);
            if ($isBefore) $otherAllocated = round($otherAllocated + (float)$or['amount'], 2);
        }

        $paidBefore = round(array_sum(array_column($paidBeforeItems, 'amount')) + $legacyAdvance + $studentCredit + $otherAllocated, 2);
        $paidNowTotal = round(array_sum(array_column($paidNow, 'amount')), 2);
        // Credit notes and write-offs of a later day belong to today's balance (current_balance), not to this receipt.
        $credited = $deliveredAt === null ? $pos['credited'] : round((float)Database::value(
            "SELECT COALESCE(SUM(s.amount),0) FROM doc_settlements s JOIN invoices i ON i.id = s.doc_id AND s.doc_type = 'invoice'
              WHERE i.so_id = ? AND i.status <> 'cancelled' AND s.status = 'active' AND s.created_at <= ? AND NOT (i.source_type = 'dispatch' AND i.source_id >= ?)
                AND NOT EXISTS (SELECT 1 FROM dispatches x WHERE x.invoice_id = i.id AND x.status = 'cancelled')", [$soId, $deliveredAt, $did]), 2);
        $due = round($pos['total'] - $credited, 2);
        $balanceAfter = round(max(0.0, $due - $paidBefore - $paidNowTotal), 2);

        $paidNowByMode = [];
        foreach (OrderPayments::METHODS as $m) {
            if (($byMode[$m] ?? 0) > 0) $paidNowByMode[] = ['method' => $m, 'amount' => $byMode[$m]];
        }

        Response::success([
            'business' => InvoicePrintController::business(),
            'handover' => [
                'id' => (int)$d['id'],
                'dispatch_no' => $d['dispatch_no'],
                'date' => (string)($d['dispatch_date'] ?? substr((string)$d['delivered_at'], 0, 10)),
                'delivered_at' => $d['delivered_at'],
                'location_id' => (int)$d['location_id'],
                'location_name' => $d['location_name'],
                'location_address' => $d['location_address'],
                'handed_over_by_name' => $d['handed_over_by_name'],
                'unpaid_allowed' => $d['unpaid_allowed'] !== null ? round((float)$d['unpaid_allowed'], 2) : null,
                'unpaid_reason' => $d['unpaid_reason'],
                'unpaid_allowed_by_name' => $d['unpaid_allowed_by_name'],
                'so_id' => $soId,
                'so_no' => $d['so_no'],
                'so_status' => $d['so_status'],
            ],
            'customer' => ['name' => $d['customer_name'], 'mobile' => $d['customer_mobile']],
            'student' => $student,
            'items' => $items,
            'payment' => [
                'total' => $pos['total'],
                'credited' => $credited,
                'paid_before' => $paidBefore,
                'paid_before_items' => $paidBeforeItems,
                'student_credit' => $studentCredit,
                'legacy_advance' => $legacyAdvance,
                'other_allocated' => $otherAllocated,
                'paid_now' => $paidNow,
                'paid_now_by_mode' => $paidNowByMode,
                'paid_now_total' => $paidNowTotal,
                'balance_after' => $balanceAfter,
                'current_balance' => $pos['balance'],
            ],
        ]);
    }
}
