<?php
// Paid in advance: billed today, recharged in the portal on the exact day, and never asked for again.
$open = static fn(int $kid): array => T::get('office', "/admin/collections/open/$kid");
$due = static fn(string $tab): array => array_column(T::get('office', "/admin/recharge-due?tab=$tab&per_page=200"), null, 'id');
$mk = static function (int $end, array $more = []): array { $c = T::customer($more + ['service' => 'RailWire', 'plan_name' => 'Fifty', 'amount' => '300', 'months' => 1, 'plan_end' => T::day($end)]); return [$c['id'], $c['connections'][0]['id'], $c['connections'][0]['user_ref']]; };
$rows = static function (int $kid): array { $s = T::$pdo->prepare('SELECT * FROM recharges WHERE connection_id = ? ORDER BY period_start'); $s->execute([$kid]); return $s->fetchAll(); };
$end = static fn(int $kid): ?string => T::one('SELECT plan_end FROM customer_connections WHERE id = ?', [$kid]) ?: null;
$pay = static fn(int $kid, array $m = []): array => T::save('office', '/admin/collections', $m + ['connection_id' => $kid, 'next' => true, 'next_amount' => '300', 'amount' => '300', 'method' => 'cash', 'collected_on' => T::day(0)]);
$month = static fn(string $start, int $n = 1): string => Vv::addDays(Vv::addMonths($start, $n), -1);
$lists = static fn(int $kid): array => array_map(static fn($t) => isset($due($t)[$kid]), ['calls', 'later', 'ending', 'expired', 'unpaid']);
$head = ['User', 'Name', 'Mobile', 'Price', 'Ends']; $map = ['user_ref' => 'User', 'name' => 'Name', 'phone' => 'Mobile', 'amount' => 'Price', 'plan_end' => 'Ends'];
$send = static fn(string $ref, string $e): array => T::save('office', '/admin/uploads', ['service' => 'RailWire', 'file_name' => 'made-up.xlsx', 'headers' => $head, 'mapping' => $map, 'rows' => [[$ref, '', '', '', date('d/m/Y', strtotime($e))]]]);
$line = static fn(array $u, string $kind): string => (string)(T::get('office', "/admin/uploads/{$u['id']}/rows?kind=$kind&per_page=100")[0]['note'] ?? '');
$apply = static function (string $ref, string $e) use ($send): array { $u = $send($ref, $e); T::save('office', "/admin/uploads/{$u['id']}/apply"); return $u; };

// ── The day it is due ─────────────────────────────────────────────────────────
T::same('the last day of the running plan', '2026-12-31', Recharges::portalDay('2027-01-01', '2026-12-20'));
T::same('at a month end', '2027-02-28', Recharges::portalDay('2027-03-01', '2027-02-10'));
T::same('29 February', '2028-02-29', Recharges::portalDay('2028-03-01', '2028-02-10'));
T::same('the plan has ended already: today', '2027-01-05', Recharges::portalDay('2027-01-05', '2027-01-05'));

[$cid, $kid, $ref] = $mk(6); $b = $pay($kid); $m = $rows($kid)[0];
T::same('billed today, 300.00', [300.0, T::day(0), 0.0], [$b['amount'], $b['collected_on'], (float)$b['left']]);
T::same('the paid period starts the day after the plan ends', [T::day(7), $month(T::day(7)), 'paid'], [$m['period_start'], $m['period_end'], $m['status']]);
T::same('to recharge on the last day of the running plan', [T::day(6), null], [$m['portal_due'], $m['portal_done_at']]);
T::same('not in the call list, Pay later, Ending soon, Expired or Unpaid', array_fill(0, 5, false), $lists($kid)); T::same('and not yet in "Recharge today"', false, isset($due('recharge')[$kid]));
$o = $open($kid); T::same('nothing to collect; the screen knows it is paid', [0.0, false, 1], [$o['due'], $o['next_expected'], count($o['ahead'])]);
T::refused('a Collection ticket for it: asked first', 'office', '/admin/tickets', ['kind' => 'collection', 'connection_id' => $kid], 409, 'Nothing is to be collected');
T::refused('a Recharge ticket for it: refused, it would be paid twice', 'office', '/admin/tickets', ['kind' => 'recharge', 'connection_id' => $kid, 'ask_amount' => '300', 'pay_when' => 'next', 'confirm' => true], 409, 'paid already');
// The day comes.
$shift = static function (int $kid, int $n): void { T::sql('UPDATE recharges SET period_start = DATE_SUB(period_start, INTERVAL ? DAY), period_end = DATE_SUB(period_end, INTERVAL ? DAY), portal_due = DATE_SUB(portal_due, INTERVAL ? DAY), before_end = DATE_SUB(before_end, INTERVAL ? DAY), created_at = DATE_SUB(created_at, INTERVAL ? DAY) WHERE connection_id = ? ORDER BY period_start', [$n, $n, $n, $n, $n, $kid]); T::sql('UPDATE customer_connections SET plan_end = DATE_SUB(plan_end, INTERVAL ? DAY) WHERE id = ?', [$n, $kid]); };
$shift($kid, 6); $x = $due('recharge')[$kid] ?? null; T::same('on the exact day it is in "Recharge today: already paid"', [T::day(0), T::day(1), 0.0], [$x['paid']['due'] ?? null, $x['paid']['period_start'] ?? null, $x['paid']['left'] ?? null]);
T::same('and in no other list', array_fill(0, 5, false), $lists($kid));
$shift($kid, 2); T::same('two days later it is still there, late', T::day(-2), $due('recharge')[$kid]['paid']['due'] ?? null); T::same('and the customer is still not called and not expired', array_fill(0, 5, false), $lists($kid));
foreach (['accounts', 'store', 'tech1'] as $who) T::refused("$who may not mark it", $who, "/admin/recharge-due/$kid/recharged", ['recharge_id' => (int)$rows($kid)[0]['id']], 403);
[, $other] = $mk(5); T::refused('not through another customer', 'office', "/admin/recharge-due/$other/recharged", ['recharge_id' => (int)$rows($kid)[0]['id']], 404);
T::save('office', "/admin/recharge-due/$kid/recharged", ['recharge_id' => (int)$rows($kid)[0]['id']]); $m = $rows($kid)[0]; T::same('marked: gone, with the name of who did it', [false, 'Office Test'], [isset($due('recharge')[$kid]), $m['portal_done_by']]);
T::refused('marked only once', 'office', "/admin/recharge-due/$kid/recharged", ['recharge_id' => (int)$m['id']], 409, 'marked already');

// ── Three months at once, by hand: 3 × 300.00 = 900.00 ────────────────────────
[$cid, $kid, $ref] = $mk(2);
T::refused('several months are paid in full', 'office', '/admin/collections', ['connection_id' => $kid, 'next' => true, 'next_count' => 3, 'next_amount' => '300', 'amount' => '850', 'method' => 'cash'], 422, '900.00');
T::same('and nothing was given by the refused one', [0, T::day(2)], [count($rows($kid)), $end($kid)]);
$b = $pay($kid, ['next_count' => 3, 'amount' => '900']); $m = $rows($kid); $s1 = T::day(3); $e1 = $month($s1); $s2 = Vv::addDays($e1, 1); $e2 = $month($s2); $s3 = Vv::addDays($e2, 1); $e3 = $month($s3);
T::same('one bill of 900.00 with three lines', [900.0, 3], [$b['amount'], count($b['lines'])]);
T::same('three months in a row', [[$s1, $e1], [$s2, $e2], [$s3, $e3]], array_map(static fn($x) => [$x['period_start'], $x['period_end']], $m));
T::same('each has its own day in the portal', [T::day(2), $e1, $e2], array_column($m, 'portal_due')); T::same('the customer is active until the last day', ['active', $e3], [T::get('office', "/admin/customers/$cid")['connections'][0]['state'], $end($kid)]);
// The day in between: the first month is over and the second one is due in the portal.
$gap = Vv::days(T::day(0), $e1); $shift($kid, $gap); T::same('month 1 was never marked and month 2 is due now: the first comes first', T::day(2 - $gap), $due('recharge')[$kid]['paid']['due'] ?? null);
T::refused('month 2 cannot be marked before month 1', 'office', "/admin/recharge-due/$kid/recharged", ['recharge_id' => (int)$rows($kid)[1]['id']], 409, 'comes first');
T::save('office', "/admin/recharge-due/$kid/recharged", ['recharge_id' => (int)$rows($kid)[0]['id']]); T::same('then month 2, due today', T::day(0), $due('recharge')[$kid]['paid']['due'] ?? null);
T::same('in between: not unpaid, not expired, not called, not inactive', [array_fill(0, 5, false), 'active'], [$lists($kid), T::get('office', "/admin/customers/$cid")['connections'][0]['state']]);
// The portal says two days more for month 2: month 3 moves with it.
$before = $rows($kid); $new = Vv::addDays($before[1]['period_end'], 2); T::save('office', "/admin/recharge-due/$kid/recharged", ['recharge_id' => (int)$before[1]['id'], 'period_end' => $new]); $m = $rows($kid);
T::same('the end date typed by the office moves the month after it', [$new, Vv::addDays($new, 1), $month(Vv::addDays($new, 1)), $new], [$m[1]['period_end'], $m[2]['period_start'], $m[2]['period_end'], $m[2]['portal_due']]); T::same('and the end of the plan', $m[2]['period_end'], $end($kid));

// A plan of six months: one row, not inactive after three.
[$cid, $kid] = $mk(-1, ['plan_name' => 'Half year', 'amount' => '1650', 'months' => 6]); $pay($kid, ['next_amount' => '1650', 'amount' => '1650']); T::save('office', "/admin/recharge-due/$kid/recharged", ['recharge_id' => (int)$rows($kid)[0]['id']]);
T::sql('UPDATE customer_connections SET plan_end = ? WHERE id = ?', [Vv::addMonths(T::day(0), 2), $kid]); T::same('four months into six: active', ['active', array_fill(0, 5, false)], [T::get('office', "/admin/customers/$cid")['connections'][0]['state'], $lists($kid)]);

// ── After the plan ended ──────────────────────────────────────────────────────
[$cid, $kid, $ref] = $mk(-10); $b = $pay($kid); $m = $rows($kid)[0]; T::same('paid ten days late: starts today, and is to be recharged today', [T::day(0), T::day(0)], [$m['period_start'], $m['portal_due']]); T::ok('it stands in "Recharge today" at once', isset($due('recharge')[$kid]));
$u = $send($ref, T::day(-10)); T::same('the portal still shows the old end: that is no mistake', [0, 0], [$u['counts']['check'], $u['counts']['changed']]); T::ok('the file says what to do', str_contains($line($u, 'expired'), 'Paid already'), $line($u, 'expired'));
T::save('office', "/admin/collections/{$b['id']}/cancel", ['reason' => 'Wrong customer']); T::same('bill cancelled before the recharge: no month, and the plan ended ten days ago again', [0, T::day(-10), false], [count($rows($kid)), $end($kid), isset($due('recharge')[$kid])]); T::ok('so the customer is in Expired again', isset($due('expired')[$kid]));

// ── A part payment ────────────────────────────────────────────────────────────
[$cid, $kid] = $mk(0); $b = $pay($kid, ['amount' => '180']); $x = $due('recharge')[$kid] ?? null; T::same('180.00 of 300.00: to be recharged today, 120.00 still to come', [120.0, 120.0], [$x['paid']['left'] ?? null, (float)$b['left']]);
T::same('the 120.00 are in Unpaid months, and the visit asks for exactly that', [120.0, 120.0], [$due('unpaid')[$kid]['unpaid'] ?? null, $open($kid)['due']]);
$b2 = T::save('office', '/admin/collections', ['connection_id' => $kid, 'recharge_ids' => [(int)$rows($kid)[0]['id']], 'amount' => '120', 'method' => 'gpay']);
T::save('office', "/admin/collections/{$b['id']}/cancel", ['reason' => 'Test']); T::same('the first bill cancelled: the month stays, 120.00 are paid for it', [1, 'part', 180.0], [count($rows($kid)), $rows($kid)[0]['status'], (float)$open($kid)['due']]);
T::save('office', "/admin/collections/{$b2['id']}/cancel", ['reason' => 'Test']); T::same('both cancelled: the month is taken back', [0, T::day(0)], [count($rows($kid)), $end($kid)]);

// ── Cancelling in the middle, and after the recharge ──────────────────────────
[$cid, $kid] = $mk(3); $b1 = $pay($kid); $b2 = $pay($kid); $s1 = T::day(4); T::same('paid twice, for two months', [$s1, Vv::addDays($month($s1), 1)], array_column($rows($kid), 'period_start'));
T::save('office', "/admin/collections/{$b1['id']}/cancel", ['reason' => 'Test']); $m = $rows($kid); T::same('the first bill cancelled: the second month moves up, and is due on the right day', [1, $s1, $month($s1), T::day(3), $month($s1)], [count($m), $m[0]['period_start'], $m[0]['period_end'], $m[0]['portal_due'], $end($kid)]);
T::sql('UPDATE recharges SET portal_due = CURDATE() WHERE connection_id = ?', [$kid]); T::save('office', "/admin/recharge-due/$kid/recharged", ['recharge_id' => (int)$m[0]['id']]); T::save('office', "/admin/collections/{$b2['id']}/cancel", ['reason' => 'Cheque came back']);
T::same('cancelled after the recharge: the customer has the month and owes it', [1, 'unpaid', $month($s1), 300.0], [count($rows($kid)), $rows($kid)[0]['status'], $end($kid), (float)$open($kid)['due']]); T::same('and it is not "already paid" any more', false, isset($due('recharge')[$kid]));

// ── The daily upload ──────────────────────────────────────────────────────────
[$cid, $kid, $ref] = $mk(4); $pay($kid, ['next_count' => 2, 'amount' => '600']); [$m1, $m2] = $rows($kid);
$u = $send($ref, T::day(4)); T::same('the portal shows the running plan: nothing to report', [0, 0, 0, 1], [$u['counts']['check'], $u['counts']['changed'], $u['counts']['recharged'], $u['counts']['same']]);
$u = $apply($ref, $m1['period_end']); T::same('the new end date: recharged, not paid a second time', [1, 'Daily upload', null], [$u['counts']['recharged'], $rows($kid)[0]['portal_done_by'], $rows($kid)[1]['portal_done_at']]);
T::ok('and it says so', str_contains($line($u, 'recharged'), 'paid before'), $line($u, 'recharged')); T::same('still two months, 600.00 paid', [2, 600.0, $m2['period_end']], [count($rows($kid)), (float)T::one('SELECT SUM(paid_amount) FROM recharges WHERE connection_id = ?', [$kid]), $end($kid)]);
T::refused('it cannot be turned into an unpaid one', 'office', "/admin/uploads/{$u['id']}/rows/" . T::one('SELECT id FROM upload_rows WHERE upload_id = ? AND kind = ?', [$u['id'], 'recharged']), ['unpaid' => true], 409, '', 'PUT');
$u2 = $send($ref, $m1['period_end']); T::same('the same file again: the same', [0, 0, 0], [$u2['counts']['check'], $u2['counts']['changed'], $u2['counts']['recharged']]);
T::save('office', "/admin/uploads/{$u['id']}/undo"); T::same('undone: to be recharged again, on the same day', [null, T::day(4), $m2['period_end']], [$rows($kid)[0]['portal_done_at'], $rows($kid)[0]['portal_due'], $end($kid)]);
$apply($ref, Vv::addDays($m1['period_end'], 3)); $m = $rows($kid); T::same('three days more in the portal: month 2 starts and is due three days later', [Vv::addDays($m1['period_end'], 3), Vv::addDays($m2['period_start'], 3), Vv::addDays($m1['period_end'], 3), $month(Vv::addDays($m2['period_start'], 3))], [$m[0]['period_end'], $m[1]['period_start'], $m[1]['portal_due'], $end($kid)]);
$apply($ref, $m[1]['period_end']); T::same('month 2 as well', false, in_array(null, array_column($rows($kid), 'portal_done_at'), true));
// The running plan ends two days earlier in the portal than here.
[$cid, $kid, $ref] = $mk(10); $pay($kid); $apply($ref, T::day(8)); $m = $rows($kid)[0]; T::same('the running plan ends two days earlier there: the paid month and its day move', [T::day(9), T::day(8), $month(T::day(9))], [$m['period_start'], $m['portal_due'], $end($kid)]);
// Recharged ten days late: the same recharge, not one more.
[$cid, $kid, $ref] = $mk(0); $pay($kid); $e = $rows($kid)[0]['period_end']; $apply($ref, Vv::addDays($e, 10)); T::same('recharged ten days late: one month, and the portal is right', [1, Vv::addDays($e, 10), true], [count($rows($kid)), $end($kid), $rows($kid)[0]['portal_done_at'] !== null]);
// The customer also paid the next one online.
[$cid, $kid, $ref] = $mk(0); $pay($kid); $e = $rows($kid)[0]['period_end']; $u = $apply($ref, $month(Vv::addDays($e, 1))); $m = $rows($kid); T::same('two months further: ours is done, and one more was paid online', [2, 'office', 'online', $month(Vv::addDays($e, 1))], [count($m), $m[0]['paid_via'], $m[1]['paid_via'], $end($kid)]);
T::save('office', "/admin/uploads/{$u['id']}/undo"); T::same('undone: only ours, to be recharged', [1, null, $e], [count($rows($kid)), $rows($kid)[0]['portal_done_at'], $end($kid)]);
$u = $send($ref, T::day(15)); T::same('a date that fits nothing is only listed', 1, $u['counts']['check']);
$u = $send($ref, $e); T::save('office', "/admin/recharge-due/$kid/recharged", ['recharge_id' => (int)$rows($kid)[0]['id']]); T::save('office', "/admin/uploads/{$u['id']}/apply"); T::same('marked by hand between the preview and Apply: marked once', ['Office Test', 1], [$rows($kid)[0]['portal_done_by'], count($rows($kid))]);
// Preview, then the customer pays at the office, then Apply.
[$cid, $kid, $ref] = $mk(0); $u = $send($ref, T::day(30)); $pay($kid); T::save('office', "/admin/uploads/{$u['id']}/apply"); T::same('paid between the preview and Apply: one month, not two', 1, count($rows($kid)));

// ── Plan, price, date and leaving ─────────────────────────────────────────────
[$cid, $kid, $ref] = $mk(5); $pay($kid); $c = T::get('office', "/admin/customers/$cid"); $k = $c['connections'][0]; $form = array_intersect_key($k, array_flip(['service', 'user_ref', 'plan_name', 'address', 'months', 'plan_start', 'plan_end']));
T::save('office', "/admin/connections/$kid", ['amount' => '450', 'plan_name' => 'Hundred'] + $form, 'PUT'); T::same('a new price is for the next month to be paid: the paid one stays at 300.00', ['300.00', 'paid', 0.0, 450.0], [$rows($kid)[0]['amount'], $rows($kid)[0]['status'], (float)$open($kid)['due'], (float)$open($kid)['next']['amount']]);
T::refused('the end date is not changed by hand while a paid month waits', 'office', "/admin/connections/$kid", ['plan_end' => T::day(50), 'amount' => '450'] + $form, 422, 'not recharged yet', 'PUT');
T::refused('leaving with a paid month: asked first', 'office', "/admin/connections/$kid/disconnect", ['disconnect_on' => T::day(0), 'reason' => 'x'], 409, '300.00');

// ── The reports ───────────────────────────────────────────────────────────────
$lib = T::get('owner', '/admin/reports'); foreach (['pay-later', 'paid-not-recharged'] as $key) { $p = array_column($lib['presets'], null, 'key')[$key]; $r = T::ask('owner', 'POST', '/admin/reports/run', $p['definition']); T::ok("the report \"{$p['name']}\" works", $r['code'] === 200 && isset($r['data']['rows']), $r['message']); }
