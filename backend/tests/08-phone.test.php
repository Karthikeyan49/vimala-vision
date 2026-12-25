<?php
// The technician's phone: own work only, punches only at the office, and finishing a job with what was used.
$me = T::$staff['tech1']; $here = ['latitude' => 13.0846, 'longitude' => 79.6705, 'accuracy' => 12];
T::refused('no office set: no punch', 'tech1', '/admin/tech/attendance/punch', ['punch' => 'in'] + $here, 409, 'not set yet');
T::sql("INSERT INTO attendance_boundaries (name, latitude, longitude, radius_m) VALUES ('Test office', 13.0846, 79.6705, 150)");
T::refused('1 km away: no punch', 'tech1', '/admin/tech/attendance/punch', ['punch' => 'in', 'latitude' => 13.0946] + $here, 409, 'km from Test office');
T::refused('without a location: no punch', 'tech1', '/admin/tech/attendance/punch', ['punch' => 'in'], 422, 'location');
T::refused('a phone that is not sure of its place: no punch', 'tech1', '/admin/tech/attendance/punch', ['punch' => 'in', 'accuracy' => 900] + $here, 422, 'Step outside');
T::refused('lunch before the morning: no', 'tech1', '/admin/tech/attendance/punch', ['punch' => 'lunch_out'] + $here, 409, 'Morning in first');
foreach (['in' => 'lunch_out', 'lunch_out' => 'lunch_in', 'lunch_in' => 'out', 'out' => null] as $p => $next) T::same("punch $p, then " . ($next ?? 'nothing'), $next, T::save('tech1', '/admin/tech/attendance/punch', ['punch' => $p] + $here)['next'][0] ?? null);
T::refused('the same punch twice', 'tech1', '/admin/tech/attendance/punch', ['punch' => 'out'] + $here, 409, 'saved already');
$sum = Punches::sums(['check_in' => '2026-06-01 09:42:00', 'lunch_out' => '2026-06-01 13:00:00', 'lunch_in' => '2026-06-01 14:25:00', 'check_out' => '2026-06-01 19:30:00'], ['start' => 570, 'grace' => 0, 'end' => 1170, 'lunch' => 60]);
T::same('12 minutes late, 25 minutes over lunch, 8.38 hours', [12, 25, 0, 8.38], array_values($sum));

$c = T::customer(['make' => 'Old make', 'mac' => 'C0:00:00:00:00:01', 'technology' => 'EPON']); $kid = $c['connections'][0]['id'];
$mine = T::save('office', '/admin/tickets', ['kind' => 'issue', 'connection_id' => $kid, 'problem' => 'Red light', 'staff' => [$me]]);
$other = T::save('office', '/admin/tickets', ['kind' => 'office', 'title' => 'Not mine', 'staff' => [T::$staff['tech2']]]);
T::ok('today shows my ticket and not the other', in_array($mine['id'], $ids = array_column(T::get('tech1', '/admin/tech/today')['tickets'], 'id'), true) && !in_array($other['id'], $ids, true));
foreach (['GET /admin/tech/tickets/' . $other['id'], 'POST /admin/tech/tickets/' . $other['id'] . '/accept', 'POST /admin/tech/tickets/' . $other['id'] . '/finish'] as $x) { [$m, $p] = explode(' ', $x); T::same("$m of somebody else's ticket", 404, T::ask('tech1', $m, $p, [])['code']); }
foreach (['/admin/tickets', '/admin/customers', '/admin/collections', '/admin/lookup/customer', '/admin/search?q=test', '/admin/products', '/admin/employees'] as $p) T::same("a technician may not open $p", 403, T::ask('tech1', 'GET', $p)['code']);
T::same('the office has no phone app', 403, T::ask('office', 'GET', '/admin/tech/today')['code']);
T::same('accepted on the phone', 'accepted', T::save('tech1', "/admin/tech/tickets/{$mine['id']}/accept")['status']);

$ont = T::save('store', '/admin/products', ['name' => 'Phone ONT', 'type' => 'ONT', 'kind' => 'returnable', 'unit' => 'Piece', 'buy_price' => '800', 'price' => '1180', 'gst_rate' => '18']);
$cord = T::save('store', '/admin/products', ['name' => 'Phone cord', 'type' => 'Patch cord', 'kind' => 'customer', 'unit' => 'Piece', 'buy_price' => '30', 'price' => '45', 'gst_rate' => '18']);
T::save('store', "/admin/products/{$ont['id']}/stock", ['why' => 'opening', 'make' => 'New make', 'macs' => ['C0:00:00:00:00:02', 'C0:00:00:00:00:03']]); T::save('store', "/admin/products/{$cord['id']}/stock", ['why' => 'opening', 'quantity' => 10]);
T::save('tech1', '/admin/tech/items/ask', ['ticket_id' => $mine['id'], 'items' => [['product_id' => $ont['id'], 'qty' => 1], ['product_id' => $cord['id'], 'qty' => 1]]]);
$in = array_values(array_filter(T::get('store', '/admin/indents?status=requested'), static fn($i) => $i['ticket_id'] === $mine['id']))[0];
T::same('the store sees who asked and for whom', ['Tech1 Test', $c['name']], [$in['staff'], $in['customer_name']]);
T::save('store', "/admin/indents/{$in['id']}/issue", ['items' => [['product_id' => $ont['id'], 'qty' => 1, 'mac' => 'C00000000002'], ['product_id' => $cord['id'], 'qty' => 1]]]);
$held = T::get('tech1', '/admin/tech/materials')['held']; $u = array_values(array_filter($held, static fn($h) => $h['mac'] === 'C0:00:00:00:00:02'))[0]; T::ok('the ONT is with me, by its MAC', $u['machine_id'] > 0);
$free = (int)T::one("SELECT id FROM machines WHERE mac_address = 'C0:00:00:00:00:03'");
foreach (['issue', 'power'] as $p) T::same("$p photo from the phone", 201, T::ask('tech1', 'POST', "/admin/tech/tickets/{$mine['id']}/photos", ['type' => $p], ['photo' => T::photo()])['code']);
$done = ['result' => 'full', 'power_reading' => '-20', 'found' => 'ONT was dead'] + $here;
T::refused('without the place where it was done', 'tech1', "/admin/tech/tickets/{$mine['id']}/finish", ['latitude' => ''] + ['longitude' => ''] + $done, 422, 'location');
T::refused('an ONT that is still in the store cannot be used', 'tech1', "/admin/tech/tickets/{$mine['id']}/finish", ['items' => [['product_id' => $ont['id'], 'qty' => 1, 'machine_id' => $free]]] + $done, 409, 'not with the staff');
T::same('and nothing was saved by that', 'accepted', T::get('tech1', "/admin/tech/tickets/{$mine['id']}")['status']);
$t = T::save('tech1', "/admin/tech/tickets/{$mine['id']}/finish", ['items' => [['product_id' => $ont['id'], 'qty' => 1, 'machine_id' => $u['machine_id']], ['product_id' => $cord['id'], 'qty' => 2]]] + $done);
$c = T::get('office', "/admin/customers/{$c['id']}");
T::same('fixed, and the customer has the new ONT', ['fixed', 'C0:00:00:00:00:02', 'New make'], [$t['status'], $c['connections'][0]['mac'], $c['connections'][0]['make']]);
T::same('free replacements on the card', 3, array_sum(array_map(static fn($i) => $i['direction'] === 'given' && $i['is_free'] ? $i['qty'] : 0, $c['items'])));
$ret = T::get('tech1', '/admin/tech/materials')['returns']; T::same('the old ONT is asked back from me', ['C0:00:00:00:00:01'], array_column($ret, 'mac'));
T::same('one cord was mine, one waits for the store', [1.0, 'pending'], [(float)T::one("SELECT quantity FROM ticket_materials WHERE ticket_id = ? AND status = 'pending'", [$mine['id']]), T::one("SELECT status FROM ticket_materials WHERE ticket_id = ? AND product_id = ? ORDER BY id DESC LIMIT 1", [$mine['id'], $cord['id']])]);

// The same request sent again after a lost answer.
$o = T::save('office', '/admin/tickets', ['kind' => 'office', 'title' => 'Send once', 'staff' => [$me]]);
T::save('tech1', "/admin/tech/tickets/{$o['id']}/finish", ['found' => 'Done']); T::refused('finished only once', 'tech1', "/admin/tech/tickets/{$o['id']}/finish", ['found' => 'Done'], 409);
// Tomorrow's popup.
$x = T::save('office', '/admin/tickets', ['kind' => 'issue', 'connection_id' => T::customer()['connections'][0]['id'], 'problem' => 'Fibre cut', 'staff' => [$me]]);
foreach (['issue', 'power'] as $p) T::ask('tech1', 'POST', "/admin/tech/tickets/{$x['id']}/photos", ['type' => $p], ['photo' => T::photo()]);
T::save('tech1', "/admin/tech/tickets/{$x['id']}/finish", ['result' => 'temporary', 'temp_reason' => 'Dark', 'temp_date' => T::day(1)] + $done);
T::ok('a temporary fix for tomorrow does not pop up today', !in_array($x['id'], T::get('tech1', '/admin/tech/today')['temporary'], true));
T::sql('UPDATE tickets SET temp_date = CURDATE() WHERE id = ?', [$x['id']]); $t = T::get('tech1', '/admin/tech/today');
T::ok('on its day it pops up and stands first', $t['temporary'] === [$x['id']] && $t['tickets'][0]['id'] === $x['id'], $t['temporary']);

// Recovery: every item ticked, or a reason.
$k = $c['connections'][0]['id'];
$rc = T::save('office', '/admin/tickets', ['kind' => 'recovery', 'connection_id' => $k, 'staff' => [$me]]);
T::same('the ONT with its MAC is on the list', 'C0:00:00:00:00:02', $rc['recovery'][0]['mac']);
$say = array_map(static fn($i, $n) => ['id' => $i['id'], 'recovered' => $n < 2, 'reason' => $n < 2 ? '' : 'Not there'], $rc['recovery'], array_keys($rc['recovery']));
$less = $say; $less[2]['reason'] = ''; T::refused('not recovered needs a reason', 'tech1', "/admin/tech/tickets/{$rc['id']}/finish", ['items' => $less], 422, 'reason');
T::refused('every item needs an answer', 'tech1', "/admin/tech/tickets/{$rc['id']}/finish", ['items' => array_slice($say, 1)], 422, 'recovered or not');
$rc = T::save('tech1', "/admin/tech/tickets/{$rc['id']}/finish", ['items' => $say]);
T::same('collected, waiting for the store', ['fixed', 'pending'], [$rc['status'], $rc['recovery'][0]['return_status']]);
T::same('the connection is disconnected, the customer stays', ['disconnected', $c['name']], [($z = T::get('office', "/admin/customers/{$c['id']}"))['connections'][0]['status'], $z['name']]);
