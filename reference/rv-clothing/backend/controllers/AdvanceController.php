<?php
declare(strict_types=1);

/**
 * SL-04 Advances & Refunds (database/005_pos_students.sql, student_advances).
 *
 * Meeting 2: "we take an advance for a student's order against the student ID; at delivery it is
 * taken off; if the admission is cancelled the parent asks for the money back — that refund must
 * be approved by the admin / an authority." So:
 *
 *   deposit   money taken now (cash / UPI / bank), against a student, at a location (it counts
 *             in that counter's day close)
 *   applied   the advance used on a POS bill (PosController) or an order
 *   refund    money given back — only through an approval (services/Approvals.php, kind
 *             advance_refund): the cashier asks, someone with refunds.approve (not the asker)
 *             approves, and only then is the refund entry written
 *
 * The balance is always deposits − applied − refunds, read from the ledger.
 */
class AdvanceController
{
    private const SORT = ['date' => 'a.created_at', 'amount' => 'a.amount', 'student' => 's.name'];

    // GET /advances?kind=&school_id=&location_id=&from=&to=&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $kind = (string)$request->query('kind', '');
        if ($sch = (int)$request->query('school_id', 0)) { $where .= ' AND s.school_id = ?'; $params[] = $sch; }
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND a.location_id = ?'; $params[] = $loc; }
        if ($from = (string)$request->query('from', '')) { $where .= ' AND DATE(a.created_at) >= ?'; $params[] = $from; }
        if ($to = (string)$request->query('to', '')) { $where .= ' AND DATE(a.created_at) <= ?'; $params[] = $to; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (s.name LIKE ? OR s.admission_no = ? OR s.dhobi_no = ? OR a.entry_no LIKE ? OR a.reference LIKE ?)'; array_push($params, "%$search%", $search, $search, "%$search%", "%$search%"); }
        $where .= self::scope($request, $params);
        $reg = $where;
        $regParams = $params;
        if (in_array($kind, ['deposit', 'applied', 'refund'], true)) { $reg .= ' AND a.kind = ?'; $regParams[] = $kind; }
        [$rows, $pg] = ListQuery::run($request,
            'a.*, s.name AS student_name, s.student_code, s.admission_no, s.class_name, sc.name AS school_name, l.name AS location_name, u.name AS by_name, b.bill_no, so.so_no',
            'FROM student_advances a JOIN students s ON s.id = a.student_id LEFT JOIN schools sc ON sc.id = s.school_id LEFT JOIN locations l ON l.id = a.location_id
             LEFT JOIN users u ON u.user_id = a.created_by LEFT JOIN pos_bills b ON b.id = a.pos_bill_id LEFT JOIN sales_orders so ON so.id = a.sales_order_id' . $reg,
            $regParams, self::SORT, 'date', 'desc');
        $t = Database::fetch("SELECT COALESCE(SUM(IF(a.kind = 'deposit', a.amount, 0)),0) AS dep, COALESCE(SUM(IF(a.kind = 'applied', a.amount, 0)),0) AS app,
              COALESCE(SUM(IF(a.kind = 'refund', a.amount, 0)),0) AS ref FROM student_advances a JOIN students s ON s.id = a.student_id" . $where, $params);
        $pendingParams = [];
        $pendingWhere = " WHERE a.kind = 'advance_refund' AND a.ref_type = 'student' AND a.status = 'pending_approval'"
            . Scope::sql($request->user, 'a.location_id', $pendingParams);
        if ($loc) { $pendingWhere .= ' AND a.location_id = ?'; $pendingParams[] = $loc; }
        if ($sch) { $pendingWhere .= ' AND s.school_id = ?'; $pendingParams[] = $sch; }
        $pending = (int)Database::value('SELECT COUNT(*) FROM approval_requests a JOIN students s ON s.id = a.ref_id' . $pendingWhere, $pendingParams);
        Response::paginated(Cast::rows($rows, ['amount'], [], ['student_id', 'location_id', 'pos_bill_id', 'sales_order_id', 'approval_id']), $pg, 200, ['summary' => [
            'totals' => ['deposits' => (float)$t['dep'], 'applied' => (float)$t['app'], 'refunds' => (float)$t['ref'], 'balance' => round((float)$t['dep'] - (float)$t['app'] - (float)$t['ref'], 2)],
            'pending_refunds' => $pending,
        ]]);
    }

    /**
     * POST /students/{id}/advances (Idempotency-Key required) { amount, method: cash|upi|bank, reference?, purpose?, location_id, sales_order_id? }
     * An advance taken at a counter (or the office) against the student — optionally for one of their
     * orders, which it then settles at delivery.
     */
    public function deposit(Request $request): void
    {
        $sid = (int)$request->param('id');
        $in = new Input($request->body());
        $amount = $in->money('amount', true, false, 9999999.99, 'Amount');
        $method = $in->enum('method', ['cash', 'upi', 'bank'], true, null, 'Paid by');
        $ref = $in->str('reference', false, 60, 'Reference');
        $purpose = $in->str('purpose', false, 120, 'For');
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $soId = $in->int('sales_order_id', false, 1);
        $device = $in->int('device_id', false, 1);
        $in->done();
        if ($method !== 'cash' && !$ref && $method === 'bank') throw AppException::validation(['reference' => 'Give the bank reference']);
        Scope::assert($request, $loc);
        Idempotency::run($request, 'advances.deposit', function () use ($request, $sid, $amount, $method, $ref, $purpose, $loc, $soId, $device) {
            self::lockStudent($sid);
            if ($soId) {
                $so = Database::fetch('SELECT so_no, student_id, status, fulfil_location_id FROM sales_orders WHERE id = ?', [$soId]);
                if (!$so || (int)$so['student_id'] !== $sid) throw AppException::validation(['sales_order_id' => 'That order is not this student\'s']);
                Scope::assert($request, (int)$so['fulfil_location_id']);
                if ($so['status'] === 'cancelled') throw AppException::invalidState('That order is cancelled.');
                $purpose ??= 'For order ' . $so['so_no'];
            }
            $id = self::entry($request, $sid, 'deposit', (float)$amount, $method, $ref, $loc, ['purpose' => $purpose, 'sales_order_id' => $soId,
                // The drawer it goes into, when a manager takes it at someone else's counter.
                'shift_id' => $device && ($sh = PosShifts::openFor($device)) && (int)$sh['location_id'] === $loc ? (int)$sh['id'] : null]);
            $st = Database::fetch('SELECT s.name, s.phone, sc.name AS school FROM students s LEFT JOIN schools sc ON sc.id = s.school_id WHERE s.id = ?', [$sid]);
            Notify::send('advance_deposit', $st['phone'] ?? null, ['student' => $st['name'], 'school' => $st['school'], 'amount' => number_format((float)$amount, 2),
                'balance' => number_format(self::balance($sid), 2), 'entry_no' => (string)Database::value('SELECT entry_no FROM student_advances WHERE id = ?', [$id])], 'student_advance', $id, $loc);
            return [self::entryRow($id) + ['balance' => self::balance($sid), 'available' => self::available($sid)], 'Advance of ₹' . number_format((float)$amount, 2) . ' taken', 201];
        }, true);
    }

    /**
     * POST /students/{id}/refund-request (Idempotency-Key required) { amount, method: cash|upi|bank, reason, location_id }
     * Asks for a refund; nothing is paid until another person approves it.
     */
    public function requestRefund(Request $request): void
    {
        $sid = (int)$request->param('id');
        $in = new Input($request->body());
        $amount = $in->money('amount', true, false, 9999999.99, 'Amount');
        $method = $in->enum('method', ['cash', 'upi', 'bank'], true, null, 'Refund by');
        $reason = $in->str('reason', true, 255, 'Reason');
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $soId = $in->int('sales_order_id', false, 1);
        $ref = $in->str('reference', false, 60, 'Reference');
        $in->done();
        Scope::assert($request, $loc);
        Idempotency::run($request, 'advances.refund_request', function () use ($request, $sid, $amount, $method, $reason, $loc, $soId, $ref) {
            $s = self::lockStudent($sid);
            $bal = self::available($sid);
            if ((float)$amount > $bal + 0.004) throw AppException::businessRule(sprintf('%s has only ₹%s in advance.', $s['name'], number_format($bal, 2)));
            $so = $soId ? Database::fetch('SELECT so_no, student_id, fulfil_location_id FROM sales_orders WHERE id = ?', [$soId]) : null;
            if ($soId && (!$so || (int)$so['student_id'] !== $sid)) throw AppException::validation(['sales_order_id' => 'That order is not this student\'s']);
            if ($so) Scope::assert($request, (int)$so['fulfil_location_id']);
            $school = Database::value('SELECT name FROM schools WHERE id = ?', [$s['school_id']]);
            $aid = Approvals::request($request, 'advance_refund', 'student', $sid, (float)$amount, $reason, ['method' => $method, 'location_id' => $loc,
                'student_name' => $s['name'], 'student_code' => $s['student_code'], 'school_name' => $school, 'sales_order_id' => $soId,
                'so_no' => $so['so_no'] ?? null, 'reference' => $ref,
                // The drawer that will pay: the asker's, whoever approves it later.
                'shift_id' => PosShifts::forReturn($request, $loc, null)['id'] ?? null], $loc);
            return [['approval_id' => $aid, 'balance' => self::balance($sid), 'available' => round($bal - $amount, 2)], 'Refund of ₹' . number_format((float)$amount, 2) . ' sent for approval', 201];
        }, true);
    }

    /** Approvals handler (kind advance_refund): write the refund, if the advance still covers it. */
    public static function onRefundApproved(Request $request, array $approval): void
    {
        $sid = (int)$approval['ref_id'];
        $s = self::lockStudent($sid);
        $bal = self::available($sid);
        $amount = (float)$approval['amount'];
        if ($amount > $bal + 0.004) throw AppException::businessRule(sprintf('%s now has only ₹%s in advance; reject this request and ask again.', $s['name'], number_format($bal, 2)));
        $p = $approval['payload'] ?: [];
        // The asker's shift if it is still open, else the one now open on the same counter.
        $shift = !empty($p['shift_id']) ? Database::fetch('SELECT id, device_id, status FROM pos_shifts WHERE id = ?', [(int)$p['shift_id']]) : null;
        if ($shift && $shift['status'] !== 'open') $shift = PosShifts::openFor((int)$shift['device_id']);
        $eid = self::entry($request, $sid, 'refund', $amount, (string)($p['method'] ?? 'cash'), $p['reference'] ?? $approval['request_no'], isset($p['location_id']) ? (int)$p['location_id'] : null,
            ['approval_id' => (int)$approval['id'], 'shift_id' => $shift ? (int)$shift['id'] : null, 'sales_order_id' => $p['sales_order_id'] ?? null, 'note' => $approval['reason']]);
        Notify::send('refund_approved', $s['phone'] ?? null, ['student' => $s['name'], 'amount' => number_format($amount, 2), 'method' => (string)($p['method'] ?? 'cash'),
            'request_no' => (string)$approval['request_no']], 'student_advance', $eid, isset($p['location_id']) ? (int)$p['location_id'] : null);
    }

    /** The ledger of one student, oldest first, with the running balance. */
    public static function ledgerFor(int $studentId): array
    {
        $rows = Database::fetchAll('SELECT a.*, l.name AS location_name, u.name AS by_name, b.bill_no FROM student_advances a LEFT JOIN locations l ON l.id = a.location_id
              LEFT JOIN users u ON u.user_id = a.created_by LEFT JOIN pos_bills b ON b.id = a.pos_bill_id WHERE a.student_id = ? ORDER BY a.id', [$studentId]);
        $run = 0.0;
        foreach ($rows as &$r) {
            $run += $r['kind'] === 'deposit' ? (float)$r['amount'] : -(float)$r['amount'];
            $r['balance'] = round($run, 2);
        }
        unset($r);
        return Cast::rows($rows, ['amount', 'balance'], [], ['student_id', 'location_id', 'pos_bill_id', 'approval_id']);
    }

    public static function balance(int $studentId, bool $current = false): float
    {
        return round((float)Database::value("SELECT COALESCE(SUM(CASE kind WHEN 'deposit' THEN amount ELSE -amount END),0) FROM student_advances WHERE student_id = ?"
            . ($current ? ' FOR UPDATE' : ''), [$studentId]), 2);
    }

    /** Spendable student funds after open refund requests. Call with the student row locked before spending. */
    public static function available(int $studentId): float
    {
        $reserved = (float)Database::value("SELECT COALESCE(SUM(amount),0) FROM approval_requests
            WHERE kind = 'advance_refund' AND ref_type = 'student' AND ref_id = ? AND status = 'pending_approval' FOR UPDATE", [$studentId]);
        return round(max(0, self::balance($studentId, true) - $reserved), 2);
    }

    /** Row-locks the student so two counters cannot spend the same advance at once. */
    public static function lockStudent(int $studentId): array
    {
        $s = Database::fetch('SELECT * FROM students WHERE id = ? FOR UPDATE', [$studentId]);
        if (!$s) throw AppException::notFound('Student');
        return $s;
    }

    /** One ledger entry (inside the caller's transaction). */
    public static function entry(Request $request, int $studentId, string $kind, float $amount, ?string $method, ?string $reference, ?int $locationId, array $extra = []): int
    {
        if ($kind === 'applied' && $amount > self::available($studentId) + 0.004) {
            throw AppException::businessRule('Part of this student advance is reserved for a refund. Check the available balance.');
        }
        $id = Database::insert('student_advances', [
            'entry_no' => Sequence::next('student_advance'), 'student_id' => $studentId, 'kind' => $kind, 'amount' => round($amount, 2),
            'method' => $method, 'reference' => $reference, 'location_id' => $locationId, 'pos_bill_id' => $extra['pos_bill_id'] ?? null,
            'sales_order_id' => $extra['sales_order_id'] ?? null, 'approval_id' => $extra['approval_id'] ?? null,
            'shift_id' => in_array($method, ['cash', 'upi'], true) && $locationId ? ($extra['shift_id'] ?? PosShifts::forReturn($request, $locationId, null)['id'] ?? null) : null,
            'purpose' => $extra['purpose'] ?? null, 'note' => $extra['note'] ?? null, 'created_by' => (int)$request->user['user_id'],
        ]);
        Audit::log($request, 'advance_' . $kind, 'student_advances', $id, null, ['student_id' => $studentId, 'amount' => $amount, 'method' => $method]);
        return $id;
    }

    private static function entryRow(int $id): array
    {
        return Cast::row(Database::fetch('SELECT a.*, s.name AS student_name, s.student_code FROM student_advances a JOIN students s ON s.id = a.student_id WHERE a.id = ?', [$id]), ['amount'], [], ['student_id', 'location_id']);
    }

    /** Counter staff see their own locations' entries; office roles see all. */
    private static function scope(Request $request, array &$params): string
    {
        return Scope::sql($request->user, 'a.location_id', $params);
    }
}
