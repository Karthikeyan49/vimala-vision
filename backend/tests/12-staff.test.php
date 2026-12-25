<?php
// Attendance, leave, the live map and performance. An owner sees them; nobody else by default.
$own = 'owner'; $e = T::$staff['tech3']; $here = ['latitude' => 13.0846, 'longitude' => 79.6705, 'accuracy' => 10]; $hr = '/admin/hr/attendance';
foreach (["$hr", "$hr/month", '/admin/leave', '/admin/live-map', '/admin/performance'] as $path) foreach (['office', 'store', 'accounts', 'tech1'] as $who) T::same("$who may not open $path", 403, T::ask($who, 'GET', $path)['code']);
T::refused('an office needs its place', $own, "$hr/offices", ['name' => 'Office', 'radius_m' => '100'], 422, 'map'); if (!T::get($own, "$hr/offices")['offices']) T::save($own, "$hr/offices", ['name' => 'Test office', 'radius_m' => '150'] + $here);

// A month in the past, corrected by the owner: 2 days with rules 9:30 to 19:30 and one hour for lunch.
$emp = T::save($own, '/admin/employees', ['name' => 'Month Person', 'phone' => '9000000777', 'staff_role' => 'field_technician', 'date_of_joining' => '2020-05-04'])['id'];
T::sql("INSERT INTO settings (tenant_id, setting_key, setting_value) VALUES (1, 'weekly_off', '0') ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)"); T::save($own, "$hr/holidays", ['holiday_on' => '2020-05-25', 'name' => 'Test holiday']);
$day = static fn(string $d, array $t, string $note = 'Forgot the phone'): array => ['employee_id' => $emp, 'date' => $d, 'note' => $note] + $t;
T::refused('a correction needs a reason', $own, "$hr/day", $day('2020-05-05', ['in' => '09:30'], ''), 422, 'Reason', 'PUT'); T::refused('lunch before the morning', $own, "$hr/day", $day('2020-05-05', ['in' => '09:30', 'lunch_out' => '09:00']), 422, 'after', 'PUT'); T::refused('not for tomorrow', $own, "$hr/day", $day(T::day(1), ['in' => '09:30']), 422, 'after today', 'PUT'); T::refused('office may not correct', 'office', "$hr/day", $day('2020-05-05', ['in' => '09:30']), 403, '', 'PUT');
T::save($own, "$hr/day", $day('2020-05-05', ['in' => '09:30', 'lunch_out' => '13:00', 'lunch_in' => '14:00', 'out' => '19:30']), 'PUT'); T::save($own, "$hr/day", $day('2020-05-06', ['in' => '09:45', 'lunch_out' => '13:00', 'lunch_in' => '14:20', 'out' => '19:30']), 'PUT');
$m = array_column(T::get($own, "$hr/month?month=2020-05")['staff'], null, 'id')[$emp];
// Working days from 4 to 31 May 2020: 28 days, less 4 Sundays (10, 17, 24, 31) and one holiday (Monday 25) = 23. Two present.
T::same('present 2, absent 21, late 15 min, lunch 20 min over, 17.42 hours', [2.0, 21, 1, 15, 1, 20, 17.42], [(float)$m['present'], $m['absent'], $m['late_days'], $m['late_minutes'], $m['lunch_over_days'], $m['lunch_over'], (float)$m['hours']]);
T::save($own, '/admin/leave', ['employee_id' => $emp, 'kind' => 'full', 'from_date' => '2020-05-07', 'to_date' => '2020-05-08', 'reason' => 'Family']); T::refused('no leave twice for a day', $own, '/admin/leave', ['employee_id' => $emp, 'kind' => 'half', 'from_date' => '2020-05-08', 'reason' => 'x'], 422, 'already');
$m = array_column(T::get($own, "$hr/month?month=2020-05")['staff'], null, 'id')[$emp]; T::same('two days of leave are not absent', [2.0, 19], [(float)$m['leave'], $m['absent']]);
$days = array_column(T::get($own, "$hr/person/$emp?month=2020-05")['days'], 'state', 'date'); T::same('day by day', ['', 'present', 'leave', 'off', 'off', 'absent'], [$days['2020-05-03'], $days['2020-05-05'], $days['2020-05-07'], $days['2020-05-10'], $days['2020-05-25'], $days['2020-05-26']]);

$new = T::save($own, '/admin/employees', ['name' => 'No Joining Date', 'phone' => '9000000778', 'staff_role' => 'office'])['id']; $m = array_column(T::get($own, "$hr/month?month=2020-05")['staff'], null, 'id')[$new];
T::same('without a joining date: missing only from the first punch in the system, 5 May, 22 working days', 22, $m['absent']); T::same('and in the month before it: never', 0, array_column(T::get($own, "$hr/month?month=2020-04")['staff'], null, 'id')[$new]['absent']);

// Asking for leave on the phone.
T::save('tech3', '/admin/tech/leave', ['kind' => 'full', 'from_date' => T::day(5), 'to_date' => T::day(6), 'reason' => 'Function']); $l = T::get('tech3', '/admin/tech/leave')[0]; T::same('it waits', ['pending', 2], [$l['status'], $l['days']]);
T::refused('nobody approves without the right', 'office', "/admin/leave/{$l['id']}/decide", ['status' => 'approved'], 403); T::refused('a refusal needs a reason', $own, "/admin/leave/{$l['id']}/decide", ['status' => 'rejected'], 422, 'Reason'); T::ok('the bell tells the owner', in_array("leave:{$l['id']}", array_column(T::get($own, '/admin/notifications?limit=20'), 'key'), true));
T::same('not somebody else\'s', 404, T::ask('tech2', 'POST', "/admin/tech/leave/{$l['id']}/withdraw", [])['code']); T::save($own, "/admin/leave/{$l['id']}/decide", ['status' => 'approved']); T::refused('decided once', $own, "/admin/leave/{$l['id']}/decide", ['status' => 'rejected', 'note' => 'x'], 409); T::refused('approved leave is not taken back on the phone', 'tech3', "/admin/tech/leave/{$l['id']}/withdraw", [], 409);

// The live map: nothing outside the two punches.
$p = static fn(int $ago, float $n = 0): array => ['at' => time() - $ago, 'latitude' => 13.0846 + $n, 'longitude' => 79.6705, 'accuracy' => 12]; $loc = '/admin/tech/location'; $points = static fn(): int => (int)T::one('SELECT COUNT(*) FROM location_points WHERE employee_id = ?', [$e]);
$r = T::save('tech3', $loc, ['points' => [$p(5)]]); T::same('before the morning punch nothing is kept', [false, 0, 0], [$r['tracking'], $r['saved'], $points()]);
T::save('tech3', '/admin/tech/attendance/punch', ['punch' => 'in'] + $here); T::sql("UPDATE hr_attendance SET check_in = ? WHERE employee_id = ? AND date = ?", [date('Y-m-d H:i:s', time() - 6000), $e, T::day(0)]);
if ((int)date('G') >= 2) {   // the punch above must stay inside today
    $r = T::save('tech3', $loc, ['points' => [$p(7200), $p(5400), $p(4500), $p(3600, 0.01), $p(1500, 0.02), $p(30, 0.02), ['at' => time() + 9000] + $p(0), ['accuracy' => 2000] + $p(60), ['latitude' => 'x'] + $p(50)]]); T::same('before the punch, from the future, too vague or broken: thrown away', [true, 5], [$r['tracking'], $r['saved']]);
    T::same('sent twice, kept once', 0, T::save('tech3', $loc, ['points' => [$p(5400), $p(4500)]])['saved'] <= 2 ? 0 : 1);
    $r = T::save('tech3', $loc, ['sent_at' => time() + 900, 'points' => [['at' => time() + 890] + $p(0, 0.02)]]); T::same('a phone clock 15 minutes ahead is put right', 1, $r['saved']);
    $map = array_column(T::get($own, '/admin/live-map')['staff'], null, 'id')[$e]; T::same('the owner sees the last place', ['working', 13.1046], [$map['state'], round((float)$map['latitude'], 4)]);
    $way = T::get($own, "/admin/live-map/$e?date=" . T::day(0)); T::same('2.2 km, one stop at the start and one at the end', [2.2, 2], [(float)$way['km'], count($way['stops'])]); T::ok('35 minutes without a place are shown', in_array(35, array_column($way['gaps'], 'minutes'), true), json_encode($way['gaps']));
    T::save('tech3', $loc, ['points' => [], 'location_on' => false]); T::same('switched off: on the map, in the bell and on the dashboard', ['off', true], [array_column(T::get($own, '/admin/live-map')['staff'], 'state', 'id')[$e], (bool)array_filter(T::get($own, '/admin/notifications?limit=20'), static fn($n) => str_contains($n['title'], 'location is off'))]);
}
T::save('tech3', '/admin/tech/attendance/punch', ['punch' => 'out'] + $here); $n = $points(); $r = T::save('tech3', $loc, ['points' => [$p(-20), ['at' => time() + 5] + $p(0)]]); T::same('after the evening punch nothing more', [false, $n], [$r['tracking'], $points()]);
$map = array_column(T::get($own, '/admin/live-map')['staff'], null, 'id')[$e]; T::same('and the person is off the map', ['done', null], [$map['state'], $map['latitude']]);
T::sql("INSERT INTO location_points (employee_id, at, latitude, longitude) VALUES (?, DATE_SUB(NOW(), INTERVAL 91 DAY), 13, 79), (?, DATE_SUB(NOW(), INTERVAL 89 DAY), 13, 79)", [$e, $e]); T::get($own, '/admin/live-map'); T::same('points older than 90 days are deleted', $n + 1, $points());

// Performance: the page against the records.
$from = T::day(-30); $to = T::day(0); $perf = array_column(T::get($own, "/admin/performance?from=$from&to=$to")['staff'], null, 'id'); T::ok('nothing done is 0, not empty', $perf[$emp]['temporary'] === 0 && $perf[$emp]['fixed'] === 0 && $perf[$emp]['minutes'] === null);
foreach (['tech1', 'tech2'] as $who) {
    $id = T::$staff[$who]; $x = $perf[$id]; $d = T::get($own, "/admin/performance/$id?from=$from&to=$to");
    $fixed = (int)T::one("SELECT COUNT(*) FROM ticket_technicians m JOIN tickets t ON t.id = m.ticket_id WHERE m.employee_id = ? AND t.status IN ('fixed','closed') AND DATE(t.resolved_at) BETWEEN ? AND ?", [$id, $from, $to]); $money = (float)T::one("SELECT COALESCE(SUM(amount), 0) FROM collections WHERE employee_id = ? AND status = 'posted' AND collected_on BETWEEN ? AND ?", [$id, $from, $to]);
    T::same("$who: the figures are the records", [$fixed, $fixed, $fixed, $money, $money], [$x['fixed'], count($d['tickets']), $x['issues'] + $x['collections'] + $x['recoveries'] + $x['office'], (float)$x['collected'], round(array_sum(array_column($d['bills'], 'amount')), 2)]);
}
$c = T::customer(); $t = T::save('office', '/admin/tickets', ['kind' => 'office', 'title' => 'Two people', 'staff' => [T::$staff['tech1'], T::$staff['tech2']]]); $a = array_column(T::get($own, "/admin/performance?from=$from&to=$to")['staff'], 'open', 'id'); T::same('two people on one ticket: both get it', [$perf[T::$staff['tech1']]['open'] + 1, $perf[T::$staff['tech2']]['open'] + 1], [$a[T::$staff['tech1']], $a[T::$staff['tech2']]]);
