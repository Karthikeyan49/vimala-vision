<?php
declare(strict_types=1);

/**
 * Payroll (database/020_hr.sql): the month's salary sheet built from attendance, then finalised and paid.
 *
 * Paid days, per person, from the same day-by-day statuses the attendance register shows
 * (services/AttendanceCalendar.php), counting only days they were employed:
 *
 *   monthly   paid days = present + ½ × half days + paid leave + holidays + weekly offs
 *             gross = monthly salary × paid days ÷ days in the month
 *   daily     paid days = present + ½ × half days + paid leave        (a holiday or weekly off is not worked, so not paid)
 *             gross = daily rate × paid days
 *   lop days  = absent + unpaid leave + the missing half of half days   (shown on the slip; never added to pay)
 *
 * On top of the gross: POS salesperson commission for the month (the same sum the salesperson_commission report
 * makes), overtime (overtime minutes × the person's hourly overtime rate) and manual other earnings; less advance
 * recovery (min(instalment, outstanding) per active advance, never more than the pay left), PF and ESI (a percentage
 * of the earned salary, when applicable) and manual other deductions.
 *
 * A draft run can be regenerated and its lines edited; finalising locks it and records the advance recoveries;
 * paying marks lines paid by cash / bank / UPI from a money account. A month is run once it is over.
 */
final class Payroll
{
    public static function r2(float $v): float
    {
        return round($v + 1e-9, 2);
    }

    /** @return array{0:string,1:string,2:int} first day, last day, days in the month */
    public static function range(string $month): array
    {
        AttendanceController::monthParam($month);
        $from = $month . '-01';
        $to = date('Y-m-t', strtotime($from));
        return [$from, $to, (int)date('t', strtotime($from))];
    }

    public static function monthLabel(string $month): string
    {
        return date('F Y', strtotime($month . '-01'));
    }

    /** What a person has not yet paid back, per active advance. */
    public static function activeAdvances(int $staffId, bool $lock = false): array
    {
        $rows = Database::fetchAll("SELECT id, adv_no, amount, instalment, recovered_amount, given_on FROM salary_advances WHERE staff_id = ? AND status = 'active' ORDER BY given_on, id" . ($lock ? ' FOR UPDATE' : ''), [$staffId]);
        foreach ($rows as &$a) $a['outstanding'] = self::r2((float)$a['amount'] - (float)$a['recovered_amount']);
        unset($a);
        return $rows;
    }

    public static function outstanding(int $staffId): float
    {
        return self::r2(array_sum(array_column(self::activeAdvances($staffId), 'outstanding')));
    }

    /** This month's due recovery before capping: min(instalment, outstanding) for each active advance. */
    public static function recoveryDue(int $staffId): float
    {
        $t = 0.0;
        foreach (self::activeAdvances($staffId) as $a) $t += min((float)$a['instalment'], $a['outstanding']);
        return self::r2($t);
    }

    /**
     * Shared bill-line attribution subquery (Meeting 2 + Meeting 3): per-line salesperson falling back to bill's
     * salesperson, net of counter returns, plus item-level incentive ('pct' on net line value or 'per_piece' on net qty).
     */
    public static function commissionLineSubquery(string $extraWhere = ''): string
    {
        $netFactor = 'CASE WHEN b.subtotal > 0 THEN b.net_amount / b.subtotal ELSE 1 END';
        $lineSales = "CASE WHEN pl.id IS NULL THEN b.net_amount
                           WHEN b.subtotal > 0 THEN pl.line_total * (b.net_amount / b.subtotal)
                           ELSE pl.line_total END";
        $lineReturns = "CASE WHEN pl.id IS NULL THEN (SELECT COALESCE(SUM(sr.refund_amount),0) FROM sales_returns sr WHERE sr.source_type = 'pos_bill' AND sr.source_id = b.id)
                             ELSE ROUND(pl.returned_qty * (pl.line_total / NULLIF(pl.qty, 0)), 2) * ($netFactor) END";
        $lineNet = "(($lineSales) - ($lineReturns))";
        return "SELECT b.id AS bill_id, b.location_id,
                       COALESCE(pl.salesperson_id, b.salesperson_id) AS salesperson_id,
                       COALESCE(pl.commission_pct, b.commission_pct, 0) AS pct,
                       $lineSales AS line_sales,
                       $lineReturns AS line_returns,
                       CASE WHEN pl.id IS NULL THEN 0
                            WHEN it.incentive_type = 'pct' THEN $lineNet * COALESCE(it.incentive_value, 0) / 100
                            WHEN it.incentive_type = 'per_piece' THEN GREATEST(pl.qty - pl.returned_qty, 0) * COALESCE(it.incentive_value, 0)
                            ELSE 0 END AS line_incentive
                  FROM pos_bills b
                  LEFT JOIN pos_bill_lines pl ON pl.bill_id = b.id
                  LEFT JOIN item_variants iv ON iv.id = pl.variant_id
                  LEFT JOIN items it ON it.id = iv.item_id
                 WHERE DATE(b.billed_at) BETWEEN ? AND ? AND b.status <> 'void'" . $extraWhere;
    }

    /** Commission on orders: hostel sets, parent and wholesale orders of a salesperson, as delivered and invoiced, less what came back. */
    public static function orderCommission(string $from, string $to, ?int $staffId = null, string $locSql = '', array $locParams = []): array
    {
        $value = ReportController::dispatchLineInvoiceExpr('total', 'dl', 'sl', 'i');
        $who = $staffId ? ' AND so.salesperson_id = ' . $staffId : ' AND so.salesperson_id IS NOT NULL';
        $rows = [];
        foreach (Database::fetchAll("SELECT so.salesperson_id AS sid, i.location_id, i.id AS doc, $value AS amt, it.incentive_type, it.incentive_value, dl.qty, 1 AS sign
               FROM dispatch_lines dl JOIN dispatches d ON d.id = dl.dispatch_id JOIN invoices i ON i.id = d.invoice_id AND i.doc_type = 'sales' AND i.status <> 'cancelled' JOIN sales_order_lines sl ON sl.id = dl.so_line_id
               JOIN sales_orders so ON so.id = d.so_id JOIN item_variants v ON v.id = dl.variant_id JOIN items it ON it.id = v.item_id WHERE i.invoice_date BETWEEN ? AND ?$who$locSql
              UNION ALL SELECT so.salesperson_id, i.location_id, NULL, JSON_VALUE(x.money_snapshot, '$.total'), it.incentive_type, it.incentive_value, x.qty, -1
               FROM sales_return_lines x JOIN sales_returns r ON r.id = x.return_id AND r.source_type = 'dispatch' JOIN invoices i ON i.id = r.credit_note_id AND i.status <> 'cancelled' JOIN sales_orders so ON so.id = r.so_id
               JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id WHERE i.invoice_date BETWEEN ? AND ?$who$locSql", array_merge([$from, $to], $locParams, [$from, $to], $locParams)) as $l) {
            $k = $l['sid'] . '|' . $l['location_id'];
            $rows[$k] ??= ['sid' => (int)$l['sid'], 'location_id' => (int)$l['location_id'], 'docs' => [], 'sales' => 0.0, 'returns' => 0.0, 'incentive' => 0.0];
            if ($l['doc']) $rows[$k]['docs'][$l['doc']] = true;
            $rows[$k][(int)$l['sign'] > 0 ? 'sales' : 'returns'] += (float)$l['amt'];
            $rows[$k]['incentive'] += (int)$l['sign'] * match ($l['incentive_type']) { 'pct' => (float)$l['amt'] * (float)$l['incentive_value'] / 100, 'per_piece' => (float)$l['qty'] * (float)$l['incentive_value'], default => 0.0 };
        }
        foreach ($rows as &$r) {
            $r['pct'] = (float)Database::value('SELECT commission_pct FROM staff WHERE id = ?', [$r['sid']]);
            $r['commission'] = self::r2(($r['sales'] - $r['returns']) * $r['pct'] / 100);
        }
        unset($r);
        return array_values($rows);
    }

    /**
     * Commission + item incentive on the month's counter bills for one salesperson, net of counter returns —
     * the exact same sum as the salesperson commission report's Total column (commission + incentive).
     */
    public static function commission(int $staffId, string $from, string $to): float
    {
        $row = Database::fetch(
            "SELECT ROUND(COALESCE(SUM((t.line_sales - t.line_returns) * t.pct / 100), 0), 2) AS commission,
                    ROUND(COALESCE(SUM(t.line_incentive), 0), 2) AS incentive
               FROM (" . self::commissionLineSubquery() . ") t
              WHERE t.salesperson_id = ?", [$from, $to, $staffId]);
        $orders = self::orderCommission($from, $to, $staffId);
        return self::r2((float)($row['commission'] ?? 0) + (float)($row['incentive'] ?? 0) + array_sum(array_column($orders, 'commission')) + array_sum(array_column($orders, 'incentive')));
    }

    /** Counts of a period's days for one person, from their cells. Only approved overtime is counted for pay; what still waits is counted apart. */
    public static function count(array $cells): array
    {
        $c = ['present' => 0.0, 'half_days' => 0.0, 'paid_leave' => 0.0, 'unpaid_leave' => 0.0, 'holidays' => 0.0, 'week_offs' => 0.0, 'absent' => 0.0, 'overtime_minutes' => 0, 'pending_overtime_minutes' => 0];
        foreach ($cells as $cell) {
            switch ($cell['status']) {
                case 'present': $c['present'] += 1; self::overtime($c, $cell); break;
                case 'half_day': $c['half_days'] += 1; self::overtime($c, $cell); break;
                case 'on_leave':
                    $part = $cell['leave_half'] ? 0.5 : 1.0;
                    if ($cell['leave_half']) {
                        // The working half of a half-day leave is paid only when the person really worked it (checked in, or marked as worked);
                        // otherwise it is an absent half — never a full day paid for a person who was not there.
                        if (!empty($cell['half_worked']) || ($cell['check_in_at'] ?? null) !== null) $c['present'] += 0.5; else $c['absent'] += 0.5;
                    }
                    if ($cell['leave_paid'] === true) $c['paid_leave'] += $part; else $c['unpaid_leave'] += $part;
                    break;
                case 'holiday': $c['holidays'] += 1; break;
                case 'week_off': $c['week_offs'] += 1; break;
                case 'absent': $c['absent'] += 1; break;
            }
        }
        return $c;
    }

    private static function overtime(array &$c, array $cell): void
    {
        $m = (int)($cell['overtime_minutes'] ?? 0);
        if ($m <= 0) return;
        $st = (string)($cell['overtime_status'] ?? 'approved');
        if ($st === 'approved' || $st === 'none') $c['overtime_minutes'] += $m;
        elseif ($st === 'pending') $c['pending_overtime_minutes'] += $m;
    }

    /**
     * The in-house stage wages a piece-rate worker has earned in a period and nobody has paid yet. The worker is the one named on the
     * stage line, else the staff member whose login recorded the stage. Wages of outside job-work cards never come here.
     * @return array{wages: float, count: int, ids: int[]}
     */
    public static function pieceWages(int $staffId, string $from, string $to, ?int $locationId = null, bool $lock = false): array
    {
        // Everything earned up to the end of the period and not paid yet: a stage recorded late is picked up by the next run, never lost.
        $p = [$staffId, $to];
        $loc = '';
        if ($locationId) { $loc = ' AND w.unit_location_id = ?'; $p[] = $locationId; }
        $rows = Database::fetchAll(
            "SELECT sl.id, sl.qty, sl.amount FROM wo_stage_lines sl
               JOIN wo_stage_events se ON se.id = sl.event_id JOIN work_orders w ON w.id = sl.wo_id LEFT JOIN staff rs ON rs.user_id = se.updated_by
              WHERE COALESCE(sl.worker_staff_id, se.staff_id, rs.id) = ? AND sl.payroll_line_id IS NULL AND sl.amount > 0 AND w.work_type = 'in_house' AND w.status <> 'cancelled'
                AND DATE(se.created_at) <= ?$loc ORDER BY sl.id" . ($lock ? ' FOR UPDATE' : ''), $p);
        return ['wages' => self::r2(array_sum(array_map(fn($r) => (float)$r['amount'], $rows))), 'count' => (int)array_sum(array_map(fn($r) => (int)$r['qty'], $rows)), 'ids' => array_map(fn($r) => (int)$r['id'], $rows)];
    }

    /**
     * One person's line for a month (or, for a weekly wage run, for $period = [from, to, ?location_id]), from their cells.
     * Pure apart from the commission, stage-wage and advance look-ups.
     */
    public static function compute(array $staff, string $month, array $cells, ?array $period = null): array
    {
        [$from, $to, $dim] = $period === null ? self::range($month) : [$period[0], $period[1], (int)round((strtotime($period[1]) - strtotime($period[0])) / 86400) + 1];
        $weekly = $period !== null;
        $c = self::count($cells);
        $type = (string)$staff['salary_type'];
        $monthly = $type === 'monthly';
        $paidDays = $c['present'] + 0.5 * $c['half_days'] + $c['paid_leave'] + ($monthly ? $c['holidays'] + $c['week_offs'] : 0);
        $gross = $monthly ? self::r2((float)$staff['monthly_salary'] * $paidDays / $dim) : ($type === 'daily' ? self::r2((float)$staff['daily_rate'] * $paidDays) : 0.0);
        $piece = $type === 'piece_rate' ? self::pieceWages((int)$staff['id'], $from, $to, $weekly ? ($period[2] ?? null) : null) : ['wages' => 0.0, 'count' => 0, 'ids' => []];
        $commission = $weekly ? 0.0 : self::commission((int)$staff['id'], $from, $to);
        $overtime = self::r2($c['overtime_minutes'] / 60 * (float)$staff['overtime_rate']);
        // Statutory PF / ESI: on what was earned, up to the wage cap when one is set (0 = no cap, as before); the employer's share is kept but is never part of net pay.
        $base = $gross + $piece['wages'];
        $pfCap = (float)Settings::num('pf_wage_cap');
        $esiCap = (float)Settings::num('esi_wage_cap');
        $pfBase = $pfCap > 0 ? min($base, $pfCap) : $base;
        $pfOn = (int)$staff['pf_applicable'] === 1;
        $esiOn = (int)$staff['esi_applicable'] === 1 && ($esiCap <= 0 || $base <= $esiCap);
        $pfPct = $pfOn ? (float)Settings::num('pf_pct') : 0.0;
        $esiPct = (int)$staff['esi_applicable'] ? (float)Settings::num('esi_pct') : 0.0;
        $pf = self::r2($pfBase * $pfPct / 100);
        $esi = $esiOn ? self::r2($base * $esiPct / 100) : 0.0;
        $employerPf = $pfOn ? self::r2($pfBase * (float)Settings::num('employer_pf_pct') / 100) : 0.0;
        $employerEsi = $esiOn ? self::r2($base * (float)Settings::num('employer_esi_pct') / 100) : 0.0;
        $available = $gross + $piece['wages'] + $commission + $overtime - $pf - $esi;
        $recovery = min(self::recoveryDue((int)$staff['id']), max(0.0, self::r2($available)));
        return [
            'staff_id' => (int)$staff['id'], 'staff_code' => $staff['code'], 'staff_name' => $staff['name'], 'designation' => $staff['role_title'], 'department' => $staff['department'],
            'location_id' => $staff['location_id'] === null ? null : (int)$staff['location_id'], 'joining_date' => $staff['joining_date'],
            'bank_name' => $staff['bank_name'], 'bank_account' => $staff['bank_account'], 'bank_ifsc' => $staff['bank_ifsc'],
            'salary_type' => $type, 'monthly_salary' => (float)$staff['monthly_salary'], 'daily_rate' => (float)$staff['daily_rate'], 'days_in_month' => $dim,
            'present' => $c['present'], 'half_days' => $c['half_days'], 'paid_leave' => $c['paid_leave'], 'holidays' => $c['holidays'], 'week_offs' => $c['week_offs'], 'absent' => $c['absent'],
            'lop_days' => $c['absent'] + $c['unpaid_leave'] + 0.5 * $c['half_days'], 'paid_days' => $paidDays,
            'gross_earned' => $gross, 'piece_wages' => $piece['wages'], 'piece_count' => $piece['count'], 'commission' => $commission,
            'overtime_minutes' => $c['overtime_minutes'], 'pending_overtime_minutes' => $c['pending_overtime_minutes'], 'overtime_amount' => $overtime, 'other_earnings' => 0.0,
            'advance_recovery' => self::r2($recovery), 'pf_pct' => $pfPct, 'pf' => $pf, 'esi_pct' => $esiPct, 'esi' => $esi, 'employer_pf' => $employerPf, 'employer_esi' => $employerEsi, 'other_deductions' => 0.0,
            'net_pay' => self::r2($available - $recovery),
        ];
    }

    public static function net(array $l): float
    {
        return self::r2((float)$l['gross_earned'] + (float)($l['piece_wages'] ?? 0) + (float)$l['commission'] + (float)$l['overtime_amount'] + (float)$l['other_earnings']
            - (float)$l['advance_recovery'] - (float)$l['pf'] - (float)$l['esi'] - (float)$l['other_deductions']);
    }

    /** The figures a person may have typed into a draft line; a rebuild keeps them. */
    public const MANUAL_FIELDS = ['commission', 'overtime_amount', 'advance_recovery', 'pf', 'esi'];

    /**
     * Staff who worked any day of the period, and the people with no pay set up (so the screen can say so).
     * A weekly run ($period given) takes only piece-rate and daily-wage people ($types), optionally for one unit / shop.
     */
    private static function lines(string $month, ?array $period = null, ?array $types = null): array
    {
        [$from, $to] = $period === null ? self::range($month) : [$period[0], $period[1]];
        $locationId = $period[2] ?? null;
        $params = [$to, $from];
        $typeSql = '';
        if ($types !== null) { $typeSql = ' AND salary_type IN (' . Database::placeholders($types) . ')'; array_push($params, ...$types); }
        $staff = Database::fetchAll('SELECT * FROM staff WHERE (joining_date IS NULL OR joining_date <= ?) AND (exit_date IS NULL OR exit_date >= ?) AND (is_active = 1 OR exit_date IS NOT NULL)' . $typeSql . ' ORDER BY name, id', $params);
        // A daily-wage person is paid for their days either in a weekly run or in the month's run, never both.
        $weeklyPaid = [];
        if ($period === null) {
            foreach (Database::fetchColumn("SELECT DISTINCT pl.staff_id FROM payroll_lines pl JOIN payroll_runs pr ON pr.id = pl.run_id WHERE pr.pay_cycle = 'weekly' AND pr.month = ? AND pl.salary_type = 'daily'", [$month]) as $sid) $weeklyPaid[(int)$sid] = true;
        }
        $cells = AttendanceCalendar::build($staff, $from, $to);
        $lines = [];
        $skipped = [];
        foreach ($staff as $s) {
            if (isset($weeklyPaid[(int)$s['id']])) { $skipped[] = ['staff_id' => (int)$s['id'], 'name' => $s['name'], 'reason' => 'Paid in a weekly wage run this month']; continue; }
            if ($period !== null && $locationId && $s['salary_type'] === 'daily' && (int)$s['location_id'] !== $locationId) continue;
            $line = self::compute($s, $month, $cells[(int)$s['id']], $period);
            $hasPay = $s['salary_type'] === 'monthly' ? (float)$s['monthly_salary'] > 0 : ($s['salary_type'] === 'daily' ? (float)$s['daily_rate'] > 0 : $line['piece_wages'] > 0);
            if (!$hasPay && $line['commission'] <= 0) {
                if ((int)$s['is_active'] && $s['salary_type'] !== 'piece_rate') $skipped[] = ['staff_id' => (int)$s['id'], 'name' => $s['name'], 'reason' => 'No salary set'];
                continue;
            }
            $lines[] = $line;
        }
        return [$lines, $skipped];
    }

    /** Start a draft for a month that is over. */
    public static function generate(Request $request, string $month): array
    {
        [$from, $to] = self::range($month);
        if (date('Y-m-d') < $to) throw AppException::businessRule(self::monthLabel($month) . ' is not over yet. Run payroll on or after ' . date('d F', strtotime($to)) . '.');
        return Database::transaction(function () use ($request, $month, $from, $to) {
            $existing = Database::fetch("SELECT run_no FROM payroll_runs WHERE month = ? AND pay_cycle = 'monthly' FOR UPDATE", [$month]);
            if ($existing) throw AppException::conflict('Payroll for ' . self::monthLabel($month) . ' already exists (' . $existing['run_no'] . ').');
            [$lines, $skipped] = self::lines($month);
            if (!$lines) throw AppException::businessRule('Nobody has a salary set for ' . self::monthLabel($month) . '. Set pay in Payroll → Pay set-up first.');
            $no = Sequence::next('payroll');
            $id = Database::insert('payroll_runs', ['run_no' => $no, 'month' => $month, 'pay_cycle' => 'monthly', 'period_from' => $from, 'period_to' => $to, 'status' => 'draft', 'created_by' => (int)$request->user['user_id'], 'generated_at' => date('Y-m-d H:i:s')]);
            foreach ($lines as $l) Database::insert('payroll_lines', $l + ['run_id' => $id]);
            self::refreshTotals($id);
            Audit::log($request, 'payroll_generated', 'payroll_runs', $id, null, ['run_no' => $no, 'month' => $month, 'staff' => count($lines)]);
            return ['id' => $id, 'skipped' => $skipped];
        });
    }

    /**
     * A weekly wage run for a period that is over (D-B1): piece-rate people are paid their unpaid in-house stage wages; daily-wage people may be
     * included. It does not wait for month-end. One run per period, cycle and unit; it never pays a stage wage twice (see finalise).
     * @param string[] $types any of piece_rate, daily
     */
    public static function generateWeekly(Request $request, string $from, string $to, ?int $locationId, array $types): array
    {
        if ($to < $from) throw AppException::validation(['period_to' => 'The week ends before it starts']);
        if ((strtotime($to) - strtotime($from)) / 86400 > 31) throw AppException::validation(['period_to' => 'A wage run covers at most 31 days']);
        if ($to > date('Y-m-d')) throw AppException::businessRule('This week is not over yet. Run wages on or after ' . date('d F', strtotime($to . ' +1 day')) . '.');
        $types = array_values(array_intersect(['piece_rate', 'daily'], $types)) ?: ['piece_rate'];
        $month = substr($to, 0, 7);
        return Database::transaction(function () use ($request, $from, $to, $locationId, $types, $month) {
            $dup = Database::fetch("SELECT run_no FROM payroll_runs WHERE pay_cycle = 'weekly' AND month = ? AND period_from = ? AND period_to = ? AND IFNULL(location_id, 0) = ? FOR UPDATE", [$month, $from, $to, $locationId ?? 0]);
            if ($dup) throw AppException::conflict('A wage run for ' . date('d M', strtotime($from)) . ' – ' . date('d M Y', strtotime($to)) . ' already exists (' . $dup['run_no'] . ').');
            [$lines, $skipped] = self::lines($month, [$from, $to, $locationId], $types);
            if (!$lines) throw AppException::businessRule('Nobody has wages to pay for ' . date('d M', strtotime($from)) . ' – ' . date('d M Y', strtotime($to)) . '. Piece wages come from in-house Work Card stages recorded with a wage rate.');
            $no = Sequence::next('payroll');
            $id = Database::insert('payroll_runs', ['run_no' => $no, 'month' => $month, 'pay_cycle' => 'weekly', 'period_from' => $from, 'period_to' => $to, 'location_id' => $locationId, 'status' => 'draft',
                'created_by' => (int)$request->user['user_id'], 'generated_at' => date('Y-m-d H:i:s')]);
            foreach ($lines as $l) Database::insert('payroll_lines', $l + ['run_id' => $id]);
            self::refreshTotals($id);
            Audit::log($request, 'payroll_generated', 'payroll_runs', $id, null, ['run_no' => $no, 'cycle' => 'weekly', 'from' => $from, 'to' => $to, 'staff' => count($lines)]);
            return ['id' => $id, 'skipped' => $skipped];
        });
    }

    /** The period a run covers, as [from, to, ?location]: the month for a monthly run. */
    public static function periodOf(array $run): array
    {
        if (($run['pay_cycle'] ?? 'monthly') === 'weekly' && $run['period_from']) return [(string)$run['period_from'], (string)$run['period_to'], $run['location_id'] === null ? null : (int)$run['location_id']];
        [$from, $to] = self::range($run['month']);
        return [$from, $to, null];
    }

    /** Rebuild a draft from attendance again; keeps what was typed in (other earnings / deductions, notes, and any figure edited by hand). */
    public static function regenerate(Request $request, int $runId): array
    {
        return Database::transaction(function () use ($request, $runId) {
            $run = self::lockRun($runId);
            if ($run['status'] !== 'draft') throw AppException::invalidState('Only a draft can be rebuilt. This payroll is ' . $run['status'] . '.');
            $manual = [];
            foreach (Database::fetchAll('SELECT * FROM payroll_lines WHERE run_id = ?', [$runId]) as $m) $manual[(int)$m['staff_id']] = $m;
            $weekly = $run['pay_cycle'] === 'weekly';
            if ($weekly) {
                $types = array_values(array_unique(array_map(fn($m) => (string)$m['salary_type'], $manual))) ?: ['piece_rate'];
                [$lines, $skipped] = self::lines($run['month'], self::periodOf($run), $types);
            } else {
                [$lines, $skipped] = self::lines($run['month']);
            }
            Database::execute('DELETE FROM payroll_lines WHERE run_id = ?', [$runId]);
            $kept = [];
            foreach ($lines as $l) {
                if (isset($manual[$l['staff_id']])) {
                    $m = $manual[$l['staff_id']];
                    $flags = array_values(array_filter(array_map('trim', explode(',', (string)($m['manual_fields'] ?? ''))), fn($f) => in_array($f, self::MANUAL_FIELDS, true)));
                    $l['other_earnings'] = (float)$m['other_earnings'];
                    $l['other_deductions'] = (float)$m['other_deductions'];
                    $l['notes'] = $m['notes'];
                    foreach ($flags as $f) $l[$f] = (float)$m[$f];
                    $l['manual_fields'] = $flags ? implode(',', $flags) : null;
                    if (!in_array('advance_recovery', $flags, true)) {
                        $l['advance_recovery'] = min($l['advance_recovery'], max(0.0, self::r2($l['gross_earned'] + $l['piece_wages'] + $l['commission'] + $l['overtime_amount'] + $l['other_earnings'] - $l['pf'] - $l['esi'] - $l['other_deductions'])));
                    }
                    $l['net_pay'] = self::net($l);
                    if ($flags || (float)$m['other_earnings'] != 0.0 || (float)$m['other_deductions'] != 0.0 || ($m['notes'] ?? '') !== '') $kept[] = ['staff' => $l['staff_name'], 'fields' => array_merge($flags, (float)$m['other_earnings'] != 0.0 ? ['other_earnings'] : [], (float)$m['other_deductions'] != 0.0 ? ['other_deductions'] : [])];
                }
                Database::insert('payroll_lines', $l + ['run_id' => $runId]);
            }
            Database::update('payroll_runs', ['generated_at' => date('Y-m-d H:i:s')], ['id' => $runId]);
            self::refreshTotals($runId);
            Audit::log($request, 'payroll_regenerated', 'payroll_runs', $runId, null, ['staff' => count($lines), 'kept_manual' => count($kept)]);
            return ['id' => $runId, 'skipped' => $skipped, 'kept_manual' => $kept];
        });
    }

    /** Payroll approval routes (when set): only the approvers of each person's department — or the owner — finalise and pay their pay. */
    private static function assertPayrollApprover(Request $request, array $lines): void
    {
        $seen = [];
        foreach ($lines as $l) {
            $dept = (string)($l['department'] ?? '');
            if (isset($seen[$dept])) continue;
            $seen[$dept] = true;
            WorkShiftController::assertApprover($request, (int)$l['staff_id'], 'payroll');
        }
    }

    public static function lockRun(int $runId): array
    {
        $run = Database::fetch('SELECT * FROM payroll_runs WHERE id = ? FOR UPDATE', [$runId]);
        if (!$run) throw AppException::notFound('Payroll');
        return $run;
    }

    public static function refreshTotals(int $runId): void
    {
        $t = Database::fetch('SELECT COUNT(*) AS n, COALESCE(SUM(gross_earned + piece_wages + commission + overtime_amount + other_earnings), 0) AS earn,
                COALESCE(SUM(advance_recovery + pf + esi + other_deductions), 0) AS ded, COALESCE(SUM(net_pay), 0) AS net FROM payroll_lines WHERE run_id = ?', [$runId]);
        Database::update('payroll_runs', ['staff_count' => (int)$t['n'], 'total_earnings' => $t['earn'], 'total_deductions' => $t['ded'], 'total_net' => $t['net']], ['id' => $runId]);
    }

    /** Lock a draft: nothing is negative, the advance recoveries are written down. */
    public static function finalise(Request $request, int $runId): void
    {
        Database::transaction(function () use ($request, $runId) {
            $run = self::lockRun($runId);
            if ($run['status'] !== 'draft') throw AppException::invalidState('This payroll is already ' . $run['status'] . '.');
            $lines = Database::fetchAll('SELECT * FROM payroll_lines WHERE run_id = ? ORDER BY id FOR UPDATE', [$runId]);
            if (!$lines) throw AppException::businessRule('There are no lines to finalise.');
            self::assertPayrollApprover($request, $lines);
            [$pFrom, $pTo, $pLoc] = self::periodOf($run);
            $today = date('Y-m-d');
            foreach ($lines as $l) {
                if (self::net($l) < -0.004) throw AppException::businessRule($l['staff_name'] . '\'s deductions are more than the pay. Fix the line first.');
                // A piece-rate line takes its stage wages for good: those lines are stamped with this payroll line, so a second run can never pay them again.
                if ((float)$l['piece_wages'] > 0) {
                    $now = self::pieceWages((int)$l['staff_id'], $pFrom, $pTo, $pLoc, true);
                    if (abs($now['wages'] - (float)$l['piece_wages']) > 0.004) {
                        throw AppException::conflict($l['staff_name'] . '\'s stage wages are now ' . number_format($now['wages'], 2) . ', not the ' . number_format((float)$l['piece_wages'], 2) . ' in this draft (another run paid some, or new stage work was recorded). Rebuild the draft.');
                    }
                    $claimed = Database::execute('UPDATE wo_stage_lines SET payroll_line_id = ? WHERE payroll_line_id IS NULL AND id IN (' . Database::placeholders($now['ids']) . ')', array_merge([(int)$l['id']], $now['ids']));
                    if ($claimed !== count($now['ids'])) throw AppException::conflict($l['staff_name'] . '\'s stage wages were paid on another run a moment ago. Rebuild the draft.');
                }
                $remaining = (float)$l['advance_recovery'];
                if ($remaining <= 0) continue;
                foreach (self::activeAdvances((int)$l['staff_id'], true) as $a) {
                    if ($remaining <= 0.004) break;
                    $take = self::r2(min($remaining, $a['outstanding']));
                    if ($take <= 0) continue;
                    Database::insert('salary_advance_recoveries', ['advance_id' => (int)$a['id'], 'payroll_line_id' => (int)$l['id'], 'amount' => $take, 'recovered_on' => $today]);
                    $rec = self::r2((float)$a['recovered_amount'] + $take);
                    Database::update('salary_advances', ['recovered_amount' => $rec, 'status' => $rec >= (float)$a['amount'] - 0.004 ? 'recovered' : 'active'], ['id' => (int)$a['id']]);
                    $remaining = self::r2($remaining - $take);
                }
                if ($remaining > 0.004) {
                    throw AppException::businessRule($l['staff_name'] . ' has only ' . number_format((float)$l['advance_recovery'] - $remaining, 2) . ' of advance left to recover, but this line takes ' . number_format((float)$l['advance_recovery'], 2) . '. Lower the recovery.');
                }
            }
            $due = (int)Database::value('SELECT COUNT(*) FROM payroll_lines WHERE run_id = ? AND net_pay > 0', [$runId]);
            $data = ['status' => 'finalised', 'finalised_by' => (int)$request->user['user_id'], 'finalised_at' => date('Y-m-d H:i:s')];
            if ($due === 0) $data = ['status' => 'paid', 'paid_by' => (int)$request->user['user_id'], 'paid_at' => date('Y-m-d H:i:s')] + $data;
            Database::update('payroll_runs', $data, ['id' => $runId]);
            Audit::log($request, 'payroll_finalised', 'payroll_runs', $runId, ['status' => 'draft'], ['status' => $data['status'], 'net' => $run['total_net']]);
        });
    }

    /** Unlock a finalised payroll nobody was paid from: the advance recoveries are given back. */
    public static function reopen(Request $request, int $runId, string $reason): void
    {
        Database::transaction(function () use ($request, $runId, $reason) {
            $run = self::lockRun($runId);
            if ($run['status'] === 'draft') throw AppException::invalidState('This payroll is already a draft.');
            if (Database::value('SELECT 1 FROM payroll_lines WHERE run_id = ? AND paid_at IS NOT NULL LIMIT 1', [$runId])) {
                throw AppException::invalidState('Salary has already been paid from this payroll, so it cannot be reopened.');
            }
            Database::execute('UPDATE wo_stage_lines sl JOIN payroll_lines pl ON pl.id = sl.payroll_line_id SET sl.payroll_line_id = NULL WHERE pl.run_id = ?', [$runId]);
            foreach (Database::fetchAll('SELECT r.id, r.advance_id, r.amount FROM salary_advance_recoveries r JOIN payroll_lines pl ON pl.id = r.payroll_line_id WHERE pl.run_id = ? FOR UPDATE', [$runId]) as $r) {
                $adv = Database::fetch('SELECT amount, recovered_amount FROM salary_advances WHERE id = ? FOR UPDATE', [$r['advance_id']]);
                $rec = max(0.0, self::r2((float)$adv['recovered_amount'] - (float)$r['amount']));
                Database::update('salary_advances', ['recovered_amount' => $rec, 'status' => 'active'], ['id' => (int)$r['advance_id']]);
                Database::execute('DELETE FROM salary_advance_recoveries WHERE id = ?', [$r['id']]);
            }
            Database::update('payroll_runs', ['status' => 'draft', 'finalised_by' => null, 'finalised_at' => null, 'paid_by' => null, 'paid_at' => null], ['id' => $runId]);
            Audit::log($request, 'payroll_reopened', 'payroll_runs', $runId, ['status' => $run['status']], ['status' => 'draft', 'reason' => $reason]);
        });
    }

    /** Mark lines paid. $lineIds empty = every unpaid line with something to pay. Returns the lines paid. */
    public static function pay(Request $request, int $runId, array $lineIds, string $method, ?int $accountId, string $paidOn): array
    {
        return Database::transaction(function () use ($request, $runId, $lineIds, $method, $accountId, $paidOn) {
            $run = self::lockRun($runId);
            if ($run['status'] === 'draft') throw AppException::invalidState('Finalise the payroll before paying it.');
            $account = self::account($method, $accountId);
            $lines = Database::fetchAll('SELECT * FROM payroll_lines WHERE run_id = ? ORDER BY id FOR UPDATE', [$runId]);
            self::assertPayrollApprover($request, $lines);
            // When payroll approvers are named, the person who finalised does not also pay it out (the owner may do both).
            if (($request->user['role'] ?? '') !== 'owner' && $run['finalised_by'] !== null && (int)$run['finalised_by'] === (int)$request->user['user_id']
                && Database::value("SELECT 1 FROM approval_routes WHERE kind = 'payroll' LIMIT 1")) {
                throw AppException::businessRule('You finalised this payroll, so another approver pays it out.');
            }
            $pick = [];
            foreach ($lines as $l) {
                if ($lineIds && !in_array((int)$l['id'], $lineIds, true)) continue;
                if ($l['paid_at'] !== null || (float)$l['net_pay'] <= 0) continue;
                $pick[] = $l;
            }
            if ($lineIds) {
                $known = array_map(fn($l) => (int)$l['id'], $lines);
                foreach ($lineIds as $id) if (!in_array($id, $known, true)) throw AppException::validation(['line_ids' => 'One of those lines is not in this payroll']);
                foreach ($lines as $l) if (in_array((int)$l['id'], $lineIds, true) && $l['paid_at'] !== null) throw AppException::conflict($l['staff_name'] . ' is already paid.');
            }
            if (!$pick) throw AppException::businessRule('Nothing is left to pay.');
            $at = $paidOn . ' ' . date('H:i:s');
            $total = 0.0;
            foreach ($pick as $l) {
                Database::update('payroll_lines', ['paid_via' => $method, 'account_id' => (int)$account['id'], 'paid_at' => $at, 'paid_by' => (int)$request->user['user_id']], ['id' => (int)$l['id']]);
                $total += (float)$l['net_pay'];
            }
            $left = (int)Database::value('SELECT COUNT(*) FROM payroll_lines WHERE run_id = ? AND net_pay > 0 AND paid_at IS NULL', [$runId]);
            if ($left === 0) Database::update('payroll_runs', ['status' => 'paid', 'paid_by' => (int)$request->user['user_id'], 'paid_at' => $at], ['id' => $runId]);
            Audit::log($request, 'payroll_paid', 'payroll_runs', $runId, null, ['lines' => count($pick), 'amount' => self::r2($total), 'method' => $method, 'account' => $account['code']]);
            return ['paid' => count($pick), 'amount' => self::r2($total), 'status' => $left === 0 ? 'paid' : 'finalised', 'account' => $account['name']];
        });
    }

    /** The money account a salary leaves from: the one named, else the default for the method. */
    public static function account(string $method, ?int $accountId): array
    {
        $type = $method;
        if ($accountId) {
            $a = Database::fetch('SELECT * FROM money_accounts WHERE id = ? AND is_active = 1', [$accountId]);
            if (!$a) throw AppException::validation(['account_id' => 'Choose an account that is in use']);
            if ($a['type'] !== $type) throw AppException::validation(['account_id' => 'That is a ' . $a['type'] . ' account, but you chose to pay by ' . $method]);
            return $a;
        }
        $code = ['cash' => 'CASH-OFFICE', 'bank' => 'BANK-MAIN', 'upi' => 'UPI-MAIN'][$method] ?? null;
        $a = $code ? Database::fetch('SELECT * FROM money_accounts WHERE code = ? AND is_active = 1', [$code]) : null;
        if (!$a) throw AppException::validation(['account_id' => 'Choose which account the money goes from']);
        return $a;
    }

    /** Everything a salary slip shows, for one line. */
    public static function slip(int $lineId): array
    {
        $l = Database::fetch('SELECT pl.*, pr.run_no, pr.month, pr.pay_cycle, pr.period_from, pr.period_to, pr.status AS run_status, pr.finalised_at, pr.generated_at AS run_generated_at, ma.name AS account_name, loc.name AS location_name, pu.name AS paid_by_name
              FROM payroll_lines pl JOIN payroll_runs pr ON pr.id = pl.run_id LEFT JOIN money_accounts ma ON ma.id = pl.account_id LEFT JOIN locations loc ON loc.id = pl.location_id LEFT JOIN users pu ON pu.user_id = pl.paid_by
             WHERE pl.id = ?', [$lineId]);
        if (!$l) throw AppException::notFound('Salary slip');
        $money = ['monthly_salary', 'daily_rate', 'present', 'half_days', 'paid_leave', 'holidays', 'week_offs', 'absent', 'lop_days', 'paid_days', 'gross_earned', 'piece_wages', 'commission', 'overtime_amount', 'other_earnings',
            'advance_recovery', 'pf_pct', 'pf', 'esi_pct', 'esi', 'employer_pf', 'employer_esi', 'other_deductions', 'net_pay'];
        $l = Cast::row($l, $money, [], ['id', 'run_id', 'staff_id', 'location_id', 'days_in_month', 'overtime_minutes', 'pending_overtime_minutes', 'piece_count', 'account_id']);
        $l['month_label'] = $l['pay_cycle'] === 'weekly' && $l['period_from'] ? date('j M', strtotime((string)$l['period_from'])) . ' – ' . date('j M Y', strtotime((string)$l['period_to'])) : self::monthLabel($l['month']);
        $l['total_earnings'] = self::r2($l['gross_earned'] + $l['piece_wages'] + $l['commission'] + $l['overtime_amount'] + $l['other_earnings']);
        $l['total_deductions'] = self::r2($l['advance_recovery'] + $l['pf'] + $l['esi'] + $l['other_deductions']);
        $l['paid'] = $l['paid_at'] !== null;
        // Advance still owed after this month's recovery: the advances this payroll could recover from (given by the month's end,
        // or later but before the payroll was built — generating takes every active advance) less every recovery up to this month.
        [, $to] = self::range($l['month']);
        $built = $l['run_generated_at'] ? substr((string)$l['run_generated_at'], 0, 10) : $to;
        $given = (float)Database::value("SELECT COALESCE(SUM(amount), 0) FROM salary_advances WHERE staff_id = ? AND status IN ('active','recovered') AND given_on <= ?", [$l['staff_id'], max($to, $built)]);
        $rec = (float)Database::value('SELECT COALESCE(SUM(r.amount), 0) FROM salary_advance_recoveries r JOIN payroll_lines pl ON pl.id = r.payroll_line_id JOIN payroll_runs pr ON pr.id = pl.run_id
              WHERE pl.staff_id = ? AND pr.month <= ?', [$l['staff_id'], $l['month']]);
        if ($l['run_status'] === 'draft') $rec += $l['advance_recovery'];
        $l['advance_balance'] = max(0.0, self::r2($given - $rec));
        return $l;
    }
}
