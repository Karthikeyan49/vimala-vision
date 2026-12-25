<?php
declare(strict_types=1);

/**
 * Staff: Live map. The phone sends where it is only between the morning and the evening punch; anything else is thrown
 * away here as well, whatever the phone says. Points are deleted after 90 days.
 */
class AdminLiveMapController
{
    public const KEEP_DAYS = 90;
    /** Places this far apart or less, for this long, are one stop. */
    private const STOP_M = 80; private const STOP_MIN = 10;

    /** From the phone. Points taken without a connection come later, with the time they were taken. */
    public function store(Request $r): void
    {
        $me = Vv::employeeId($r) ?? Response::error('This login has no staff record. Tell the office.', 403); $b = $r->body(); $a = Punches::row($me);
        if (!$a || !$a['check_in']) Response::success(['tracking' => false, 'saved' => 0]);
        $from = $a['check_in']; $to = $a['check_out'] ?? date('Y-m-d H:i:s', time() + 60); $on = !array_key_exists('location_on', $b) || Vv::flag($b, 'location_on'); $points = array_slice(is_array($b['points'] ?? null) ? $b['points'] : [], 0, 500); $n = 0; $last = null;
        // A phone whose clock is wrong says when it sent this; its times are moved by the difference.
        $shift = is_numeric($b['sent_at'] ?? null) && abs(time() - (int)$b['sent_at']) > 30 ? time() - (int)$b['sent_at'] : 0;
        Vv::save(function () use ($me, $a, $points, $from, $to, $on, $shift, &$n, &$last): void {
            foreach ($points as $x) {
                if (!is_array($x) || !is_numeric($x['at'] ?? null)) continue; $at = date('Y-m-d H:i:s', (int)$x['at'] + $shift); if ($at < $from || $at > $to) continue;
                if (!is_numeric($x['latitude'] ?? null) || !is_numeric($x['longitude'] ?? null) || abs((float)$x['latitude']) > 90 || abs((float)$x['longitude']) > 180) continue;
                $acc = is_numeric($x['accuracy'] ?? null) ? min(65000, max(0, (int)$x['accuracy'])) : null; if ($acc !== null && $acc > 300) continue;
                $row = ['latitude' => round((float)$x['latitude'], 7), 'longitude' => round((float)$x['longitude'], 7), 'accuracy' => $acc, 'at' => $at];
                $n += Database::execute('INSERT IGNORE INTO location_points (tenant_id, employee_id, at, latitude, longitude, accuracy) VALUES (?, ?, ?, ?, ?, ?)', [Vv::tenant(), $me, $at, $row['latitude'], $row['longitude'], $acc]) ? 1 : 0; if (!$last || $at > $last['at']) $last = $row;
            }
            if ($a['check_out']) return;
            $have = Database::fetch('SELECT at FROM location_state WHERE employee_id = ? FOR UPDATE', [$me]);
            if ($last && $have && $have['at'] !== null && $have['at'] > $last['at']) $last = null;
            Database::execute('INSERT INTO location_state (employee_id, tenant_id, latitude, longitude, accuracy, at, location_on) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE latitude = COALESCE(VALUES(latitude), latitude), longitude = COALESCE(VALUES(longitude), longitude), accuracy = COALESCE(VALUES(accuracy), accuracy), at = COALESCE(VALUES(at), at), location_on = VALUES(location_on)', [$me, Vv::tenant(), $last['latitude'] ?? null, $last['longitude'] ?? null, $last['accuracy'] ?? null, $last['at'] ?? null, $on ? 1 : 0]);
        });
        Response::success(['tracking' => $a['check_out'] === null, 'saved' => $n]);
    }

    /** Old points go when the map is opened: no timer on the server is needed. */
    private static function clean(): void { Database::execute('DELETE FROM location_points WHERE tenant_id = ? AND at < DATE_SUB(NOW(), INTERVAL ' . self::KEEP_DAYS . ' DAY) LIMIT 20000', [Vv::tenant()]); }

    public function index(Request $r): void
    {
        self::clean(); $off = array_column(Punches::locationOff(), null, 'id'); $out = [];
        foreach (Database::fetchAll("SELECT e.id, e.name, e.phone, a.check_in, a.check_out, a.lunch_out, a.lunch_in, s.latitude, s.longitude, s.accuracy, s.at, (SELECT COUNT(*) FROM ticket_technicians m JOIN tickets t ON t.id = m.ticket_id WHERE m.employee_id = e.id AND t.status IN " . Tickets::OPEN . ") AS open_n
                FROM employees e LEFT JOIN hr_attendance a ON a.employee_id = e.id AND a.date = CURDATE() LEFT JOIN location_state s ON s.employee_id = e.id AND DATE(s.at) = CURDATE() WHERE e.tenant_id = ? AND e.status = 'active' AND e.staff_role = 'field_technician' ORDER BY e.name, e.id", [Vv::tenant()]) as $e) {
            $id = (int)$e['id']; $state = !$e['check_in'] ? 'not_in' : ($e['check_out'] ? 'done' : (isset($off[$id]) ? 'off' : ($e['lunch_out'] && !$e['lunch_in'] ? 'lunch' : ($e['at'] ? 'working' : 'waiting'))));
            // After the evening punch nobody is on the map.
            $see = $e['check_in'] && !$e['check_out'] && $e['latitude'] !== null;
            $out[] = ['id' => $id, 'name' => $e['name'], 'phone' => $e['phone'], 'state' => $state, 'in' => $e['check_in'], 'out' => $e['check_out'], 'latitude' => $see ? (float)$e['latitude'] : null, 'longitude' => $see ? (float)$e['longitude'] : null, 'accuracy' => $see && $e['accuracy'] !== null ? (int)$e['accuracy'] : null, 'at' => $see ? $e['at'] : null, 'open' => (int)$e['open_n']];
        }
        Response::success(['staff' => $out, 'offices' => Punches::offices(), 'keep_days' => self::KEEP_DAYS]);
    }

    /** The way of one person on one day. */
    public function route(Request $r): void
    {
        $id = (int)$r->param('id'); $e = Vv::find('employees', $id, 'Employee'); $day = (string)$r->query('date', ''); if (!Vv::isDate($day)) $day = date('Y-m-d'); $a = Punches::row($id, $day);
        $points = array_map(static fn(array $p): array => ['at' => $p['at'], 'latitude' => (float)$p['latitude'], 'longitude' => (float)$p['longitude'], 'accuracy' => $p['accuracy'] === null ? null : (int)$p['accuracy']], Database::fetchAll('SELECT at, latitude, longitude, accuracy FROM location_points WHERE tenant_id = ? AND employee_id = ? AND at >= ? AND at < ? ORDER BY at', [Vv::tenant(), $id, "$day 00:00:00", Vv::addDays($day, 1) . ' 00:00:00']));
        $done = array_map(static fn(array $t): array => ['id' => (int)$t['id'], 'ticket_number' => $t['ticket_number'], 'title' => $t['title'], 'customer_name' => $t['name'], 'at' => $t['resolved_at'], 'latitude' => $t['finish_lat'] === null ? null : (float)$t['finish_lat'], 'longitude' => $t['finish_lng'] === null ? null : (float)$t['finish_lng']],
            Database::fetchAll('SELECT t.id, t.ticket_number, t.title, t.resolved_at, t.finish_lat, t.finish_lng, c.name FROM ticket_technicians m JOIN tickets t ON t.id = m.ticket_id LEFT JOIN customers c ON c.id = t.customer_id WHERE m.employee_id = ? AND t.tenant_id = ? AND t.resolved_at >= ? AND t.resolved_at < ? ORDER BY t.resolved_at', [$id, Vv::tenant(), "$day 00:00:00", Vv::addDays($day, 1) . ' 00:00:00']));
        Response::success(['id' => $id, 'name' => $e['name'], 'phone' => $e['phone'], 'date' => $day, 'punches' => Punches::format($a), 'points' => $points, 'km' => self::km($points), 'stops' => self::stops($points), 'gaps' => self::gaps($points, $a), 'finished' => $done, 'offices' => Punches::offices()]);
    }

    private static function metres(array $a, array $b): float { return Mptv::distanceKm($a['latitude'], $a['longitude'], $b['latitude'], $b['longitude']) * 1000; }

    /** A phone on a table still jumps a few metres: only steps longer than its own error count. */
    public static function km(array $points): float
    {
        $sum = 0.0; $at = $points[0] ?? null;
        foreach ($points as $p) { $m = self::metres($at, $p); if ($m >= max(25, (int)($p['accuracy'] ?? 0))) { $sum += $m; $at = $p; } }
        return round($sum / 1000, 1);
    }

    public static function stops(array $points): array
    {
        $out = []; $n = count($points);
        for ($i = 0; $i < $n;) {
            $j = $i; while ($j + 1 < $n && self::metres($points[$i], $points[$j + 1]) <= self::STOP_M) $j++;
            $min = (int)round((strtotime($points[$j]['at']) - strtotime($points[$i]['at'])) / 60);
            if ($min >= self::STOP_MIN) $out[] = ['from' => $points[$i]['at'], 'to' => $points[$j]['at'], 'minutes' => $min, 'latitude' => $points[$i]['latitude'], 'longitude' => $points[$i]['longitude']];
            $i = $j + 1;
        }
        return $out;
    }

    /** Times at work without any place for 20 minutes or more: location off, no battery, or the app was closed. */
    private static function gaps(array $points, ?array $a): array
    {
        if (!$a || !$a['check_in']) return []; $end = $a['check_out'] ?? (($a['date'] === date('Y-m-d')) ? date('Y-m-d H:i:s') : null); $t = $a['check_in']; $out = [];
        foreach ([...array_column($points, 'at'), ...($end ? [$end] : [])] as $at) { $min = (int)round((strtotime($at) - strtotime($t)) / 60); if ($min >= 20) $out[] = ['from' => $t, 'to' => $at, 'minutes' => $min]; $t = max($t, $at); }
        return $out;
    }
}
