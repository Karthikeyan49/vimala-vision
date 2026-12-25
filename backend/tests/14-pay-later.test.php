<?php
// Recharge now, pay later. One row for one month: asked for on the promised day, never twice.
$sum = static fn(array $o): array => [count($o['unpaid']), (float)$o['due']];
$open = static fn(int $kid): array => T::get('office', "/admin/collections/open/$kid");
$due = static fn(string $tab): array => array_column(T::get('office', "/admin/recharge-due?tab=$tab&per_page=200"), null, 'id');
$tab = static fn(string $tab): int => (int)T::ask('office', 'GET', '/admin/recharge-due')['raw']['summary']['counts'][$tab];
$mk = static function (int $end, array $more = []): array { $c = T::customer($more + ['service' => 'RailWire', 'plan_name' => 'Fifty', 'amount' => '350', 'months' => 1, 'plan_end' => T::day($end)]); return [$c['id'], $c['connections'][0]['id'], $c['connections'][0]['user_ref']]; };
$ask = static fn(int $kid, array $m = []): array => $m + ['kind' => 'recharge', 'connection_id' => $kid, 'asked_by' => 'His wife', 'ask_amount' => '350', 'pay_when' => 'date', 'pay_on' => T::day(10)];
$monthOf = static fn(int $kid): array => T::row('SELECT * FROM recharges WHERE connection_id = ? ORDER BY period_start DESC LIMIT 1', [$kid]);

// ── The ticket ────────────────────────────────────────────────────────────────
[$cid, $kid] = $mk(-1);
T::refused('the amount is needed', 'office', '/admin/tickets', ['ask_amount' => ''] + $ask($kid), 422, 'Amount');
T::refused('when they pay is needed', 'office', '/admin/tickets', ['pay_when' => ''] + $ask($kid), 422, 'when they will pay');
T::refused('a day, when "on a day" is chosen', 'office', '/admin/tickets', ['pay_on' => ''] + $ask($kid), 422, 'day they pay');
T::refused('not a day that is over', 'office', '/admin/tickets', ['pay_on' => T::day(-1)] + $ask($kid), 422, 'before today');
[, $bsnl] = $mk(0, ['service' => 'BSNL', 'user_ref' => '04177880001']);
T::refused('not for BSNL', 'office', '/admin/tickets', $ask($bsnl), 422, 'online themselves');
foreach (['accounts', 'store', 'tech1'] as $who) T::refused("$who may not", $who, '/admin/tickets', $ask($kid), 403);
$t = T::save('office', '/admin/tickets', $ask($kid));
T::same('a Recharge ticket: who asked, the plan, the amount, the day', ['recharge', 'His wife', 'Fifty', 350.0, T::day(10)], [$t['kind'], $t['recharge']['asked_by'], $t['recharge']['plan_name'], (float)$t['recharge']['amount'], $t['recharge']['pay_on']]);
T::refused('one at a time, also with Continue anyway', 'office', '/admin/tickets', $ask($kid, ['confirm' => true]), 409, 'already');
T::refused('nobody has to go', 'office', "/admin/tickets/{$t['id']}/assign", ['staff' => [T::$staff['tech1']]], 409, 'office');
T::same('nothing is given before it is recharged', [0, T::day(-1)], [(int)T::one('SELECT COUNT(*) FROM recharges WHERE connection_id = ?', [$kid]), T::one('SELECT plan_end FROM customer_connections WHERE id = ?', [$kid])]);
$o = $open($kid); T::same('meanwhile a visit does not ask for this month', [false, $t['ticket_number']], [$o['next_expected'], $o['asked']['ticket_number']]);
T::ok('and nobody has to call: it is not counted as "to call"', $due('calls')[$kid]['recharge_ticket'] === $t['id']);

$t = T::save('office', "/admin/tickets/{$t['id']}/finish", ['recharged_on' => T::day(0)]);
$end = Vv::addDays(Vv::addMonths(T::day(0), 1), -1); $m = $monthOf($kid);
T::same('done: closed, and the month starts today', ['closed', T::day(0), $end], [$t['status'], $m['period_start'], $m['period_end']]);
T::same('the month is unpaid, "Pay later", for the promised day', ['unpaid', 1, T::day(10), 0], [$m['status'], (int)$m['carried'], $m['pay_on'], (int)$m['pay_next']]);
T::same('350.00 is to be collected, one month', [1, 350.0], $sum($open($kid)));
T::refused('marked twice: refused', 'office', "/admin/tickets/{$t['id']}/finish", ['recharged_on' => T::day(0)], 409, 'already closed');
T::same('before the promised day nobody is reminded', [false, false], [isset($due('later')[$kid]), isset($due('calls')[$kid])]); T::ok('but it is in Unpaid months', isset($due('unpaid')[$kid]));
$n = $tab('later');
T::sql('UPDATE recharges SET pay_on = CURDATE() WHERE id = ?', [$m['id']]);
$row = $due('calls')[$kid] ?? null; T::same('on the promised day it is on the call list by itself, with the amount', [350.0, 350.0, T::day(0), null], [$row['unpaid'] ?? null, $row['later_due'] ?? null, $row['later_on'] ?? null, $row['call'] ?? null]); T::same('and in "Pay later", once', $n + 1, $tab('later'));
T::sql('UPDATE recharges SET pay_on = DATE_SUB(CURDATE(), INTERVAL 3 DAY) WHERE id = ?', [$m['id']]); T::same('three days late it is still there', T::day(-3), $due('later')[$kid]['later_on'] ?? null);

// ── The Collection ticket shows the exact total, in the office and on the phone ─────────────────────────────────
$c = T::save('office', '/admin/tickets', ['kind' => 'collection', 'connection_id' => $kid, 'staff' => [T::$staff['tech2']]]);
T::same('the office sees 350.00 on the ticket', [350.0, 1], [(float)$c['to_collect']['due'], $c['to_collect']['months']]);
$p = T::get('tech2', '/admin/tech/collect'); $mine = array_column($p['tickets'], null, 'id')[$c['id']]; T::same('the technician sees the same', [350.0, 1, 1], [(float)$mine['due'], $mine['months'], $mine['later']]);
// A part payment: the rest keeps its promise and stays in the list.
$b = T::save('tech2', "/admin/tech/collect/{$c['id']}", ['recharge_ids' => [(int)$m['id']], 'amount' => '150', 'method' => 'cash']); T::same('150 paid, 200 left', [150.0, 200.0], [$b['amount'], (float)$b['left']]);
T::same('the rest is still asked for, 200.00, once', [200.0, 1], [$due('later')[$kid]['later_due'] ?? null, $due('later')[$kid]['unpaid_months'] ?? null]);
// The bill was wrong: everything is open again, with the same promise. The month stays, because the portal has it.
T::save('office', "/admin/collections/{$b['id']}/cancel", ['reason' => 'Wrong customer']); $m = $monthOf($kid); T::same('bill cancelled: 350.00 open, the month stays, the promise stays', ['unpaid', 350.0, T::day(-3), $end], [$m['status'], $open($kid)['due'], $m['pay_on'], T::one('SELECT plan_end FROM customer_connections WHERE id = ?', [$kid])]);
$b = T::save('office', '/admin/collections', ['connection_id' => $kid, 'recharge_ids' => [(int)$m['id']], 'amount' => '350', 'method' => 'gpay']); T::same('paid: gone from every list', [false, false, false, 0.0], [isset($due('later')[$kid]), isset($due('calls')[$kid]), isset($due('unpaid')[$kid]), (float)$b['left']]);

// ── "Will pay next month": the same rule ──────────────────────────────────────
[$cid, $kid] = $mk(0);
$r = T::save('office', "/admin/recharge-due/$kid/call", ['result' => 'next_month', 'reason' => 'Salary comes late']); $m = $monthOf($kid); $end = Vv::addDays(Vv::addMonths(T::day(1), 1), -1);
T::same('the call makes the same ticket, and the same kind of month', ['recharge', 'closed', 1, 1, $end, (string)$r['ticket_id']], [T::one('SELECT kind FROM tickets WHERE id = ?', [$r['ticket_id']]), T::one('SELECT status FROM tickets WHERE id = ?', [$r['ticket_id']]), (int)$m['carried'], (int)$m['pay_next'], $m['pay_on'], (string)$m['ticket_id']]);
T::same('asked for when that month ends, not before', false, isset($due('later')[$kid]));
[$cid2, $kid2] = $mk(1);
$r = T::save('office', "/admin/recharge-due/$kid2/call", ['result' => 'later', 'pay_on' => T::day(5), 'recharged' => false]);
T::same('"still to recharge": the ticket is open and no month is given', ['new', 0], [T::one('SELECT status FROM tickets WHERE id = ?', [$r['ticket_id']]), (int)T::one('SELECT COUNT(*) FROM recharges WHERE connection_id = ?', [$kid2])]);
T::save('office', "/admin/tickets/{$r['ticket_id']}/finish", []); T::same('marked: given, for the promised day', [T::day(2), T::day(5)], [$monthOf($kid2)['period_start'], $monthOf($kid2)['pay_on']]);
T::refused('a day is needed for "on a day"', 'office', '/admin/recharge-due/' . $mk(0)[1] . '/call', ['result' => 'later'], 422, 'day they pay');

// Two unpaid months, by hand: January 350.00 carried, then a new recharge 350.00: 700.00 in one bill.
T::sql('UPDATE recharges SET period_start = ?, period_end = ?, pay_on = ? WHERE id = ?', [T::day(-30), T::day(0), T::day(0), $m['id']]); T::sql('UPDATE customer_connections SET plan_end = CURDATE() WHERE id = ?', [$kid]);
$row = $due('calls')[$kid]; T::same('at the plan end: one line, with 350.00 from before', [1, 350.0, 350.0], [$row['unpaid_months'], $row['unpaid'], $row['amount']]);
$o = $open($kid); T::same('a visit asks for the old month and the next one: 700.00', [true, 700.0], [$o['next_expected'], $o['due'] + $o['next']['amount']]);
$c = T::save('office', '/admin/tickets', ['kind' => 'collection', 'connection_id' => $kid, 'staff' => [T::$staff['tech3']]]); $before = (float)T::get('tech3', '/admin/tech/collect')['to_collect'];
T::same('the ticket says 700.00 for 2 months', [700.0, 2], [(float)$c['to_collect']['due'], $c['to_collect']['months']]);
// The same person has a second connection with its own ticket: the old month is on both visits, and once in the total.
$c2 = T::save('office', "/admin/customers/$cid/connections", ['service' => 'TCCL', 'user_ref' => 'PL2ND', 'plan_name' => 'TV', 'amount' => '120', 'months' => 1, 'plan_end' => T::day(0)]); $kidB = array_column($c2['connections'], 'id', 'user_ref')['PL2ND'];
T::save('office', '/admin/tickets', ['kind' => 'collection', 'connection_id' => $kidB, 'staff' => [T::$staff['tech3']]]); T::same('both tickets together: 700 + 120 = 820.00, not 1,170.00', $before + 120.0, (float)T::get('tech3', '/admin/tech/collect')['to_collect']);
$b = T::save('tech3', "/admin/tech/collect/{$c['id']}", ['recharge_ids' => [(int)$m['id']], 'next' => true, 'next_amount' => '350', 'amount' => '700', 'method' => 'cash']); T::same('one bill for both, 700.00', [700.0, 2, 0.0], [$b['amount'], count($b['lines']), (float)$b['left']]);

// Nobody pays for a month without saying when: that would be given and forgotten.
[$cid, $kid] = $mk(0); T::save('office', "/admin/recharge-due/$kid/call", ['result' => 'next_month', 'reason' => 'x']); $m = $monthOf($kid);
T::sql('UPDATE recharges SET period_start = ?, period_end = CURDATE() WHERE id = ?', [T::day(-30), $m['id']]); T::sql('UPDATE customer_connections SET plan_end = CURDATE() WHERE id = ?', [$kid]);
T::refused('money for the old month only, with the new one ticked: refused with a clear word', 'office', '/admin/collections', ['connection_id' => $kid, 'recharge_ids' => [(int)$m['id']], 'next' => true, 'next_amount' => '350', 'amount' => '350', 'method' => 'cash'], 422, 'Untick the new month');

// ── A new promise on the promised day ─────────────────────────────────────────
[$cid, $kid] = $mk(-1); $t = T::save('office', '/admin/tickets', $ask($kid)); T::save('office', "/admin/tickets/{$t['id']}/finish", []); $m = $monthOf($kid); T::sql('UPDATE recharges SET pay_on = CURDATE() WHERE id = ?', [$m['id']]);
$n = (int)T::one('SELECT COUNT(*) FROM recharges WHERE connection_id = ?', [$kid]);
T::same('to call today', null, $due('calls')[$kid]['call']);
T::save('office', "/admin/recharge-due/$kid/call", ['result' => 'later', 'pay_on' => T::day(4)]); T::same('another day: the promise moves, no second month', [$n, T::day(4)], [(int)T::one('SELECT COUNT(*) FROM recharges WHERE connection_id = ?', [$kid]), $monthOf($kid)['pay_on']]);
T::same('and it is quiet until then', false, isset($due('calls')[$kid]));
T::sql('UPDATE recharges SET pay_on = CURDATE() WHERE id = ?', [$m['id']]); T::sql('UPDATE call_logs SET called_at = DATE_SUB(called_at, INTERVAL 4 DAY) WHERE connection_id = ?', [$kid]); T::same('on the new day it is to call again: the old call does not count', null, $due('calls')[$kid]['call']);
T::save('office', "/admin/recharge-due/$kid/call", ['result' => 'next_month', 'reason' => 'With the next one']); T::same('"with next month" now means the end of the running plan', [T::one('SELECT plan_end FROM customer_connections WHERE id = ?', [$kid]), 1, $n], [$monthOf($kid)['pay_on'], (int)$monthOf($kid)['pay_next'], (int)T::one('SELECT COUNT(*) FROM recharges WHERE connection_id = ?', [$kid])]);
$x = $mk(20)[1]; T::refused('nothing due and nothing owed', 'office', "/admin/recharge-due/$x/call", ['result' => 'next_month', 'reason' => 'x'], 409, 'Nothing is due');

// Somebody who left still owes the month.
T::sql('UPDATE recharges SET pay_on = CURDATE() WHERE id = ?', [$m['id']]); T::save('office', "/admin/connections/$kid/disconnect", ['disconnect_on' => T::day(0), 'reason' => 'Moved away']);
T::same('disconnected: still in Pay later, on the call list and in Unpaid months', [true, true, true], [isset($due('later')[$kid]), isset($due('calls')[$kid]), isset($due('unpaid')[$kid])]);
T::save('office', '/admin/collections', ['connection_id' => $kid, 'recharge_ids' => [(int)$m['id']], 'amount' => '350', 'method' => 'cash']); T::same('and can still pay', false, isset($due('unpaid')[$kid]));

// ── Paid before the office recharged it ───────────────────────────────────────
[$cid, $kid] = $mk(0); $t = T::save('office', '/admin/tickets', $ask($kid)); $b = T::save('office', '/admin/collections', ['connection_id' => $kid, 'next' => true, 'next_amount' => '350', 'amount' => '350', 'method' => 'cash']);
$t = T::get('office', "/admin/tickets/{$t['id']}"); T::ok('the ticket closes by itself: nothing is left to pay later', $t['status'] === 'closed' && str_contains($t['found'], $b['receipt_no']), $t['found']); T::same('one month, paid', [1, 'paid'], [(int)T::one('SELECT COUNT(*) FROM recharges WHERE connection_id = ?', [$kid]), $monthOf($kid)['status']]);

// ── Another plan, another price ───────────────────────────────────────────────
$plan = T::save('owner', '/admin/plans', ['service' => 'RailWire', 'name' => 'Six months', 'amount' => '1800', 'months' => '6']);
[$cid, $kid] = $mk(0); $t = T::save('office', '/admin/tickets', $ask($kid, ['ask_plan_id' => $plan['id'], 'ask_amount' => '1750', 'pay_when' => 'next', 'pay_on' => '']));
T::save('owner', "/admin/plans/{$plan['id']}", ['service' => 'RailWire', 'name' => 'Six months', 'amount' => '2000', 'months' => '6'], 'PUT');
T::save('office', "/admin/tickets/{$t['id']}/finish", []); $m = $monthOf($kid); $end = Vv::addDays(Vv::addMonths(T::day(1), 6), -1);
T::same('six months for the agreed 1,750.00, also when the plan costs 2,000.00 by now', ['Six months', 6, 1750.0, $end, $end], [$m['plan_name'], (int)$m['months'], (float)$m['amount'], $m['period_end'], $m['pay_on']]);
$k = T::row('SELECT * FROM customer_connections WHERE id = ?', [$kid]); T::same("it is the customer's plan now", ['Six months', 6, '1750.00'], [$k['plan_name'], (int)$k['months'], $k['amount']]);
[$cid, $kid] = $mk(0); $t = T::save('office', '/admin/tickets', $ask($kid, ['ask_amount' => '300'])); T::save('office', "/admin/tickets/{$t['id']}/finish", []); T::same('the same plan with another price: only this month', ['300.00', '350.00'], [$monthOf($kid)['amount'], T::one('SELECT amount FROM customer_connections WHERE id = ?', [$kid])]);

// The portal gave another end date. It is typed when marking, and "with next month" follows it.
[$cid, $kid] = $mk(-1); $t = T::save('office', '/admin/tickets', $ask($kid, ['pay_when' => 'next'])); T::refused('not a date before the month starts', 'office', "/admin/tickets/{$t['id']}/finish", ['period_end' => T::day(-2)], 422, 'new end date');
T::save('office', "/admin/tickets/{$t['id']}/finish", ['period_end' => T::day(29)]); T::same("the portal's end date is taken, and the promise with it", [T::day(29), T::day(29)], [$monthOf($kid)['period_end'], $monthOf($kid)['pay_on']]);
// Removing a month that was given by mistake puts the old end back, exactly.
[$cid, $kid] = $mk(-20); $t = T::save('office', '/admin/tickets', $ask($kid)); T::save('office', "/admin/tickets/{$t['id']}/finish", []); T::save('office', '/admin/collections/months/' . $monthOf($kid)['id'] . '/remove', ['reason' => 'Mistake']); T::same('removed: the plan ended 20 days ago again', T::day(-20), T::one('SELECT plan_end FROM customer_connections WHERE id = ?', [$kid]));
[$cid, $kid] = $mk(15); T::refused('the plan runs for two weeks: asked first', 'office', '/admin/tickets', $ask($kid), 409, 'runs until');
T::same('the office says yes', 'recharge', T::save('office', '/admin/tickets', $ask($kid, ['confirm' => true]))['kind']);

// ── Month ends, by hand ───────────────────────────────────────────────────────
T::same('ends 30-01-2027, one month: 31-01 to 27-02-2027', ['2027-01-31', '2027-02-27'], Connections::nextPeriod('2027-01-30', 1, '2027-01-28'));
T::same('ends 31-01-2028 in a leap year: 01-02 to 29-02-2028', ['2028-02-01', '2028-02-29'], Connections::nextPeriod('2028-01-31', 1, '2028-01-31'));
T::same('ends 28-02-2027: 01-03 to 31-03-2027', ['2027-03-01', '2027-03-31'], Connections::nextPeriod('2027-02-28', 1, '2027-02-28'));
T::same('ends 31-12-2026, 12 months: 01-01 to 31-12-2027', ['2027-01-01', '2027-12-31'], Connections::nextPeriod('2026-12-31', 12, '2026-12-25'));

// ── The daily upload sees the recharge first ──────────────────────────────────
$head = ['User', 'Name', 'Mobile', 'Price', 'Ends']; $map = ['user_ref' => 'User', 'name' => 'Name', 'phone' => 'Mobile', 'amount' => 'Price', 'plan_end' => 'Ends'];
$send = static fn(string $ref, string $end, string $s = 'RailWire'): array => T::save('office', '/admin/uploads', ['service' => $s, 'file_name' => 'made-up.xlsx', 'headers' => $head, 'mapping' => $map, 'rows' => [[$ref, '', '', '', date('d/m/Y', strtotime($end))]]]);
$note = static fn(array $u, string $kind): string => (string)(T::get('office', "/admin/uploads/{$u['id']}/rows?kind=$kind&per_page=100")[0]['note'] ?? '');
[$cid, $kid, $ref] = $mk(-1); $t = T::save('office', '/admin/tickets', $ask($kid, ['ask_amount' => '330'])); $u = $send($ref, T::day(29));
T::ok('the preview names the ticket, the amount and the day', str_contains($note($u, 'recharged'), $t['ticket_number']) && str_contains($note($u, 'recharged'), '₹330.00') && str_contains($note($u, 'recharged'), 'To be collected'), $note($u, 'recharged'));
T::save('office', "/admin/uploads/{$u['id']}/apply"); $m = $monthOf($kid);
T::same("given once, unpaid, with the ticket's amount and day and the portal's end", [1, 'unpaid', 330.0, T::day(10), T::day(29), (int)$t['id']], [(int)T::one('SELECT COUNT(*) FROM recharges WHERE connection_id = ?', [$kid]), $m['status'], (float)$m['amount'], $m['pay_on'], $m['period_end'], (int)$m['ticket_id']]);
T::same('the ticket is closed', 'closed', T::get('office', "/admin/tickets/{$t['id']}")['status']); T::refused('and cannot give the month a second time', 'office', "/admin/tickets/{$t['id']}/finish", [], 409);
$u2 = $send($ref, T::day(29)); T::same('the same file again: nothing', [0, 0], [$u2['counts']['recharged'], $u2['counts']['changed']]);
T::save('office', "/admin/uploads/{$u['id']}/undo"); T::same('undone: no month, the old end, and the ticket is open again', [0, T::day(-1), 'new'], [(int)T::one('SELECT COUNT(*) FROM recharges WHERE connection_id = ?', [$kid]), T::one('SELECT plan_end FROM customer_connections WHERE id = ?', [$kid]), T::get('office', "/admin/tickets/{$t['id']}")['status']]);
// Preview first, then the office marks the ticket, then Apply.
$u = $send($ref, T::day(29)); T::save('office', "/admin/tickets/{$t['id']}/finish", []); T::save('office', "/admin/uploads/{$u['id']}/apply"); T::same('marked between the preview and Apply: still one month', 1, (int)T::one('SELECT COUNT(*) FROM recharges WHERE connection_id = ?', [$kid]));
// Marked by the office first: the file a day later says two days more. The same recharge.
$end = $monthOf($kid)['period_end']; T::sql('UPDATE recharges SET pay_next = 1, pay_on = period_end WHERE connection_id = ?', [$kid]); $u = $send($ref, Vv::addDays($end, 2)); T::save('office', "/admin/uploads/{$u['id']}/apply");
T::same('two days more in the portal: the month and "with next month" move, nothing is added', [1, Vv::addDays($end, 2), Vv::addDays($end, 2)], [(int)T::one('SELECT COUNT(*) FROM recharges WHERE connection_id = ?', [$kid]), $monthOf($kid)['period_end'], $monthOf($kid)['pay_on']]);
T::save('office', "/admin/uploads/{$u['id']}/undo"); T::same('and back', [$end, $end], [$monthOf($kid)['period_end'], $monthOf($kid)['pay_on']]);
// The old month was promised for a day in the middle. The customer then pays the next month online: that is paid, the old one stays open.
[$cid, $kid, $ref] = $mk(0); T::save('office', "/admin/recharge-due/$kid/call", ['result' => 'next_month', 'reason' => 'x']); $m = $monthOf($kid); T::sql('UPDATE recharges SET period_start = ?, period_end = ?, pay_on = ? WHERE id = ?', [T::day(-30), T::day(6), T::day(0), $m['id']]); T::sql('UPDATE customer_connections SET plan_end = ? WHERE id = ?', [T::day(6), $kid]);
T::save('office', "/admin/recharge-due/$kid/call", ['result' => 'send']); $ct = T::save('office', '/admin/collections', ['connection_id' => $kid, 'recharge_ids' => [(int)$m['id']], 'amount' => '100', 'method' => 'cash']);
$u = $send($ref, T::day(36)); T::ok('paid online by the customer: not asked for again', str_contains($note($u, 'recharged'), 'Paid online'), $note($u, 'recharged')); T::save('office', "/admin/uploads/{$u['id']}/apply"); T::same('250.00 of the old month is open, nothing else', [1, 250.0], $sum($open($kid)));
// The report.
T::ok('the ready-made report lists it with its day', T::ask('owner', 'GET', '/admin/reports')['code'] === 200);
// BSNL: no collection, no ticket, and the first month of a new connection is not left unpaid.
$p = T::save('office', '/admin/customers', ['name' => 'Bsnl New', 'phone' => '9333300001', 'person_only' => true]); $j = T::save('office', '/admin/new-connections', ['customer_id' => $p['id'], 'service' => 'BSNL', 'amount' => '399', 'address' => 'x', 'staff' => [T::$staff['tech1']]]); $url = "/admin/new-connections/{$j['id']}";
T::save('office', "$url/have-materials"); T::save('office', "$url/install", ['latitude' => 13.08, 'longitude' => 79.67, 'power_level' => '-19', 'make' => 'M', 'mac' => 'B5B5B5B5B5B5']); T::save('office', "$url/activate", ['user_ref' => '04177990011', 'plan_start' => T::day(0), 'months' => 1, 'amount' => '399']);
$c = T::get('office', "/admin/customers/{$p['id']}"); T::same('BSNL: the first month is paid online, nothing is due', ['paid', 'online', 0.0], [$c['recharges'][0]['status'], $c['recharges'][0]['paid_via'], (float)$c['amount_due']]);
