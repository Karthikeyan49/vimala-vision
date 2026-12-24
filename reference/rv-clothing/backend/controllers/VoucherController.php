<?php
declare(strict_types=1);

/**
 * SL-08 Credit Vouchers (database/018_pos_plus.sql, services/PosTenders.php) — docs/ERP-GAP-ANALYSIS.md POS-e.
 *
 * A voucher is value given back for a counter return instead of cash (PosController::returnBill, refund_type
 * voucher) or issued by hand (vouchers.manage). It is spent as a tender at any counter, online only, in one or
 * several bills: the voucher row is locked while it is spent, so the same value can never be spent twice. It
 * expires after `voucher_validity_days`; cancelling or extending needs `vouchers.manage`.
 */
class VoucherController
{
    private const SORT = ['issued' => 'v.issued_at', 'code' => 'v.code', 'amount' => 'v.amount', 'balance' => 'v.balance', 'expires' => 'v.expires_on'];
    private const FLOATS = ['amount', 'balance'];

    // GET /vouchers?tab=active|redeemed|expired|cancelled&search=&location_id=&from=&to=
    public function index(Request $request): void
    {
        PosTenders::expireOld();
        $params = [];
        $where = ' WHERE 1 = 1';
        $tab = (string)$request->query('tab', '');
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND v.location_id = ?'; $params[] = $loc; }
        if ($from = (string)$request->query('from', '')) { $where .= ' AND DATE(v.issued_at) >= ?'; $params[] = $from; }
        if ($to = (string)$request->query('to', '')) { $where .= ' AND DATE(v.issued_at) <= ?'; $params[] = $to; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $digits = preg_replace('/\D/', '', $search);
            $or = ['v.code LIKE ?', 'v.customer_name LIKE ?'];
            array_push($params, '%' . strtoupper(preg_replace('/^CV-?/i', '', $search)) . '%', "%$search%");
            if (strlen($digits) >= 3) { $or[] = 'v.customer_phone LIKE ?'; $params[] = "%$digits%"; }
            $where .= ' AND (' . implode(' OR ', $or) . ')';
        }
        $where .= Scope::sql($request->user, 'v.location_id', $params);
        $counts = Cast::counts("SELECT v.status AS k, COUNT(*) AS c FROM credit_vouchers v $where GROUP BY v.status", $params);
        $open = Database::fetch("SELECT COALESCE(SUM(v.balance),0) AS balance, COUNT(*) AS n FROM credit_vouchers v $where AND v.status = 'active'", $params);
        if (in_array($tab, ['active', 'redeemed', 'expired', 'cancelled'], true)) { $where .= ' AND v.status = ?'; $params[] = $tab; }
        [$rows, $pg] = ListQuery::run($request,
            'v.*, l.name AS location_name, u.name AS issued_by_name, r.return_no, b.bill_no AS source_bill_no',
            'FROM credit_vouchers v JOIN locations l ON l.id = v.location_id LEFT JOIN users u ON u.user_id = v.issued_by
             LEFT JOIN sales_returns r ON r.id = v.source_return_id LEFT JOIN pos_bills b ON b.id = v.source_bill_id' . $where,
            $params, self::SORT, 'issued', 'desc');
        Response::paginated(Cast::rows($rows, self::FLOATS, [], ['location_id', 'source_return_id', 'source_bill_id']), $pg, 200,
            ['summary' => ['counts' => $counts, 'outstanding' => (float)$open['balance'], 'active' => (int)$open['n']]]);
    }

    // GET /vouchers/{id} — also what the printed slip shows.
    public function show(Request $request): void
    {
        PosTenders::expireOld();
        $v = self::load((int)$request->param('id'));
        Scope::assert($request, (int)$v['location_id']);
        Response::success($v);
    }

    // GET /pos/vouchers/lookup?code= — the counter checks a voucher before taking it as a tender.
    public function lookup(Request $request): void
    {
        PosTenders::expireOld();
        $code = PosTenders::normaliseCode((string)$request->query('code', ''));
        $id = (int)Database::value('SELECT id FROM credit_vouchers WHERE code = ?', [$code]);
        if (!$id) throw AppException::notFound("Voucher $code");
        $v = self::load($id);
        $v['usable'] = $v['status'] === 'active' && $v['balance'] > 0.004 && $v['expires_on'] >= date('Y-m-d');
        unset($v['redemptions'], $v['business']);
        Response::success($v);
    }

    // POST /vouchers  (Idempotency-Key required) { location_id, amount, customer_name?, customer_phone?, reason, valid_days? } — by hand.
    public function store(Request $request): void
    {
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Counter');
        $amount = $in->money('amount', true, false, 999999.99, 'Value');
        $name = $in->str('customer_name', false, 120, 'Customer');
        $phone = $in->phone('customer_phone', false, 'Mobile');
        $reason = $in->str('reason', true, 255, 'Reason');
        $days = $in->int('valid_days', false, 1, 730, 'Valid for (days)');
        $in->done();
        Scope::assert($request, $loc);
        Idempotency::run($request, 'vouchers.issue', function () use ($request, $loc, $amount, $name, $phone, $reason, $days) {
            $details = [
                'customer_name' => $name, 'customer_phone' => $phone, 'source_type' => 'manual', 'reason' => $reason,
            ];
            if ($amount > max(0, Settings::num('voucher_approval_above', 1000)) + 0.004) {
                Database::fetch('SELECT id FROM locations WHERE id = ? FOR UPDATE', [$loc]);
                $approval = Approvals::request($request, 'goodwill_voucher', 'location', $loc, $amount, $reason, $details + ['valid_days' => $days], $loc);
                return [['approval_id' => $approval], 'Voucher is waiting for approval', 202];
            }
            $id = PosTenders::issue($request, $loc, $amount, $details + ['expires_on' => $days ? date('Y-m-d', strtotime("+$days days")) : null]);
            return [self::load($id), 'Voucher ' . Database::value('SELECT code FROM credit_vouchers WHERE id = ?', [$id]) . ' issued', 201];
        }, true);
    }

    public static function onGoodwillApproved(Request $request, array $approval): void
    {
        $details = $approval['payload'];
        $days = (int)($details['valid_days'] ?? 0);
        PosTenders::issue($request, (int)$approval['location_id'], (float)$approval['amount'], $details + [
            'approval_id' => (int)$approval['id'], 'issued_by' => (int)$approval['requested_by'],
            'expires_on' => $days ? date('Y-m-d', strtotime("+$days days")) : null,
        ]);
    }

    public static function onGoodwillRejected(Request $request, array $approval): void
    {
        Audit::log($request, 'goodwill_voucher_rejected', 'approval_requests', (int)$approval['id'], null, [
            'amount' => (float)$approval['amount'],
            'reason' => $approval['reason'],
        ]);
    }

    // POST /vouchers/{id}/cancel { reason } — the unused value is forfeited; used value stays used.
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Database::transaction(function () use ($request, $id, $reason) {
            $v = Database::fetch('SELECT * FROM credit_vouchers WHERE id = ? FOR UPDATE', [$id]);
            if (!$v) throw AppException::notFound('Voucher');
            Scope::assert($request, (int)$v['location_id']);
            if ($v['status'] === 'cancelled') throw AppException::invalidState('Already cancelled.');
            if ($v['status'] === 'redeemed' || (float)$v['balance'] <= 0.004) throw AppException::invalidState($v['code'] . ' is fully used — there is nothing left to cancel.');
            Database::execute("UPDATE credit_vouchers SET status = 'cancelled', cancelled_by = ?, cancelled_at = NOW(), cancel_reason = ? WHERE id = ?", [(int)$request->user['user_id'], $reason, $id]);
            Audit::log($request, 'voucher_cancelled', 'credit_vouchers', $id, ['status' => $v['status'], 'balance' => $v['balance']], ['reason' => $reason]);
        });
        Response::success(self::load($id), 'Voucher cancelled');
    }

    // POST /vouchers/{id}/extend { expires_on | days, reason }
    public function extend(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $on = $in->date('expires_on', false, 'New expiry date');
        $days = $in->int('days', false, 1, 730, 'Days to add');
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        if (!$on && !$days) throw AppException::validation(['expires_on' => 'Choose the new expiry date or the days to add']);
        Database::transaction(function () use ($request, $id, $on, $days, $reason) {
            $v = Database::fetch('SELECT * FROM credit_vouchers WHERE id = ? FOR UPDATE', [$id]);
            if (!$v) throw AppException::notFound('Voucher');
            Scope::assert($request, (int)$v['location_id']);
            if (in_array($v['status'], ['cancelled', 'redeemed'], true) || (float)$v['balance'] <= 0.004) throw AppException::invalidState($v['code'] . ' is ' . ($v['status'] === 'cancelled' ? 'cancelled' : 'fully used') . ' and cannot be extended.');
            $new = $on ?? date('Y-m-d', strtotime(max((string)$v['expires_on'], date('Y-m-d')) . " +$days days"));
            if ($new <= date('Y-m-d')) throw AppException::validation(['expires_on' => 'The new date must be after today']);
            if ($new <= $v['expires_on']) throw AppException::validation(['expires_on' => 'The new date must be after the current expiry (' . $v['expires_on'] . ')']);
            if ($new > date('Y-m-d', strtotime('+3 years'))) throw AppException::validation(['expires_on' => 'A voucher cannot run more than 3 years']);
            Database::execute("UPDATE credit_vouchers SET expires_on = ?, status = 'active', extended_by = ?, extended_at = NOW() WHERE id = ?", [$new, (int)$request->user['user_id'], $id]);
            Audit::log($request, 'voucher_extended', 'credit_vouchers', $id, ['expires_on' => $v['expires_on'], 'status' => $v['status']], ['expires_on' => $new, 'reason' => $reason]);
        });
        Response::success(self::load($id), 'Voucher extended');
    }

    public static function load(int $id): array
    {
        $v = Database::fetch(
            'SELECT v.*, l.name AS location_name, u.name AS issued_by_name, cu.name AS cancelled_by_name, r.return_no, b.bill_no AS source_bill_no, p.name AS party_name,
                    ap.request_no AS approval_no
               FROM credit_vouchers v JOIN locations l ON l.id = v.location_id LEFT JOIN users u ON u.user_id = v.issued_by LEFT JOIN users cu ON cu.user_id = v.cancelled_by
               LEFT JOIN sales_returns r ON r.id = v.source_return_id LEFT JOIN pos_bills b ON b.id = v.source_bill_id LEFT JOIN parties p ON p.id = v.party_id
               LEFT JOIN approval_requests ap ON ap.id = v.approval_id WHERE v.id = ?', [$id]);
        if (!$v) throw AppException::notFound('Voucher');
        $v = Cast::row($v, self::FLOATS, [], ['location_id', 'source_return_id', 'source_bill_id', 'party_id', 'approval_id']);
        $v['redemptions'] = Cast::rows(Database::fetchAll(
            'SELECT r.id, r.amount, r.at, r.reversed_at, b.id AS bill_id, b.bill_no, l.name AS location_name FROM voucher_redemptions r JOIN pos_bills b ON b.id = r.bill_id LEFT JOIN locations l ON l.id = r.location_id
              WHERE r.voucher_id = ? ORDER BY r.id DESC', [$id]), ['amount'], [], ['bill_id']);
        $v['business'] = ['name' => Settings::get('business_name'), 'address' => Settings::get('business_address'), 'phone' => Settings::get('business_phone'), 'gstin' => Settings::get('business_gstin')];
        return $v;
    }
}
