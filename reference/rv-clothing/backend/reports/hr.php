<?php
declare(strict_types=1);

/**
 * People reports (group `people`): attendance summary, late register, leave register, salary register,
 * advances outstanding. Built on services/AttendanceCalendar.php so they agree with the registers and payroll.
 */

/** The people a report covers for a period: in the user's locations and the chosen ones, employed in the period. */
$hrStaff = function (array $f, string $from, string $to): array {
    $p = [$to, $from, $from];
    $sql = 'SELECT s.id, s.code, s.name, s.role_title, s.location_id, s.joining_date, s.exit_date, s.weekly_off_day, s.shift_hours, s.is_active, l.name AS location_name
              FROM staff s LEFT JOIN locations l ON l.id = s.location_id
             WHERE (s.joining_date IS NULL OR s.joining_date <= ?) AND ((s.is_active = 1 AND (s.exit_date IS NULL OR s.exit_date >= ?)) OR (s.is_active = 0 AND s.exit_date IS NOT NULL AND s.exit_date >= ?))'
        . ReportController::loc($f, 's.location_id', $p) . ' ORDER BY s.name, s.id LIMIT 1000';
    return Database::fetchAll($sql, $p);
};

return [
    'attendance_summary' => ['people', 'Attendance summary', 'Days present, absent, on leave, late and overtime per person for the period', 'attendance.manage',
        function (Request $r, array $f) use ($hrStaff): array {
            $staff = $hrStaff($f, $f['from'], $f['to']);
            $cells = AttendanceCalendar::build($staff, $f['from'], $f['to']);
            $rows = [];
            foreach ($staff as $s) {
                $t = AttendanceCalendar::totals($cells[(int)$s['id']]);
                $rows[] = ['staff' => $s['name'], 'code' => $s['code'], 'location' => $s['location_name'], 'present' => $t['present'], 'half_day' => $t['half_day'], 'absent' => $t['absent'], 'leave' => $t['leave'],
                    'week_off' => $t['week_off'], 'holiday' => $t['holiday'], 'late' => $t['late'], 'worked_hours' => round($t['worked_minutes'] / 60, 1), 'overtime_hours' => round($t['overtime_minutes'] / 60, 1),
                    '_open' => '/teams/attendance'];
            }
            $sum = fn(string $k) => round(array_sum(array_column($rows, $k)), 1);
            return ReportController::out([
                ReportController::col('staff', 'Name'), ReportController::col('code', 'Code'), ReportController::col('location', 'Works at'),
                ReportController::col('present', 'Present', 'number'), ReportController::col('half_day', 'Half days', 'number'), ReportController::col('absent', 'Absent', 'number'), ReportController::col('leave', 'On leave', 'number'),
                ReportController::col('week_off', 'Weekly off', 'number'), ReportController::col('holiday', 'Holidays', 'number'), ReportController::col('late', 'Late days', 'number'),
                ReportController::col('worked_hours', 'Hours worked', 'number'), ReportController::col('overtime_hours', 'Overtime hours', 'number'),
            ], $rows, ['present' => $sum('present'), 'absent' => $sum('absent'), 'leave' => $sum('leave'), 'late' => $sum('late'), 'overtime_hours' => $sum('overtime_hours')]);
        }, 'period'],

    'late_register' => ['people', 'Late arrivals', 'Every late check-in in the period, with how late', 'attendance.manage',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $sc = '';
            $ids = Scope::locations($r->user);
            if ($ids !== null) { $sc = $ids ? ' AND (s.location_id IS NULL OR s.location_id IN (' . Database::placeholders($ids) . '))' : ' AND s.location_id IS NULL'; }
            $loc = ReportController::loc($f, 's.location_id', $p);
            if ($ids) array_push($p, ...$ids);
            $rows = Database::fetchAll("SELECT ar.work_date AS day, s.name AS staff, s.code, l.name AS location, TIME_FORMAT(ar.check_in_at, '%h:%i %p') AS check_in, ar.late_minutes, ar.source, ar.note
                FROM attendance_records ar JOIN staff s ON s.id = ar.staff_id LEFT JOIN locations l ON l.id = s.location_id
               WHERE ar.work_date BETWEEN ? AND ? AND ar.late_minutes > 0 AND ar.status IN ('present','half_day')" . $loc . $sc . ' ORDER BY ar.work_date DESC, ar.late_minutes DESC, s.name', $p);
            foreach ($rows as &$x) $x['_open'] = '/teams/attendance';
            unset($x);
            return ReportController::out([
                ReportController::col('day', 'Date', 'date'), ReportController::col('staff', 'Name'), ReportController::col('code', 'Code'), ReportController::col('location', 'Works at'),
                ReportController::col('check_in', 'Checked in'), ReportController::col('late_minutes', 'Minutes late', 'number'), ReportController::col('source', 'How'), ReportController::col('note', 'Note'),
            ], $rows, ['late_minutes' => array_sum(array_column($rows, 'late_minutes')), 'days' => count($rows)]);
        }, 'period'],

    'leave_register' => ['people', 'Leave register', 'Leave requests overlapping the period, with type, days and status', 'leave.approve',
        function (Request $r, array $f): array {
            $p = [$f['to'], $f['from']];
            $loc = ReportController::loc($f, 's.location_id', $p);
            $ids = Scope::locations($r->user);
            $sc = '';
            if ($ids !== null) { $sc = $ids ? ' AND (s.location_id IS NULL OR s.location_id IN (' . Database::placeholders($ids) . '))' : ' AND s.location_id IS NULL'; if ($ids) array_push($p, ...$ids); }
            $rows = Database::fetchAll("SELECT lr.req_no, s.name AS staff, s.code, l.name AS location, lt.name AS leave_type, IF(lt.paid = 1, 'Paid', 'Unpaid') AS pay, lr.from_date, lr.to_date, lr.days, lr.status, lr.reason
                FROM leave_requests lr JOIN staff s ON s.id = lr.staff_id JOIN leave_types lt ON lt.id = lr.leave_type_id LEFT JOIN locations l ON l.id = s.location_id
               WHERE lr.from_date <= ? AND lr.to_date >= ?" . $loc . $sc . ' ORDER BY lr.from_date DESC, lr.id DESC', $p);
            foreach ($rows as &$x) {
                $x['status'] = ucfirst(str_replace('_', ' ', $x['status']));
                $x['_open'] = '/teams/leave?q=' . urlencode((string)$x['req_no']);
            }
            unset($x);
            $approved = array_sum(array_map(fn($x) => $x['status'] === 'Approved' ? (float)$x['days'] : 0, $rows));
            return ReportController::out([
                ReportController::col('req_no', 'Request'), ReportController::col('staff', 'Name'), ReportController::col('code', 'Code'), ReportController::col('location', 'Works at'),
                ReportController::col('leave_type', 'Type'), ReportController::col('pay', 'Paid'), ReportController::col('from_date', 'From', 'date'), ReportController::col('to_date', 'To', 'date'),
                ReportController::col('days', 'Days', 'number'), ReportController::col('status', 'Status'), ReportController::col('reason', 'Reason'),
            ], $rows, ['approved_days' => $approved]);
        }, 'period'],

    'salary_register' => ['people', 'Salary register', 'Each person\'s pay for the payroll months and weekly wage runs in the period: earnings, deductions and net', 'payroll.view',
        function (Request $r, array $f): array {
            $p = [substr($f['from'], 0, 7), substr($f['to'], 0, 7)];
            $rows = Database::fetchAll("SELECT pr.id AS run_id, pr.month, pr.run_no, IF(pr.pay_cycle = 'weekly', 'Weekly', 'Monthly') AS cycle, pl.staff_name AS staff, pl.staff_code AS code, l.name AS location, pl.paid_days,
                    pl.gross_earned, pl.piece_wages, pl.piece_count, pl.commission, pl.overtime_amount, pl.other_earnings,
                    (pl.gross_earned + pl.piece_wages + pl.commission + pl.overtime_amount + pl.other_earnings) AS total_earnings, pl.advance_recovery, pl.pf, pl.esi, pl.other_deductions, pl.net_pay,
                    CASE WHEN pl.paid_at IS NOT NULL THEN CONCAT('Paid ', pl.paid_via) WHEN pr.status = 'draft' THEN 'Draft' WHEN pl.net_pay <= 0 THEN 'Nothing due' ELSE 'To pay' END AS state
                FROM payroll_lines pl JOIN payroll_runs pr ON pr.id = pl.run_id LEFT JOIN locations l ON l.id = pl.location_id
               WHERE pr.month BETWEEN ? AND ?" . ReportController::loc($f, 'pl.location_id', $p) . ' ORDER BY pr.month DESC, pr.pay_cycle, pl.staff_name', $p);
            foreach ($rows as &$x) $x['_open'] = '/teams/payroll/' . (int)$x['run_id'];
            unset($x);
            $sum = fn(string $k) => round(array_sum(array_column($rows, $k)), 2);
            return ReportController::out([
                ReportController::col('month', 'Month'), ReportController::col('cycle', 'Cycle'), ReportController::col('staff', 'Name'), ReportController::col('code', 'Code'), ReportController::col('location', 'Works at'),
                ReportController::col('paid_days', 'Paid days', 'number'), ReportController::col('gross_earned', 'Salary earned', 'money'), ReportController::col('piece_wages', 'Piece wages', 'money'),
                ReportController::col('piece_count', 'Pieces', 'number'), ReportController::col('commission', 'Commission', 'money'),
                ReportController::col('overtime_amount', 'Overtime', 'money'), ReportController::col('other_earnings', 'Other earnings', 'money'), ReportController::col('total_earnings', 'Total earnings', 'money'),
                ReportController::col('advance_recovery', 'Advance recovered', 'money'), ReportController::col('pf', 'PF', 'money'), ReportController::col('esi', 'ESI', 'money'),
                ReportController::col('other_deductions', 'Other deductions', 'money'), ReportController::col('net_pay', 'Net pay', 'money'), ReportController::col('state', 'Status'),
            ], $rows, ['total_earnings' => $sum('total_earnings'), 'piece_wages' => $sum('piece_wages'), 'advance_recovery' => $sum('advance_recovery'), 'pf' => $sum('pf'), 'esi' => $sum('esi'), 'net_pay' => $sum('net_pay')]);
        }, 'period'],

    // The employee and the employer share of PF and ESI, per run line — what is to be paid over to the funds.
    'pf_esi_register' => ['people', 'PF / ESI register', 'Provident fund and ESI per person for the payroll runs in the period: the share taken from pay and the employer\'s share', 'payroll.view',
        function (Request $r, array $f): array {
            $p = [substr($f['from'], 0, 7), substr($f['to'], 0, 7)];
            $rows = Database::fetchAll("SELECT pr.id AS run_id, pr.month, pr.run_no, pl.staff_name AS staff, pl.staff_code AS code, l.name AS location,
                    (pl.gross_earned + pl.piece_wages) AS wages, pl.pf, pl.employer_pf, (pl.pf + pl.employer_pf) AS pf_total, pl.esi, pl.employer_esi, (pl.esi + pl.employer_esi) AS esi_total
                FROM payroll_lines pl JOIN payroll_runs pr ON pr.id = pl.run_id LEFT JOIN locations l ON l.id = pl.location_id
               WHERE pr.month BETWEEN ? AND ? AND pr.status <> 'draft' AND (pl.pf > 0 OR pl.esi > 0 OR pl.employer_pf > 0 OR pl.employer_esi > 0)" . ReportController::loc($f, 'pl.location_id', $p) . ' ORDER BY pr.month DESC, pl.staff_name', $p);
            foreach ($rows as &$x) $x['_open'] = '/teams/payroll/' . (int)$x['run_id'];
            unset($x);
            $sum = fn(string $k) => round(array_sum(array_column($rows, $k)), 2);
            return ReportController::out([
                ReportController::col('month', 'Month'), ReportController::col('staff', 'Name'), ReportController::col('code', 'Code'), ReportController::col('location', 'Works at'), ReportController::col('wages', 'Wages', 'money'),
                ReportController::col('pf', 'PF (employee)', 'money'), ReportController::col('employer_pf', 'PF (employer)', 'money'), ReportController::col('pf_total', 'PF to pay over', 'money'),
                ReportController::col('esi', 'ESI (employee)', 'money'), ReportController::col('employer_esi', 'ESI (employer)', 'money'), ReportController::col('esi_total', 'ESI to pay over', 'money'),
            ], $rows, ['pf' => $sum('pf'), 'employer_pf' => $sum('employer_pf'), 'pf_total' => $sum('pf_total'), 'esi' => $sum('esi'), 'employer_esi' => $sum('employer_esi'), 'esi_total' => $sum('esi_total')]);
        }, 'period'],

    // Each worker's in-house stage wages: what they earned, and whether a payroll run has paid it.
    'stage_wages_by_worker' => ['people', 'Stage wages by worker', 'In-house stage wages per worker, unit, Work Card, garment and stage in the period, with the payroll run that paid them (or Unpaid)', 'payroll.view',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $rows = Database::fetchAll("SELECT COALESCE(st.name, rs.name, 'Not recorded') AS worker, u.name AS unit, w.id AS wo_id, w.wo_no, i.name AS garment, sl.stage, SUM(sl.qty) AS pieces,
                    MAX(sl.rate) AS rate, ROUND(SUM(sl.amount), 2) AS amount, COALESCE(pr.run_no, 'Unpaid') AS settled
                FROM wo_stage_lines sl JOIN wo_stage_events se ON se.id = sl.event_id JOIN work_orders w ON w.id = sl.wo_id JOIN locations u ON u.id = w.unit_location_id JOIN items i ON i.id = w.output_item_id
                LEFT JOIN staff st ON st.id = COALESCE(sl.worker_staff_id, se.staff_id) LEFT JOIN staff rs ON rs.user_id = se.updated_by
                LEFT JOIN payroll_lines pl ON pl.id = sl.payroll_line_id LEFT JOIN payroll_runs pr ON pr.id = pl.run_id
               WHERE w.work_type = 'in_house' AND w.status <> 'cancelled' AND sl.amount > 0 AND DATE(se.created_at) BETWEEN ? AND ?" . ReportController::loc($f, 'w.unit_location_id', $p) . '
               GROUP BY COALESCE(st.name, rs.name, \'Not recorded\'), u.name, w.id, w.wo_no, i.name, sl.stage, pr.run_no ORDER BY worker, w.wo_no, sl.stage', $p);
            foreach ($rows as &$x) $x['_open'] = '/production/work-orders/' . (int)$x['wo_id'];
            unset($x);
            $unpaid = array_sum(array_map(fn($x) => $x['settled'] === 'Unpaid' ? (float)$x['amount'] : 0.0, $rows));
            return ReportController::out([
                ReportController::col('worker', 'Worker'), ReportController::col('unit', 'Unit'), ReportController::col('wo_no', 'Work Card'), ReportController::col('garment', 'Garment'), ReportController::col('stage', 'Stage'),
                ReportController::col('pieces', 'Pieces', 'number'), ReportController::col('rate', 'Rate', 'money'), ReportController::col('amount', 'Amount', 'money'), ReportController::col('settled', 'Paid in'),
            ], $rows, ['pieces' => (float)array_sum(array_column($rows, 'pieces')), 'amount' => round((float)array_sum(array_column($rows, 'amount')), 2), 'unpaid' => round($unpaid, 2)]);
        }, 'period'],

    'advances_outstanding' => ['people', 'Salary advances outstanding', 'What each person still owes from salary advances, with the monthly recovery and months left (as of today)', 'payroll.view',
        function (Request $r, array $f): array {
            $p = [];
            $rows = Database::fetchAll("SELECT a.id AS adv_id, a.adv_no, s.name AS staff, s.code, l.name AS location, a.given_on, a.amount, a.recovered_amount AS recovered, (a.amount - a.recovered_amount) AS outstanding, a.instalment,
                    CEIL((a.amount - a.recovered_amount) / a.instalment) AS months_left
                FROM salary_advances a JOIN staff s ON s.id = a.staff_id LEFT JOIN locations l ON l.id = s.location_id
               WHERE a.status = 'active'" . ReportController::loc($f, 's.location_id', $p) . ' ORDER BY outstanding DESC, a.given_on', $p);
            foreach ($rows as &$x) $x['_open'] = '/teams/payroll/advances/' . (int)$x['adv_id'];
            unset($x);
            return ReportController::out([
                ReportController::col('adv_no', 'Advance'), ReportController::col('staff', 'Name'), ReportController::col('code', 'Code'), ReportController::col('location', 'Works at'),
                ReportController::col('given_on', 'Given on', 'date'), ReportController::col('amount', 'Amount', 'money'), ReportController::col('recovered', 'Recovered', 'money'),
                ReportController::col('outstanding', 'Outstanding', 'money'), ReportController::col('instalment', 'Monthly recovery', 'money'), ReportController::col('months_left', 'Months left', 'number'),
            ], $rows, ['amount' => round(array_sum(array_column($rows, 'amount')), 2), 'outstanding' => round(array_sum(array_column($rows, 'outstanding')), 2)]);
        }, 'balance'],
];
