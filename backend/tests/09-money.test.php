<?php
// Unpaid months, the bill, "next month", partial payment, and cancelling.
$c = T::customer(['service' => 'TIC', 'amount' => '300', 'months' => 1, 'plan_end' => T::day(-1)]); $k = $c['connections'][0]; $kid = $k['id'];
$o = T::get('office', "/admin/collections/open/$kid"); T::same('expired: the next month can be collected', [0, 300.0, T::day(0), true], [count($o['unpaid']), (float)$o['next']['amount'], $o['next']['period_start'], $o['next_expected']]);
$pay = static fn(array $m): array => $m + ['connection_id' => $kid, 'method' => 'cash', 'collected_on' => T::day(0)];
T::refused('nothing ticked', 'office', '/admin/collections', $pay(['amount' => '300']), 422, 'Tick');
T::refused('more than is due', 'office', '/admin/collections', $pay(['next' => true, 'next_amount' => '300', 'amount' => '301']), 422, 'Only');
$b = T::save('office', '/admin/collections', $pay(['next' => true, 'next_amount' => '300', 'amount' => '200']));
T::same('part payment', [200.0, 100.0], [$b['amount'], $b['left']]);
T::same('the plan runs one month from today', Vv::addDays(Vv::addMonths(T::day(0), 1), -1), T::get('office', "/admin/customers/{$c['id']}")['connections'][0]['plan_end']);
$o = T::get('office', "/admin/collections/open/$kid"); T::same('100 is still open', [100.0, false], [(float)$o['due'], $o['next_expected']]);
$b2 = T::save('office', '/admin/collections', $pay(['recharge_ids' => [$o['unpaid'][0]['id']], 'amount' => '100', 'method' => 'gpay', 'reference' => 'GP1']));
T::same('now paid', ['paid', 0.0], [T::one('SELECT status FROM recharges WHERE connection_id = ?', [$kid]), $b2['left']]);
T::refused('a paid month cannot be paid twice', 'office', '/admin/collections', $pay(['recharge_ids' => [$o['unpaid'][0]['id']], 'amount' => '100']), 409, 'paid already');
// What the Cash and bank page shows for these bills, by account.
$lines = static fn(array $bills, string $account): float => round(array_sum(array_map(static fn($l) => in_array($l['record_id'], $bills, true) && $l['account'] === $account ? (float)$l['amount'] : 0.0, T::get('accounts', '/admin/cash-bank?per_page=all&kind=collection&from=' . T::day(-60) . '&to=' . T::day(0)))), 2);
$cash = static fn(string $kind, int $kid): float => $lines(array_map('intval', explode(',', (string)T::one('SELECT GROUP_CONCAT(id) FROM collections WHERE connection_id = ?', [$kid]))), $kind === 'cash' ? 'Cash' : 'Bank');
T::same('200 in cash, 100 in the bank', [200.0, 100.0], [$cash('cash', $kid), $cash('bank', $kid)]);
T::save('office', "/admin/collections/{$b2['id']}/cancel", ['reason' => 'Wrong customer']);
T::same('cancelled: the month is open again and the bank is back', [100.0, 0.0], [(float)T::get('office', "/admin/collections/open/$kid")['due'], $cash('bank', $kid)]);
T::refused('cancelled only once', 'office', "/admin/collections/{$b2['id']}/cancel", ['reason' => 'x'], 409);
$n = [T::get('office', '/admin/collections?per_page=1')[0]['receipt_no'] ?? '', T::one("SELECT COUNT(DISTINCT receipt_no) = COUNT(*) FROM collections")]; T::same('no bill number twice', 1, (int)$n[1]);
$bs = T::customer(['service' => 'BSNL', 'user_ref' => '04177999001', 'plan_end' => T::day(-1)]); T::refused('BSNL is not collected', 'office', '/admin/collections', ['connection_id' => $bs['connections'][0]['id'], 'next' => true, 'next_amount' => '1', 'amount' => '1', 'method' => 'cash'], 409, 'online themselves');

// On the phone, from a collection ticket: two unpaid months in one bill, and the cash stays with the technician.
$c = T::customer(['service' => 'TIC', 'amount' => '250', 'months' => 1, 'plan_end' => T::day(-1)]); $kid = $c['connections'][0]['id'];
T::sql("INSERT INTO recharges (customer_id, connection_id, service, plan_name, months, period_start, period_end, amount, carried) VALUES (?, ?, 'TIC', 'Test', 1, ?, ?, 250, 1)", [$c['id'], $kid, T::day(-31), T::day(-1)]);
$t = T::save('office', '/admin/tickets', ['kind' => 'collection', 'connection_id' => $kid, 'staff' => [T::$staff['tech1']]]);
$row = array_values(array_filter(T::get('tech1', '/admin/tech/collect')['tickets'], static fn($x) => $x['id'] === $t['id']))[0]; T::same('both months show at the visit', [2, 500.0], [$row['months'], (float)$row['due']]);
T::same('not for the other technician', 404, T::ask('tech2', 'GET', "/admin/tech/collect/{$t['id']}")['code']);
$o = T::get('tech1', "/admin/tech/collect/{$t['id']}");
$b = T::save('tech1', "/admin/tech/collect/{$t['id']}", ['recharge_ids' => [$o['unpaid'][0]['id']], 'next' => true, 'next_amount' => '250', 'amount' => '500', 'method' => 'cash']);
T::same('one bill for both months, cash with the technician', [2, true, 'Tech1 Test'], [count($b['lines']), $b['with_staff'], $b['staff']]);
T::same('the ticket is closed', 'closed', T::get('office', "/admin/tickets/{$t['id']}")['status']); T::same('not in the office cash yet', 0.0, $cash('cash', $kid));
T::ok('it shows as cash with me', T::get('tech1', '/admin/tech/collect')['cash'] >= 500);
T::same('the store may not collect', 403, T::ask('store', 'POST', '/admin/collections', [])['code']);

// The morning call list.
$mk = static fn(string $s, int $end): array => T::customer(['service' => $s, 'amount' => '200', 'months' => 1, 'plan_end' => T::day($end)]);
$a = $mk('RailWire', 0); $bb = $mk('TIC', 1); $cc = $mk('TCCL', -1); $far = $mk('TIC', 2); $bs = $mk('BSNL', 0);
$ids = array_column(T::get('office', '/admin/recharge-due?tab=calls&per_page=100'), 'customer_id');
T::ok('called today: ending today, tomorrow, and ended yesterday', !array_diff([$a['id'], $bb['id'], $cc['id']], $ids)); T::ok('not the day after tomorrow, and never BSNL', !in_array($far['id'], $ids, true) && !in_array($bs['id'], $ids, true));
$ka = $a['connections'][0]['id'];
T::refused('next month needs a reason', 'office', "/admin/recharge-due/$ka/call", ['result' => 'next_month'], 422, 'Reason');
T::save('office', "/admin/recharge-due/$ka/call", ['result' => 'next_month', 'reason' => 'Salary comes late']);
$o = T::get('office', "/admin/collections/open/$ka"); T::same('next month: the month is given, unpaid, right after the old one', [1, true, T::day(1)], [count($o['unpaid']), $o['unpaid'][0]['carried'], $o['unpaid'][0]['period_start']]);
T::sql('UPDATE customer_connections SET plan_end = CURDATE() WHERE id = ?', [$ka]);
$kb = $bb['connections'][0]['id']; $r = T::save('office', "/admin/recharge-due/$kb/call", ['result' => 'send', 'staff' => [T::$staff['tech2']]]);
$t = T::get('office', "/admin/tickets/{$r['ticket_id']}"); T::same('send someone: a collection ticket for them', ['collection', 'Tech2 Test'], [$t['kind'], $t['staff'][0]['name']]);
T::same('called twice, still one ticket', $r['ticket_id'], T::save('office', "/admin/recharge-due/$kb/call", ['result' => 'send'])['ticket_id']);
T::save('office', '/admin/collections', ['connection_id' => $kb, 'next' => true, 'next_amount' => '200', 'amount' => '200', 'method' => 'cash']);
T::same('paid at the office: nobody has to go', 'closed', T::get('office', "/admin/tickets/{$r['ticket_id']}")['status']);
T::refused('BSNL is not called', 'office', "/admin/recharge-due/{$bs['connections'][0]['id']}/call", ['result' => 'online'], 409);

// Cash handover.
$w = T::get('office', '/admin/cash-handover/waiting/' . T::$staff['tech1']); $sum = array_sum(array_column($w['bills'], 'amount')); $ids = array_column($w['bills'], 'id');
T::refused('counted less than the bills', 'office', '/admin/cash-handover', ['employee_id' => T::$staff['tech1'], 'bill_ids' => $ids, 'counted' => (string)($sum - 10)], 422, 'counted');
$h = T::save('office', '/admin/cash-handover', ['employee_id' => T::$staff['tech1'], 'bill_ids' => $ids, 'counted' => (string)$sum]);
T::same('received: nothing with the technician', 0.0, (float)T::get('tech1', '/admin/tech/collect')['cash']);
$book = static fn(): float => $lines(array_map('intval', $ids), 'Cash'); T::same('and in the office cash', (float)$sum, $book());
T::refused('the same bills not twice', 'office', '/admin/cash-handover', ['employee_id' => T::$staff['tech1'], 'bill_ids' => $ids, 'counted' => (string)$sum], 409);
T::refused('a handed over bill is not cancelled', 'office', "/admin/collections/{$ids[0]}/cancel", ['reason' => 'x'], 409, 'handed over');
T::save('accounts', "/admin/cash-handover/{$h['id']}/cancel", ['reason' => 'Counted wrong']); T::same('cancelled: back with the technician', [(float)$sum, 0.0], [(float)T::get('tech1', '/admin/tech/collect')['cash'], $book()]);
T::same('a technician cannot receive cash', 403, T::ask('tech1', 'POST', '/admin/cash-handover', [])['code']);
