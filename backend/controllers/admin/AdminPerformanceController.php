<?php
declare(strict_types=1);

/** Staff: Performance. What each technician did, counted from the tickets, jobs and bills themselves. Two people on one ticket both get it. */
class AdminPerformanceController
{
    public function index(Request $r): void { [$from, $to] = Vv::range($r); Response::success(['from' => $from, 'to' => $to, 'staff' => self::figures($r, $from, $to, null)]); }

    public static function figures(Request $r, string $from, string $to, ?int $one): array
    {
        $t = Vv::tenant(); $svc = Vv::service($r); $end = Vv::addDays($to, 1); $s = static fn(string $c): string => $svc ? " AND $c = '$svc'" : '';   // one of four fixed words
        $zero = ['given' => 0, 'fixed' => 0, 'issues' => 0, 'collections' => 0, 'recoveries' => 0, 'office' => 0, 'temporary' => 0, 'open' => 0, 'overdue' => 0, 'minutes' => null, 'installed' => 0, 'shifted' => 0, 'bills' => 0, 'collected' => 0.0, 'present' => 0, 'late_days' => 0, 'lunch_over_days' => 0]; $out = [];
        foreach (Database::fetchAll("SELECT e.id, e.name, e.status FROM employees e WHERE e.tenant_id = ? AND e.staff_role = 'field_technician'" . ($one ? ' AND e.id = ' . $one : '') . ' ORDER BY e.name, e.id', [$t]) as $e) $out[(int)$e['id']] = ['id' => (int)$e['id'], 'name' => $e['name'], 'active' => $e['status'] === 'active'] + $zero;
        $put = static function (array $rows) use (&$out): void { foreach ($rows as $x) { $id = (int)$x['employee_id']; if (!isset($out[$id])) continue; foreach ($x as $k => $v) if ($k !== 'employee_id') $out[$id][$k] = $v === null && $k === 'minutes' ? null : ($k === 'collected' ? (float)$v : (int)$v); } };
        $done = "t.status IN ('fixed','closed') AND t.resolved_at >= ? AND t.resolved_at < ?";
        $put(Database::fetchAll("SELECT m.employee_id, SUM(m.added_at >= ? AND m.added_at < ?) AS given, SUM($done) AS fixed, SUM(t.kind = 'issue' AND $done) AS issues, SUM(t.kind = 'collection' AND $done) AS collections, SUM(t.kind = 'recovery' AND $done) AS recoveries, SUM(t.kind = 'office' AND $done) AS office,
                SUM(t.temp_set_at >= ? AND t.temp_set_at < ?) AS temporary, SUM(t.status IN " . Tickets::OPEN . ') AS open, SUM(t.status IN ' . Tickets::OPEN . " AND t.temp_fix = 1 AND t.temp_date < CURDATE()) AS overdue, ROUND(AVG(CASE WHEN t.kind = 'issue' AND $done THEN TIMESTAMPDIFF(MINUTE, t.created_at, t.resolved_at) END)) AS minutes
            FROM ticket_technicians m JOIN tickets t ON t.id = m.ticket_id WHERE m.tenant_id = ?" . $s('t.service') . ' GROUP BY m.employee_id', [...array_merge(...array_fill(0, 8, [$from, $end])), $t]));
        $put(Database::fetchAll("SELECT employee_id, SUM(kind = 'new') AS installed, SUM(kind <> 'new') AS shifted FROM (SELECT j.employee_id, j.kind, j.id FROM connection_jobs j WHERE j.tenant_id = ? AND j.cancelled_at IS NULL AND j.installed_at >= ? AND j.installed_at < ?" . $s('j.service') . " UNION SELECT j.employee2_id, j.kind, j.id FROM connection_jobs j WHERE j.tenant_id = ? AND j.cancelled_at IS NULL AND j.employee2_id IS NOT NULL AND j.installed_at >= ? AND j.installed_at < ?" . $s('j.service') . ') z WHERE employee_id IS NOT NULL GROUP BY employee_id', [$t, $from, $end, $t, $from, $end]));
        $put(Database::fetchAll("SELECT b.employee_id, COUNT(*) AS bills, SUM(b.amount) AS collected FROM collections b WHERE b.tenant_id = ? AND b.status = 'posted' AND b.employee_id IS NOT NULL AND b.collected_on BETWEEN ? AND ?" . $s('b.service') . ' GROUP BY b.employee_id', [$t, $from, $to]));
        $put(Database::fetchAll('SELECT a.employee_id, SUM(a.check_in IS NOT NULL) AS present, SUM(a.late_minutes > 0) AS late_days, SUM(a.lunch_over > 0) AS lunch_over_days FROM hr_attendance a WHERE a.tenant_id = ? AND a.date BETWEEN ? AND ? GROUP BY a.employee_id', [$t, $from, $to]));
        return array_values(array_filter($out, static fn(array $x): bool => $one !== null || $x['active'] || $x['fixed'] + $x['bills'] + $x['installed'] + $x['shifted'] > 0));
    }

    /** One technician: the figures and every record behind them. */
    public function show(Request $r): void
    {
        $id = (int)$r->param('id'); $e = Vv::find('employees', $id, 'Employee'); [$from, $to] = Vv::range($r); $end = Vv::addDays($to, 1); $t = Vv::tenant(); $svc = Vv::service($r); $s = static fn(string $c): string => $svc ? " AND $c = '$svc'" : '';
        Response::success(['id' => $id, 'name' => $e['name'], 'phone' => $e['phone'], 'from' => $from, 'to' => $to, 'figures' => self::figures($r, $from, $to, $id)[0] ?? null,
            'tickets' => array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'minutes' => $x['minutes'] === null ? null : (int)$x['minutes'], 'temp_count' => (int)$x['temp_count'], 'people' => (int)$x['people']] + $x, Database::fetchAll("SELECT t.id, t.ticket_number, t.kind, t.title, t.found, t.status, t.created_at, t.resolved_at, t.temp_count, c.name AS customer_name, TIMESTAMPDIFF(MINUTE, t.created_at, t.resolved_at) AS minutes, (SELECT COUNT(*) FROM ticket_technicians n WHERE n.ticket_id = t.id) AS people FROM ticket_technicians m JOIN tickets t ON t.id = m.ticket_id LEFT JOIN customers c ON c.id = t.customer_id WHERE m.employee_id = ? AND m.tenant_id = ? AND t.status IN ('fixed','closed') AND t.resolved_at >= ? AND t.resolved_at < ?" . $s('t.service') . ' ORDER BY t.resolved_at DESC, t.id DESC LIMIT 500', [$id, $t, $from, $end])),
            'jobs' => array_map(static fn(array $x): array => ['id' => (int)$x['id']] + $x, Database::fetchAll('SELECT j.id, j.job_no, j.kind, j.service, j.installed_at, c.name AS customer_name FROM connection_jobs j JOIN customers c ON c.id = j.customer_id WHERE j.tenant_id = ? AND (j.employee_id = ? OR j.employee2_id = ?) AND j.cancelled_at IS NULL AND j.installed_at >= ? AND j.installed_at < ?' . $s('j.service') . ' ORDER BY j.installed_at DESC LIMIT 200', [$t, $id, $id, $from, $end])),
            'bills' => array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'amount' => (float)$x['amount']] + $x, Database::fetchAll("SELECT b.id, b.receipt_no, b.collected_on, b.amount, b.method, c.name AS customer_name FROM collections b JOIN customers c ON c.id = b.customer_id WHERE b.tenant_id = ? AND b.employee_id = ? AND b.status = 'posted' AND b.collected_on BETWEEN ? AND ?" . $s('b.service') . ' ORDER BY b.id DESC LIMIT 500', [$t, $id, $from, $to]))]);
    }
}
