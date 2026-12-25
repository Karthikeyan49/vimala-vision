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
$cash = static fn(string $kind, int $kid): float => (float)T::one("SELECT COALESCE(SUM(CASE WHEN e.direction = 'in' THEN e.amount ELSE -e.amount END), 0) FROM money_entries e JOIN money_accounts a ON a.id = e.account_id JOIN collections b ON b.id = e.source_id AND e.source = 'collection' WHERE a.kind = ? AND b.connection_id = ?", [$kind, $kid]);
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
