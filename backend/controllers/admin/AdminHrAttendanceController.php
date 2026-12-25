<?php
declare(strict_types=1);

/** Staff: Attendance. The day of everybody, one person's month, corrections, the office location and holidays. */
class AdminHrAttendanceController
{
    private const STAFF = "FROM employees e WHERE e.tenant_id = ? AND e.staff_role <> 'admin'";

    /** One day, everybody. */
    public function index(Request $r): void
    {
        $day = (string)$r->query('date', ''); if (!Vv::isDate($day)) $day = date('Y-m-d'); $w = self::STAFF . " AND (e.status = 'active' OR EXISTS (SELECT 1 FROM hr_attendance x WHERE x.employee_id = e.id AND x.date = ?))"; $p = [Vv::tenant(), $day];
        if ($q = trim((string)$r->query('search', ''))) { $w .= ' AND e.name LIKE ?'; $p[] = Vv::like($q); }
        $rows = Database::fetchAll("SELECT e.id, e.name, e.staff_role, e.date_of_joining $w ORDER BY e.name, e.id", $p); $have = [];
        foreach (Database::fetchAll('SELECT * FROM hr_attendance WHERE tenant_id = ? AND date = ?', [Vv::tenant(), $day]) as $a) $have[(int)$a['employee_id']] = $a;
        $leave = Punches::onLeave($day, $day); $counts = ['all' => count($rows), 'here' => 0, 'absent' => 0, 'late' => 0, 'leave' => 0]; $out = [];
        foreach ($rows as $e) {
            $id = (int)$e['id']; $a = $have[$id] ?? null; $s = Punches::state($a, $day, $leave[$id][$day] ?? null, $e['date_of_joining']); $x = ['id' => $id, 'name' => $e['name'], 'staff_role' => $e['staff_role'], 'state' => $s, 'leave' => $leave[$id][$day] ?? null, 'office' => (string)($a['boundary_name'] ?? ''), 'manual' => ($a['source'] ?? '') === 'manual'] + Punches::format($a);
            $in = ['here' => in_array($s, ['working', 'present', 'half'], true), 'absent' => $s === 'absent', 'late' => $x['late'] > 0 || $x['lunch_over'] > 0, 'leave' => $s === 'leave' || $s === 'half']; foreach ($in as $k => $v) $counts[$k] += $v ? 1 : 0;
            $tab = (string)$r->query('tab', 'all'); if (isset($in[$tab]) && !$in[$tab]) continue; $out[] = $x;
        }
        $n = count($out);
        Response::paginated($out, ['page' => 1, 'per_page' => max($n, 1), 'total' => $n, 'total_pages' => 1], 200, ['date' => $day, 'day_off' => Punches::dayOff($day), 'counts' => $counts, 'office_set' => (bool)Punches::offices(), 'rules' => Punches::rules()]);
    }

    /** @return array{0:string,1:string} first and last day of the month asked for */
    private static function month(Request $r): array { $m = (string)$r->query('month', ''); if (!preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $m)) $m = date('Y-m'); return ["$m-01", date('Y-m-t', strtotime("$m-01"))]; }

    /** One month, a line for each person: the numbers behind the salary. */
    public function monthly(Request $r): void
    {
        [$from, $to] = self::month($r); $have = []; $end = min($to, date('Y-m-d'));
        foreach (Database::fetchAll('SELECT * FROM hr_attendance WHERE tenant_id = ? AND date BETWEEN ? AND ?', [Vv::tenant(), $from, $to]) as $a) $have[(int)$a['employee_id']][$a['date']] = $a;
        $leave = Punches::onLeave($from, $to); $out = [];
        foreach (Database::fetchAll('SELECT e.id, e.name, e.staff_role, e.status, e.date_of_joining ' . self::STAFF . ' ORDER BY e.name, e.id', [Vv::tenant()]) as $e) {
            $id = (int)$e['id']; if ($e['status'] !== 'active' && !isset($have[$id])) continue;
            $x = ['id' => $id, 'name' => $e['name'], 'staff_role' => $e['staff_role'], 'present' => 0.0, 'absent' => 0, 'leave' => 0.0, 'late_days' => 0, 'late_minutes' => 0, 'lunch_over_days' => 0, 'lunch_over' => 0, 'hours' => 0.0, 'no_out' => 0];
            for ($d = $from; $d <= $end; $d = Vv::addDays($d, 1)) {
                $a = $have[$id][$d] ?? null; $l = $leave[$id][$d] ?? null; $s = Punches::state($a, $d, $l, $e['date_of_joining']);
                if ($s === 'present' || $s === 'working') $x['present']++; elseif ($s === 'half') { $x['present'] += 0.5; $x['leave'] += 0.5; } elseif ($s === 'leave') $x['leave']++; elseif ($s === 'absent' && $e['status'] === 'active') $x['absent']++;
                if (!$a) continue;
                if ($a['late_minutes'] > 0) { $x['late_days']++; $x['late_minutes'] += (int)$a['late_minutes']; }
                if ($a['lunch_over'] > 0) { $x['lunch_over_days']++; $x['lunch_over'] += (int)$a['lunch_over']; }
                $x['hours'] = round($x['hours'] + (float)$a['hours_worked'], 2); if ($a['check_in'] && !$a['check_out'] && $d < date('Y-m-d')) $x['no_out']++;
            }
            $out[] = $x;
        }
        $work = 0; for ($d = $from; $d <= $end; $d = Vv::addDays($d, 1)) if (Punches::dayOff($d) === null) $work++;
        Response::success(['month' => substr($from, 0, 7), 'working_days' => $work, 'staff' => $out]);
    }

    /** One person's month, day by day. */
    public function person(Request $r): void
    {
        $e = Vv::find('employees', (int)$r->param('id'), 'Employee'); [$from, $to] = self::month($r); $id = (int)$e['id'];
        $have = array_column(Database::fetchAll('SELECT * FROM hr_attendance WHERE tenant_id = ? AND employee_id = ? AND date BETWEEN ? AND ?', [Vv::tenant(), $id, $from, $to]), null, 'date'); $leave = Punches::onLeave($from, $to)[$id] ?? []; $days = [];
        for ($d = min($to, date('Y-m-d')); $d >= $from; $d = Vv::addDays($d, -1)) $days[] = ['date' => $d, 'state' => Punches::state($have[$d] ?? null, $d, $leave[$d] ?? null, $e['date_of_joining']), 'leave' => $leave[$d] ?? null, 'day_off' => Punches::dayOff($d), 'manual' => ($have[$d]['source'] ?? '') === 'manual'] + Punches::format($have[$d] ?? null);
        Response::success(['id' => $id, 'name' => $e['name'], 'staff_role' => $e['staff_role'], 'month' => substr($from, 0, 7), 'days' => $days]);
    }

    /** A forgotten punch, put right by the office. The note says why, and the day is marked as corrected. */
    public function correct(Request $r): void
    {
        $b = $r->body(); $e = Vv::id($b, 'employee_id', 'the staff', true); Vv::find('employees', $e, 'Employee'); $day = Vv::date($b, 'date', 'Date', true); if ($day > date('Y-m-d')) Vv::fail('date', 'Date cannot be after today');
        if ($e === Vv::employeeId($r)) Response::error('Somebody else corrects your own attendance', 403);
        $note = Vv::text($b, 'note', 'Reason', 255, true); $new = []; $last = null; $lastWord = '';
        foreach (Punches::PUNCHES as $k => $col) {
            $t = Vv::text($b, $k, Punches::WORDS[$k], 5); if ($t !== '' && !preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $t)) Vv::fail($k, Punches::WORDS[$k] . ' must be a time like 09:30');
            $new[$col] = $t === '' ? null : "$day $t:00"; if ($t === '') continue;
            if ($new[$col] > date('Y-m-d H:i:s')) Vv::fail($k, Punches::WORDS[$k] . ' cannot be later than now');
            if ($last !== null && $new[$col] <= $last) Vv::fail($k, Punches::WORDS[$k] . " must be after $lastWord"); $last = $new[$col]; $lastWord = Punches::WORDS[$k];
        }
        if (!$new['check_in'] && $last !== null) Vv::fail('in', 'Morning in is needed'); if ($new['lunch_in'] && !$new['lunch_out']) Vv::fail('lunch_out', 'Lunch out is needed');
        Vv::save(function () use ($r, $e, $day, $new, $note): void {
            $old = Database::fetch('SELECT * FROM hr_attendance WHERE tenant_id = ? AND employee_id = ? AND date = ? FOR UPDATE', [Vv::tenant(), $e, $day]);
            $row = $new + Punches::sums($new) + ['status' => $new['check_in'] ? 'present' : 'absent', 'source' => 'manual', 'note' => $note, 'marked_by' => Vv::userId($r)];
            if ($old) Database::update('hr_attendance', $row, ['id' => (int)$old['id']]); else Database::insert('hr_attendance', ['tenant_id' => Vv::tenant(), 'employee_id' => $e, 'date' => $day] + $row);
            Vv::audit($r, 'correct', 'hr_attendance', $old ? (int)$old['id'] : null, $old, $row);
        });
        Response::success(null, 'Attendance corrected');
    }

    // ── Office location and holidays ──────────────────────────────────────────

    public function offices(Request $r): void { Response::success(['offices' => array_map(static fn(array $b): array => ['id' => (int)$b['id'], 'name' => $b['name'], 'latitude' => (float)$b['latitude'], 'longitude' => (float)$b['longitude'], 'radius_m' => (int)$b['radius_m']], Database::fetchAll("SELECT * FROM attendance_boundaries WHERE tenant_id = ? AND status = 'active' ORDER BY name, id", [Vv::tenant()])), 'holidays' => array_map(static fn(array $h): array => ['id' => (int)$h['id']] + $h, Database::fetchAll('SELECT id, holiday_on, name FROM holidays WHERE tenant_id = ? AND holiday_on >= ? ORDER BY holiday_on', [Vv::tenant(), date('Y-01-01')]))]); }

    public function saveOffice(Request $r): void
    {
        $b = $r->body(); $id = (int)$r->param('id'); $old = $id ? Vv::find('attendance_boundaries', $id, 'Office') : null; [$lat, $lng] = Vv::latLng($b); if ($lat === null) Vv::fail('latitude', 'Choose the place on the map');
        $new = ['name' => Vv::text($b, 'name', 'Name', 150, true), 'latitude' => $lat, 'longitude' => $lng, 'radius_m' => (int)Vv::number($b, 'radius_m', 'Distance', 30, 2000), 'status' => 'active'];
        Vv::save(function () use ($r, $id, $old, $new): void { if ($old) Database::update('attendance_boundaries', $new, ['id' => $id]); else $id = Database::insert('attendance_boundaries', ['tenant_id' => Vv::tenant()] + $new); Vv::audit($r, $old ? 'update' : 'create', 'attendance_boundaries', $id, $old, $new); });
        Response::success(null, 'Office saved', $old ? 200 : 201);
    }

    public function removeOffice(Request $r): void
    {
        $id = (int)$r->param('id'); $o = Vv::find('attendance_boundaries', $id, 'Office');
        Vv::save(function () use ($r, $id, $o): void { Database::update('attendance_boundaries', ['status' => 'inactive'], ['id' => $id]); Vv::audit($r, 'remove', 'attendance_boundaries', $id, $o); });
        Response::success(null, 'Office removed');
    }

    public function saveHoliday(Request $r): void
    {
        $b = $r->body(); $on = Vv::date($b, 'holiday_on', 'Date', true); $name = Vv::text($b, 'name', 'Name', 120, true);
        Database::execute('INSERT INTO holidays (tenant_id, holiday_on, name) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)', [Vv::tenant(), $on, $name]); Vv::audit($r, 'create', 'holidays', null, null, ['holiday_on' => $on, 'name' => $name]);
        Response::success(null, 'Holiday saved', 201);
    }

    public function removeHoliday(Request $r): void { $id = (int)$r->param('id'); $h = Vv::find('holidays', $id, 'Holiday'); Database::execute('DELETE FROM holidays WHERE id = ? AND tenant_id = ?', [$id, Vv::tenant()]); Vv::audit($r, 'delete', 'holidays', $id, $h); Response::success(null, 'Holiday removed'); }

    // ── My own, for everybody with a login ────────────────────────────────────

    private static function self(Request $r): int { return Vv::employeeId($r) ?? Response::error('This login has no staff record, so it has no attendance.', 403); }

    public function me(Request $r): void { Response::success(self::mine(self::self($r))); }

    public static function mine(int $me): array
    {
        $a = Punches::row($me);
        return ['today' => Punches::format($a), 'next' => Punches::next($a), 'offices' => Punches::offices(), 'days' => array_map(static fn(array $x): array => ['date' => $x['date'], 'status' => $x['status']] + Punches::format($x), Database::fetchAll('SELECT * FROM hr_attendance WHERE tenant_id = ? AND employee_id = ? AND date < ? ORDER BY date DESC LIMIT 14', [Vv::tenant(), $me, date('Y-m-d')]))];
    }

    public function punch(Request $r): void
    {
        $b = $r->body(); $kind = Vv::oneOf($b, 'punch', 'the punch', array_keys(Punches::PUNCHES)); $a = Punches::punch($r, self::self($r), $kind, $b);
        Response::success(['today' => Punches::format($a), 'next' => Punches::next($a)], Punches::WORDS[$kind] . ' saved at ' . date('g:i a'));
    }
}
