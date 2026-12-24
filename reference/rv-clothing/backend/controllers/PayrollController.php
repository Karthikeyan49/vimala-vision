<?php
declare(strict_types=1);

/**
 * TM-07 Payroll and salary advances (database/020_hr.sql, services/Payroll.php).
 *
 *   payroll.view    sees salaries, runs, slips, advances (and everyone's pay set-up)
 *   payroll.manage  generates, edits, finalises, reopens, pays; asks for and cancels advances; sets pay
 *   own payslips    any signed-in staff member, only their own, only once the payroll is finalised
 *
 * Payroll covers every location, so it is refused to a login limited to some locations.
 * A salary advance is a request in the Approvals queue (kind salary_advance): someone other than the asker
 * with payroll.manage approves, which pays it out; it is then recovered in instalments by the payroll runs.
 */
class PayrollController
{
    private const RUN_SORT = ['month' => 'pr.month', 'created' => 'pr.created_at', 'status' => 'pr.status', 'net' => 'pr.total_net', 'no' => 'pr.run_no'];
    private const ADV_SORT = ['created' => 'a.created_at', 'given' => '(a.given_on IS NULL) ASC, a.given_on', 'amount' => 'a.amount', 'staff' => 's.name', 'no' => 'a.adv_no'];
    private const LINE_MONEY = ['monthly_salary', 'daily_rate', 'present', 'half_days', 'paid_leave', 'holidays', 'week_offs', 'absent', 'lop_days', 'paid_days', 'gross_earned', 'commission', 'overtime_amount',
        'other_earnings', 'advance_recovery', 'pf_pct', 'pf', 'esi_pct', 'esi', 'other_deductions', 'net_pay', 'outstanding', 'piece_wages', 'employer_pf', 'employer_esi'];

    // ── Runs ──────────────────────────────────────────────────────────────────

    // GET /payroll/runs
    public function runs(Request $request): void
    {
        self::everyLocation($request);
        $counts = Cast::counts('SELECT status AS k, COUNT(*) AS c FROM payroll_runs GROUP BY status', []);
        [$rows, $pg] = ListQuery::run($request, 'pr.*, cu.name AS created_by_name', 'FROM payroll_runs pr LEFT JOIN users cu ON cu.user_id = pr.created_by WHERE 1 = 1' . self::statusFilter($request, $p), $p, self::RUN_SORT, 'month', 'desc');
        $due = (float)Database::value("SELECT COALESCE(SUM(pl.net_pay), 0) FROM payroll_lines pl JOIN payroll_runs pr ON pr.id = pl.run_id WHERE pr.status = 'finalised' AND pl.paid_at IS NULL");
        Response::paginated(Cast::rows($rows, ['total_earnings', 'total_deductions', 'total_net'], [], ['id', 'staff_count']), $pg, 200, ['summary' => [
            'counts' => ['draft' => $counts['draft'] ?? 0, 'finalised' => $counts['finalised'] ?? 0, 'paid' => $counts['paid'] ?? 0, 'all' => array_sum($counts)], 'unpaid_net' => $due]]);
    }

    // GET /payroll/runs/{id}
    public function show(Request $request): void
    {
        self::everyLocation($request);
        Response::success(self::runOut((int)$request->param('id')));
    }

    // POST /payroll/runs { month }
    public function generate(Request $request): void
    {
        self::everyLocation($request);
        $in = new Input($request->body());
        $cycle = $in->enum('pay_cycle', ['monthly', 'weekly'], false, 'monthly', 'Pay cycle');
        if ($cycle === 'weekly') {
            $from = $in->date('period_from', true, 'From');
            $to = $in->date('period_to', true, 'To');
            $loc = $in->int('location_id', false, 1);
            $types = array_values(array_filter((array)($in->raw('salary_types') ?? ['piece_rate']), fn($t) => in_array($t, ['piece_rate', 'daily'], true)));
            $in->done();
            if ($loc) Scope::assert($request, $loc);
            $r = Payroll::generateWeekly($request, (string)$from, (string)$to, $loc, $types ?: ['piece_rate']);
            Response::success(self::runOut($r['id']) + ['skipped' => $r['skipped']], 'Wage run prepared', 201);
        }
        $month = $in->str('month', true, 7, 'Month');
        $in->done();
        $r = Payroll::generate($request, AttendanceController::monthParam((string)$month));
        Response::success(self::runOut($r['id']) + ['skipped' => $r['skipped']], 'Payroll prepared', 201);
    }

    // POST /payroll/runs/{id}/regenerate
    public function regenerate(Request $request): void
    {
        self::everyLocation($request);
        $r = Payroll::regenerate($request, (int)$request->param('id'));
        Response::success(self::runOut($r['id']) + ['skipped' => $r['skipped'], 'kept_manual' => $r['kept_manual']], 'Payroll rebuilt from attendance');
    }

    // DELETE /payroll/runs/{id} — a draft only
    public function destroy(Request $request): void
    {
        self::everyLocation($request);
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $run = Payroll::lockRun($id);
            if ($run['status'] !== 'draft') throw AppException::invalidState('Only a draft payroll can be deleted. Reopen it first.');
            Database::execute('DELETE FROM payroll_lines WHERE run_id = ?', [$id]);
            Database::execute('DELETE FROM payroll_runs WHERE id = ?', [$id]);
            Audit::log($request, 'payroll_deleted', 'payroll_runs', $id, ['run_no' => $run['run_no'], 'month' => $run['month']], null);
        });
        Response::success(null, 'Draft payroll deleted');
    }

    // PUT /payroll/lines/{id} { commission?, overtime_amount?, other_earnings?, advance_recovery?, pf?, esi?, other_deductions?, notes? }
    public function updateLine(Request $request): void
    {
        self::everyLocation($request);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $data = [];
        foreach (['commission' => 'Commission', 'overtime_amount' => 'Overtime', 'other_earnings' => 'Other earnings', 'advance_recovery' => 'Advance recovery', 'pf' => 'PF', 'esi' => 'ESI', 'other_deductions' => 'Other deductions'] as $k => $label) {
            if ($in->has($k)) $data[$k] = $in->money($k, false, true, 10000000, $label) ?? 0.0;
        }
        if ($in->has('notes')) $data['notes'] = $in->str('notes', false, 255, 'Note');
        $in->done();
        if (!$data) throw AppException::validation(['other_earnings' => 'Nothing to change']);
        $line = Database::transaction(function () use ($request, $id, $data) {
            $l = Database::fetch('SELECT * FROM payroll_lines WHERE id = ? FOR UPDATE', [$id]);
            if (!$l) throw AppException::notFound('Payroll line');
            $run = Payroll::lockRun((int)$l['run_id']);
            if ($run['status'] !== 'draft') throw AppException::invalidState('This payroll is ' . $run['status'] . ' and locked. Reopen it to change a line.');
            $new = array_merge($l, $data);
            if (isset($data['advance_recovery']) && $data['advance_recovery'] > Payroll::outstanding((int)$l['staff_id']) + 0.004) {
                throw AppException::validation(['advance_recovery' => $l['staff_name'] . ' owes only ' . number_format(Payroll::outstanding((int)$l['staff_id']), 2) . ' in advances']);
            }
            $net = Payroll::net($new);
            if ($net < -0.004) throw AppException::validation(['other_deductions' => 'Deductions are ' . number_format(-$net, 2) . ' more than the pay']);
            $data['net_pay'] = $net;
            // The figures typed by hand are remembered: rebuilding the draft from attendance keeps them.
            $typed = array_values(array_intersect(array_keys($data), Payroll::MANUAL_FIELDS));
            if ($typed) $data['manual_fields'] = implode(',', array_values(array_unique(array_merge(array_filter(explode(',', (string)($l['manual_fields'] ?? ''))), $typed))));
            [$o, $n] = Audit::diff($l, $data);
            EditVersion::claim('payroll_lines', $id, EditVersion::from($request->body()), 'This salary line');
            Database::update('payroll_lines', $data, ['id' => $id]);
            Payroll::refreshTotals((int)$l['run_id']);
            if ($n) Audit::log($request, 'payroll_line_changed', 'payroll_lines', $id, $o, $n);
            return Database::fetch('SELECT * FROM payroll_lines WHERE id = ?', [$id]);
        });
        Response::success(self::castLine($line), 'Line saved');
    }

    // POST /payroll/runs/{id}/finalise
    public function finalise(Request $request): void
    {
        self::everyLocation($request);
        $id = (int)$request->param('id');
        Payroll::finalise($request, $id);
        Response::success(self::runOut($id), 'Payroll finalised');
    }

    // POST /payroll/runs/{id}/reopen { reason }
    public function reopen(Request $request): void
    {
        self::everyLocation($request);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Payroll::reopen($request, $id, (string)$reason);
        Response::success(self::runOut($id), 'Payroll reopened as a draft');
    }

    // POST /payroll/runs/{id}/pay (Idempotency-Key) { line_ids?, method: cash|bank|upi, account_id?, paid_on? }
    public function pay(Request $request): void
    {
        self::everyLocation($request);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $ids = $in->ids('line_ids', false, 1000, 'lines');
        $method = $in->enum('method', ['cash', 'bank', 'upi'], true, null, 'Paid by');
        $account = $in->int('account_id', false, 1);
        $paidOn = $in->date('paid_on', false, 'Paid on') ?? date('Y-m-d');
        $in->done();
        if ($paidOn > date('Y-m-d')) throw AppException::validation(['paid_on' => 'The payment date cannot be in the future']);
        Idempotency::run($request, 'payroll.pay', function () use ($request, $id, $ids, $method, $account, $paidOn) {
            $r = Payroll::pay($request, $id, $ids, (string)$method, $account, $paidOn);
            return [$r + ['run' => self::runOut($id)], $r['paid'] . ($r['paid'] === 1 ? ' salary' : ' salaries') . ' paid - ' . number_format($r['amount'], 2), 200];
        }, true);
    }

    // GET /payroll/runs/{id}/bank-transfer?unpaid=1 — the bank's upload list
    public function bankTransfer(Request $request): void
    {
        self::everyLocation($request);
        $run = Database::fetch('SELECT * FROM payroll_runs WHERE id = ?', [(int)$request->param('id')]);
        if (!$run) throw AppException::notFound('Payroll');
        if ($run['status'] === 'draft') throw AppException::invalidState('Finalise the payroll before making the bank list.');
        $only = (string)$request->query('unpaid', '') === '1' ? ' AND paid_at IS NULL' : '';
        $rows = Database::fetchAll('SELECT id, staff_code, staff_name, bank_name, bank_account, bank_ifsc, net_pay, paid_at FROM payroll_lines WHERE run_id = ? AND net_pay > 0' . $only . ' ORDER BY staff_name', [$run['id']]);
        $out = [];
        foreach ($rows as $r) {
            $out[] = ['line_id' => (int)$r['id'], 'staff_code' => $r['staff_code'], 'name' => $r['staff_name'], 'bank_name' => $r['bank_name'], 'account' => $r['bank_account'], 'ifsc' => $r['bank_ifsc'],
                'amount' => (float)$r['net_pay'], 'narration' => 'Salary ' . Payroll::monthLabel($run['month']), 'paid' => $r['paid_at'] !== null, 'missing_bank' => !$r['bank_account'] || !$r['bank_ifsc']];
        }
        Response::success(['run_no' => $run['run_no'], 'month' => $run['month'], 'rows' => $out, 'total' => Payroll::r2(array_sum(array_column($out, 'amount'))), 'missing' => count(array_filter($out, fn($r) => $r['missing_bank']))]);
    }

    // GET /payroll/lines/{id}/slip
    public function slip(Request $request): void
    {
        self::everyLocation($request);
        Response::success(Payroll::slip((int)$request->param('id')) + ['business' => InvoicePrintController::business()]);
    }

    // GET /payroll/runs/{id}/slips — every slip of a run, for printing together
    public function slips(Request $request): void
    {
        self::everyLocation($request);
        $run = Database::fetch('SELECT * FROM payroll_runs WHERE id = ?', [(int)$request->param('id')]);
        if (!$run) throw AppException::notFound('Payroll');
        $ids = Database::fetchColumn('SELECT id FROM payroll_lines WHERE run_id = ? ORDER BY staff_name', [$run['id']]);
        Response::success(['run_no' => $run['run_no'], 'month' => $run['month'], 'status' => $run['status'], 'slips' => array_map(fn($i) => Payroll::slip((int)$i), $ids),
            'business' => InvoicePrintController::business()]);
    }

    // ── My payslips (Staff app) ───────────────────────────────────────────────

    // GET /payroll/my
    public function my(Request $request): void
    {
        $me = AttendanceController::ownStaff($request, false);
        if (!$me) Response::success([]);
        $rows = Database::fetchAll("SELECT pl.id, pr.month, pr.run_no, pr.status AS run_status, pl.net_pay, pl.paid_at, pl.paid_via, pl.paid_days, pl.days_in_month
              FROM payroll_lines pl JOIN payroll_runs pr ON pr.id = pl.run_id WHERE pl.staff_id = ? AND pr.status IN ('finalised','paid') ORDER BY pr.month DESC LIMIT 36", [$me['id']]);
        foreach ($rows as &$r) { $r['month_label'] = Payroll::monthLabel($r['month']); $r['paid'] = $r['paid_at'] !== null; }
        unset($r);
        Response::success(Cast::rows($rows, ['net_pay', 'paid_days'], ['paid'], ['id', 'days_in_month']));
    }

    // GET /payroll/my/{id}
    public function mySlip(Request $request): void
    {
        $me = AttendanceController::ownStaff($request, false);
        $lineId = (int)$request->param('id');
        $ok = $me && Database::value("SELECT 1 FROM payroll_lines pl JOIN payroll_runs pr ON pr.id = pl.run_id WHERE pl.id = ? AND pl.staff_id = ? AND pr.status IN ('finalised','paid')", [$lineId, $me['id']]);
        if (!$ok) throw AppException::notFound('Salary slip');
        $s = Payroll::slip($lineId);
        // The slip of a staff member carries no other person's detail; bank account is masked.
        if ($s['bank_account']) $s['bank_account'] = str_repeat('X', max(0, strlen($s['bank_account']) - 4)) . substr($s['bank_account'], -4);
        // The company header of the slip: the business profile, so an own slip on the phone is the same document as the one printed by Accounts.
        $s['business'] = ['name' => Settings::get('business_name', 'RV Clothing'), 'address' => Settings::get('business_address', ''), 'gstin' => Settings::get('business_gstin', ''), 'phone' => Settings::get('business_phone', '')];
        Response::success($s);
    }

    // ── Pay set-up ────────────────────────────────────────────────────────────

    // GET /payroll/staff?search=&status= — who is paid how
    public function paySetup(Request $request): void
    {
        self::everyLocation($request);
        $where = ' WHERE 1 = 1';
        $p = [];
        $status = (string)$request->query('status', 'active');
        if ($status === 'active') $where .= ' AND s.is_active = 1';
        if ($status === 'inactive') $where .= ' AND s.is_active = 0';
        if ((string)$request->query('missing', '') === '1') $where .= " AND ((s.salary_type = 'monthly' AND s.monthly_salary <= 0) OR (s.salary_type = 'daily' AND s.daily_rate <= 0))";
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (s.name LIKE ? OR s.code LIKE ?)'; array_push($p, "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request,
            's.id, s.version, s.code, s.name, s.role_title, s.department, s.is_active, s.joining_date, s.exit_date, s.salary_type, s.monthly_salary, s.daily_rate, s.overtime_rate, s.shift_hours, s.pf_applicable, s.esi_applicable,
             s.bank_name, s.bank_account, s.bank_ifsc, s.is_salesperson, s.commission_pct, l.name AS location_name',
            'FROM staff s LEFT JOIN locations l ON l.id = s.location_id' . $where, $p, ['name' => 's.name', 'code' => 's.code', 'joining' => '(s.joining_date IS NULL) ASC, s.joining_date'], 'name');
        $missing = (int)Database::value("SELECT COUNT(*) FROM staff s WHERE s.is_active = 1 AND ((s.salary_type = 'monthly' AND s.monthly_salary <= 0) OR (s.salary_type = 'daily' AND s.daily_rate <= 0))");
        Response::paginated(Cast::rows($rows, ['monthly_salary', 'daily_rate', 'overtime_rate', 'shift_hours', 'commission_pct'], ['is_active', 'pf_applicable', 'esi_applicable', 'is_salesperson'], ['id']), $pg, 200,
            ['summary' => ['missing_pay' => $missing, 'pf_pct' => Settings::num('pf_pct'), 'esi_pct' => Settings::num('esi_pct')]]);
    }

    // PUT /payroll/staff/{id} { salary_type, monthly_salary, daily_rate, overtime_rate, pf_applicable, esi_applicable, bank_name, bank_account, bank_ifsc }
    public function setPay(Request $request): void
    {
        self::everyLocation($request);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $data = StaffController::readPay($in);
        if ($in->has('bank_name') || $in->has('bank_account') || $in->has('bank_ifsc')) {
            $acct = $in->str('bank_account', false, 30, 'Account number');
            $ifsc = $in->str('bank_ifsc', false, 11, 'IFSC');
            if ($acct !== null) { $acct = preg_replace('/\s+/', '', $acct); if (!preg_match('/^\d{6,20}$/', $acct)) $in->fail('bank_account', 'Account number is 6 to 20 digits'); }
            if ($ifsc !== null) { $ifsc = strtoupper($ifsc); if (!Gst::validIfsc($ifsc)) $in->fail('bank_ifsc', 'IFSC is 4 letters, 0 and 6 letters or digits'); }
            if (($acct === null) !== ($ifsc === null)) $in->fail($acct === null ? 'bank_account' : 'bank_ifsc', 'Give the account number and the IFSC together');
            $data += ['bank_name' => $in->str('bank_name', false, 80, 'Bank'), 'bank_account' => $acct, 'bank_ifsc' => $ifsc];
        }
        $in->done();
        if (!$data) throw AppException::validation(['salary_type' => 'Nothing to change']);
        $row = Database::transaction(function () use ($request, $id, $data) {
            $s = Database::fetch('SELECT * FROM staff WHERE id = ? FOR UPDATE', [$id]);
            if (!$s) throw AppException::notFound('Staff member');
            $old = $new = [];
            foreach ($data as $k => $v) {
                $b = $s[$k];
                $same = is_numeric($v) && is_numeric($b) && $k !== 'bank_account' ? abs((float)$v - (float)$b) < 0.001 : (string)$v === (string)$b;
                if (!$same) { $old[$k] = $b; $new[$k] = $v; }
            }
            if ($new) {
                EditVersion::claim('staff', $id, EditVersion::from($request->body()), 'This person\'s pay');
                Database::update('staff', $new, ['id' => $id]);
                if (isset($new['bank_account'])) $new['bank_account'] = '****' . substr((string)$new['bank_account'], -4);
                if (isset($old['bank_account'])) $old['bank_account'] = '****' . substr((string)$old['bank_account'], -4);
                Audit::log($request, 'staff_pay_changed', 'staff', $id, $old, $new);
            }
            return Database::fetch('SELECT * FROM staff WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, ['monthly_salary', 'daily_rate', 'overtime_rate'], ['pf_applicable', 'esi_applicable'], ['id']), 'Pay saved');
    }

    // GET /payroll/accounts — where salary can be paid from
    public function accounts(Request $request): void
    {
        Response::success(Cast::rows(Database::fetchAll("SELECT id, code, name, type FROM money_accounts WHERE is_active = 1 AND type IN ('cash','bank','upi') ORDER BY FIELD(type, 'cash','bank','upi'), name"), [], [], ['id']));
    }

    // ── Salary advances ───────────────────────────────────────────────────────

    // GET /salary-advances?status=&staff_id=&search=
    public function advances(Request $request): void
    {
        self::everyLocation($request);
        $where = ' WHERE 1 = 1';
        $p = [];
        $status = (string)$request->query('status', '');
        if (in_array($status, ['pending_approval', 'active', 'recovered', 'rejected', 'cancelled'], true)) { $where .= ' AND a.status = ?'; $p[] = $status; }
        if ($sid = (int)$request->query('staff_id', 0)) { $where .= ' AND a.staff_id = ?'; $p[] = $sid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (s.name LIKE ? OR s.code LIKE ? OR a.adv_no LIKE ?)'; array_push($p, "%$search%", "%$search%", "%$search%"); }
        $counts = Cast::counts('SELECT status AS k, COUNT(*) AS c FROM salary_advances GROUP BY status', []);
        $out = (float)Database::value("SELECT COALESCE(SUM(amount - recovered_amount), 0) FROM salary_advances WHERE status = 'active'");
        [$rows, $pg] = ListQuery::run($request, 'a.*, s.name AS staff_name, s.code AS staff_code, (a.amount - a.recovered_amount) AS outstanding',
            'FROM salary_advances a JOIN staff s ON s.id = a.staff_id' . $where, $p, self::ADV_SORT, 'created', 'desc');
        Response::paginated(Cast::rows($rows, ['amount', 'instalment', 'recovered_amount', 'outstanding'], [], ['id', 'staff_id', 'account_id', 'approval_id']), $pg, 200, ['summary' => [
            'counts' => ['pending_approval' => $counts['pending_approval'] ?? 0, 'active' => $counts['active'] ?? 0, 'recovered' => $counts['recovered'] ?? 0, 'rejected' => $counts['rejected'] ?? 0, 'cancelled' => $counts['cancelled'] ?? 0, 'all' => array_sum($counts)],
            'outstanding' => $out]]);
    }

    // GET /salary-advances/{id}
    public function advance(Request $request): void
    {
        self::everyLocation($request);
        Response::success(self::advanceOut((int)$request->param('id'), $request));
    }

    // POST /salary-advances (Idempotency-Key) { staff_id, amount, method, account_id?, instalment, reason, given_on? }
    private static function readAdvance(Request $request): array
    {
        self::everyLocation($request);
        $in = new Input($request->body());
        $staffId = $in->int('staff_id', true, 1, PHP_INT_MAX, 'Staff member');
        $amount = $in->money('amount', true, false, 10000000, 'Amount');
        $method = $in->enum('method', ['cash', 'bank', 'upi'], false, 'cash', 'Paid by');
        $accountId = $in->int('account_id', false, 1);
        $instalment = $in->money('instalment', true, false, 10000000, 'Monthly recovery');
        $reason = $in->str('reason', true, 255, 'Reason');
        $givenOn = $in->date('given_on', false, 'Given on') ?? date('Y-m-d');
        $in->done();
        if ($instalment > $amount) throw AppException::validation(['instalment' => 'The monthly recovery cannot be more than the advance']);
        if ($givenOn > date('Y-m-d')) throw AppException::validation(['given_on' => 'The date cannot be in the future']);
        $account = Payroll::account((string)$method, $accountId);
        return compact('staffId', 'amount', 'method', 'account', 'instalment', 'reason', 'givenOn');
    }

    public function requestAdvance(Request $request): void
    {
        ['staffId' => $staffId, 'amount' => $amount, 'method' => $method, 'account' => $account, 'instalment' => $instalment, 'reason' => $reason, 'givenOn' => $givenOn] = self::readAdvance($request);
        Idempotency::run($request, 'payroll.advance', function () use ($request, $staffId, $amount, $method, $account, $instalment, $reason, $givenOn) {
            $s = Database::fetch('SELECT * FROM staff WHERE id = ? FOR UPDATE', [$staffId]);
            if (!$s) throw AppException::validation(['staff_id' => 'Staff member not found']);
            if (!(int)$s['is_active']) throw AppException::invalidState($s['name'] . ' no longer works here.');
            $no = Sequence::next('salary_advance');
            $id = Database::insert('salary_advances', ['adv_no' => $no, 'staff_id' => $staffId, 'amount' => $amount, 'given_on' => $givenOn, 'method' => $method, 'account_id' => (int)$account['id'],
                'instalment' => $instalment, 'reason' => $reason, 'status' => 'pending_approval', 'created_by' => (int)$request->user['user_id']]);
            $aid = Approvals::request($request, 'salary_advance', 'salary_advance', $id, $amount, mb_substr($s['name'] . ': ' . $reason, 0, 255), ['staff_id' => $staffId, 'adv_no' => $no, 'instalment' => $instalment], $s['location_id'] === null ? null : (int)$s['location_id']);
            Database::update('salary_advances', ['approval_id' => $aid], ['id' => $id]);
            Audit::log($request, 'salary_advance_requested', 'salary_advances', $id, null, ['adv_no' => $no, 'staff' => $s['name'], 'amount' => $amount, 'instalment' => $instalment]);
            return [self::advanceOut($id, $request), 'Advance ' . $no . ' sent for approval', 201];
        }, true);
    }

    public function updateAdvance(Request $request): void
    {
        $d = self::readAdvance($request);
        $id = (int)$request->param('id');
        Idempotency::run($request, 'salary_advances.update', function () use ($request, $id, $d) {
            $old = Database::fetch('SELECT * FROM salary_advances WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Salary advance');
            if ($old['status'] !== 'pending_approval') throw AppException::invalidState('Only a pending salary advance is edited. Paid advances use cancellation before recovery or a corrective payroll entry.');
            $s = Database::fetch('SELECT * FROM staff WHERE id = ? FOR UPDATE', [$d['staffId']]);
            if (!$s || !(int)$s['is_active']) throw AppException::validation(['staff_id' => 'Choose an active staff member']);
            RecordEdit::save($request, 'salary_advances', $old, ['staff_id' => $d['staffId'], 'amount' => $d['amount'], 'method' => $d['method'], 'account_id' => (int)$d['account']['id'], 'instalment' => $d['instalment'], 'reason' => $d['reason'], 'given_on' => $d['givenOn']], 'salary_advance_updated');
            if ($old['approval_id']) Database::execute("UPDATE approval_requests SET status = 'cancelled', decision_note = 'Advance edited; approval renewed' WHERE id = ? AND status = 'pending_approval'", [$old['approval_id']]);
            $aid = Approvals::request($request, 'salary_advance', 'salary_advance', $id, $d['amount'], mb_substr($s['name'] . ': ' . $d['reason'], 0, 255), ['staff_id' => $d['staffId'], 'adv_no' => $old['adv_no'], 'instalment' => $d['instalment']], $s['location_id'] === null ? null : (int)$s['location_id']);
            Database::update('salary_advances', ['approval_id' => $aid], ['id' => $id]);
            RecordEdit::bumpTimestamp('salary_advances', $id, $old);
            return [self::advanceOut($id, $request), 'Advance saved and sent for approval again'];
        }, true);
    }

    // POST /salary-advances/{id}/cancel { reason }
    public function cancelAdvance(Request $request): void
    {
        self::everyLocation($request);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Database::transaction(function () use ($request, $id, $reason) {
            $a = Database::fetch('SELECT * FROM salary_advances WHERE id = ? FOR UPDATE', [$id]);
            if (!$a) throw AppException::notFound('Salary advance');
            if ($a['status'] === 'active') throw AppException::invalidState('This advance was already paid out, so it cannot be cancelled (that would rewrite the Cash & Bank history). Record the money coming back with "Record return" instead.');
            if ($a['status'] !== 'pending_approval') throw AppException::invalidState('This advance is already ' . str_replace('_', ' ', $a['status']) . '.');
            if ($a['approval_id']) {
                Database::execute("UPDATE approval_requests SET status = 'cancelled', decided_by = ?, decided_at = NOW(), decision_note = ? WHERE id = ? AND status = 'pending_approval'", [(int)$request->user['user_id'], 'Advance cancelled', $a['approval_id']]);
            }
            Database::update('salary_advances', ['status' => 'cancelled', 'cancel_reason' => $reason], ['id' => $id]);
            Audit::log($request, 'salary_advance_cancelled', 'salary_advances', $id, ['status' => $a['status']], ['status' => 'cancelled', 'reason' => $reason]);
        });
        Response::success(self::advanceOut($id, $request), 'Advance cancelled');
    }

    // POST /salary-advances/{id}/return { amount, returned_on?, method: cash|bank|upi, account_id?, reason } (Idempotency-Key)
    // Money coming back from an advance that was paid out: a receipt into Cash & Bank. The original outflow stays as it was.
    public function returnAdvance(Request $request): void
    {
        self::everyLocation($request);
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $amount = $in->money('amount', true, false, 10000000, 'Amount returned');
        $on = $in->date('returned_on', false, 'Returned on') ?? date('Y-m-d');
        $method = $in->enum('method', ['cash', 'bank', 'upi'], true, null, 'How it came back');
        $accountId = $in->int('account_id', false, 1);
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        if ($on > date('Y-m-d')) throw AppException::validation(['returned_on' => 'A return cannot be dated in the future']);
        Idempotency::run($request, 'salary_advances.return', function () use ($request, $id, $amount, $on, $method, $accountId, $reason) {
            $a = Database::fetch('SELECT * FROM salary_advances WHERE id = ? FOR UPDATE', [$id]);
            if (!$a) throw AppException::notFound('Salary advance');
            if ($a['status'] !== 'active') throw AppException::invalidState($a['status'] === 'recovered' ? 'This advance is already fully settled.' : 'Only an advance that was paid out and is still owed can have money returned.');
            $owed = round((float)$a['amount'] - (float)$a['recovered_amount'], 2);
            if ($amount > $owed + 0.004) throw AppException::validation(['amount' => 'Only ' . number_format($owed, 2) . ' of this advance is still owed']);
            $account = Payroll::account($method, $accountId);
            $rid = Database::insert('salary_advance_returns', ['advance_id' => $id, 'amount' => $amount, 'returned_on' => $on, 'method' => $method, 'account_id' => (int)$account['id'], 'reason' => $reason, 'returned_by' => (int)$request->user['user_id']]);
            $rec = round((float)$a['recovered_amount'] + $amount, 2);
            Database::update('salary_advances', ['recovered_amount' => $rec, 'status' => $rec >= (float)$a['amount'] - 0.004 ? 'recovered' : 'active'], ['id' => $id]);
            Audit::log($request, 'salary_advance_returned', 'salary_advances', $id, ['recovered_amount' => $a['recovered_amount']], ['recovered_amount' => $rec, 'returned' => $amount, 'method' => $method, 'return_id' => $rid]);
            return [self::advanceOut($id, $request), 'Return recorded', 201];
        }, true);
    }

    // POST /salary-advances/{id}/approve { note? } and /reject { note }
    public function approveAdvance(Request $request): void { $this->decideAdvance($request, true); }
    public function rejectAdvance(Request $request): void { $this->decideAdvance($request, false); }

    private function decideAdvance(Request $request, bool $approve): void
    {
        self::everyLocation($request);
        $a = Database::fetch('SELECT * FROM salary_advances WHERE id = ?', [(int)$request->param('id')]);
        if (!$a) throw AppException::notFound('Salary advance');
        if ($a['status'] !== 'pending_approval' || !$a['approval_id']) throw AppException::invalidState('This advance was already ' . str_replace('_', ' ', $a['status']) . '.');
        $in = new Input($request->body());
        $note = $in->str('note', !$approve, 255, 'Reason');
        $in->done();
        Approvals::decide($request, (int)$a['approval_id'], $approve, $note);
        Response::success(self::advanceOut((int)$a['id'], $request), $approve ? 'Advance approved and paid out' : 'Advance rejected');
    }

    /** Approvals (kind salary_advance) on approve: the advance is paid out. */
    public static function onAdvanceApproved(Request $request, array $approval): void
    {
        $a = Database::fetch('SELECT * FROM salary_advances WHERE id = ? FOR UPDATE', [(int)$approval['ref_id']]);
        if (!$a) throw AppException::notFound('Salary advance');
        if ($a['status'] !== 'pending_approval') throw AppException::invalidState('This advance is ' . str_replace('_', ' ', $a['status']) . ', so it cannot be approved.');
        WorkShiftController::assertApprover($request, (int)$a['staff_id'], 'payroll');   // the department's payroll approvers, when set
        Database::update('salary_advances', ['status' => 'active', 'paid_at' => date('Y-m-d H:i:s')], ['id' => (int)$a['id']]);
        Audit::log($request, 'salary_advance_paid', 'salary_advances', (int)$a['id'], ['status' => 'pending_approval'], ['status' => 'active', 'amount' => $a['amount']]);
    }

    /** Approvals (kind salary_advance) on reject. */
    public static function onAdvanceRejected(Request $request, array $approval): void
    {
        $a = Database::fetch('SELECT * FROM salary_advances WHERE id = ? FOR UPDATE', [(int)$approval['ref_id']]);
        if (!$a || $a['status'] !== 'pending_approval') return;
        WorkShiftController::assertApprover($request, (int)$a['staff_id'], 'payroll');
        Database::update('salary_advances', ['status' => 'rejected'], ['id' => (int)$a['id']]);
        Audit::log($request, 'salary_advance_rejected', 'salary_advances', (int)$a['id'], ['status' => 'pending_approval'], ['status' => 'rejected']);
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private static function everyLocation(Request $request): void
    {
        if (Scope::locations($request->user) !== null) throw AppException::forbidden('Payroll covers every location, so it is not open to a login limited to some of them.');
    }

    private static function statusFilter(Request $request, ?array &$p): string
    {
        $p = [];
        $status = (string)$request->query('status', '');
        if (in_array($status, ['draft', 'finalised', 'paid'], true)) { $p[] = $status; return ' AND pr.status = ?'; }
        return '';
    }

    private static function runOut(int $id): array
    {
        $run = Database::fetch('SELECT pr.*, cu.name AS created_by_name, fu.name AS finalised_by_name, pu.name AS paid_by_name FROM payroll_runs pr
              LEFT JOIN users cu ON cu.user_id = pr.created_by LEFT JOIN users fu ON fu.user_id = pr.finalised_by LEFT JOIN users pu ON pu.user_id = pr.paid_by WHERE pr.id = ?', [$id]);
        if (!$run) throw AppException::notFound('Payroll');
        $lines = Database::fetchAll('SELECT pl.*, ma.name AS account_name,
                COALESCE((SELECT SUM(a.amount - a.recovered_amount) FROM salary_advances a WHERE a.staff_id = pl.staff_id AND a.status = \'active\'), 0) AS outstanding
              FROM payroll_lines pl LEFT JOIN money_accounts ma ON ma.id = pl.account_id WHERE pl.run_id = ? ORDER BY pl.staff_name, pl.id', [$id]);
        [$from, $to] = Payroll::range($run['month']);
        $changed = 0;
        if ($run['status'] === 'draft') {
            $changed = (int)Database::value('SELECT COUNT(DISTINCT staff_id) FROM attendance_records WHERE work_date BETWEEN ? AND ? AND updated_at > ?', [$from, $to, $run['generated_at'] ?? $run['created_at']]);
        }
        $run = Cast::row($run, ['total_earnings', 'total_deductions', 'total_net'], [], ['id', 'staff_count']);
        $run['month_label'] = Payroll::monthLabel($run['month']);
        $run['lines'] = array_map(fn($l) => self::castLine($l), $lines);
        $run['paid_count'] = count(array_filter($lines, fn($l) => $l['paid_at'] !== null));
        $run['unpaid_net'] = Payroll::r2(array_sum(array_map(fn($l) => $l['paid_at'] === null ? (float)$l['net_pay'] : 0.0, $lines)));
        $run['attendance_changed'] = $changed;
        $run['has_missing_bank'] = (bool)array_filter($lines, fn($l) => (float)$l['net_pay'] > 0 && (!$l['bank_account'] || !$l['bank_ifsc']));
        return $run;
    }

    private static function castLine(array $l): array
    {
        $l = Cast::row($l, self::LINE_MONEY, [], ['id', 'run_id', 'staff_id', 'location_id', 'days_in_month', 'overtime_minutes', 'pending_overtime_minutes', 'piece_count', 'account_id']);
        $l['paid'] = $l['paid_at'] !== null;
        return $l;
    }

    private static function advanceOut(int $id, Request $request): array
    {
        $a = Database::fetch('SELECT a.*, s.name AS staff_name, s.code AS staff_code, ma.name AS account_name, cu.name AS created_by_name, (a.amount - a.recovered_amount) AS outstanding
              FROM salary_advances a JOIN staff s ON s.id = a.staff_id LEFT JOIN money_accounts ma ON ma.id = a.account_id LEFT JOIN users cu ON cu.user_id = a.created_by WHERE a.id = ?', [$id]);
        if (!$a) throw AppException::notFound('Salary advance');
        $a['recoveries'] = Cast::rows(Database::fetchAll('SELECT r.amount, r.recovered_on, pr.run_no, pr.month, pr.id AS run_id FROM salary_advance_recoveries r JOIN payroll_lines pl ON pl.id = r.payroll_line_id JOIN payroll_runs pr ON pr.id = pl.run_id
              WHERE r.advance_id = ? ORDER BY r.recovered_on DESC, r.id DESC', [$id]), ['amount'], [], ['run_id']);
        $a['approval'] = $a['approval_id'] ? Database::fetch('SELECT ap.status, ap.request_no, ap.decision_note, ap.decided_at, du.name AS decided_by_name FROM approval_requests ap LEFT JOIN users du ON du.user_id = ap.decided_by WHERE ap.id = ?', [$a['approval_id']]) : null;
        $a = Cast::row($a, ['amount', 'instalment', 'recovered_amount', 'outstanding'], [], ['id', 'staff_id', 'account_id', 'approval_id']);
        $a['returns'] = Cast::rows(Database::fetchAll('SELECT r.id, r.amount, r.returned_on, r.method, r.reason, ma.name AS account_name, u.name AS returned_by_name FROM salary_advance_returns r
              LEFT JOIN money_accounts ma ON ma.id = r.account_id LEFT JOIN users u ON u.user_id = r.returned_by WHERE r.advance_id = ? ORDER BY r.returned_on DESC, r.id DESC', [$id]), ['amount'], [], ['id']);
        // Approve / Reject only for the people the payroll route names (or the owner): the others see no button.
        $a['can_decide'] = $a['status'] === 'pending_approval'
            && ((int)$a['created_by'] !== (int)$request->user['user_id'] || Approvals::ownerSelfApproves($request->user))
            && Permission::can($request->user, 'payroll.manage')
            && WorkShiftController::isApprover($request, (int)$a['staff_id'], 'payroll');
        $a['can_return'] = $a['status'] === 'active' && Permission::can($request->user, 'payroll.manage');
        return $a;
    }
}
