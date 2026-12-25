<?php
// The daily portal file. All files here are made up: no real portal file has been seen.
$head = ['User Name', 'Subscriber', 'Contact', 'House', 'Package', 'Price', 'Expiry Date'];
$map = ['user_ref' => 'User Name', 'name' => 'Subscriber', 'phone' => 'Contact', 'address' => 'House', 'plan' => 'Package', 'amount' => 'Price', 'plan_end' => 'Expiry Date'];
$d = static fn(int $n): string => date('d/m/Y', strtotime(T::day($n)));
$send = static fn(array $rows, string $s = 'TCCL', array $m = []): array => T::save('office', '/admin/uploads', ['service' => $s, 'file_name' => 'made-up.xlsx', 'headers' => $head, 'rows' => $rows, 'mapping' => $m + $map]);
$rows = static fn(int $id, string $kind): array => T::get('office', "/admin/uploads/$id/rows?kind=$kind&per_page=100");
$conn = static fn(string $ref): array => T::row("SELECT k.*, c.name, c.phone, c.status AS c_status FROM customer_connections k JOIN customers c ON c.id = k.customer_id WHERE k.user_ref = ?", [$ref]);

foreach (['28/02/2026' => '2026-02-28', '28-2-26' => '2026-02-28', '2026-02-28 23:59:00' => '2026-02-28', '28 Feb 2026' => '2026-02-28', '28-FEB-2026' => '2026-02-28', '46081' => '2026-02-28', '' => null, '30/02/2026' => false, 'soon' => false] as $in => $want) T::same("date \"$in\"", $want, Uploads::date((string)$in));
T::same('a month-first file', '2026-02-03', Uploads::date('02/03/2026', 'mdy'));

T::customer(['service' => 'TCCL', 'user_ref' => 'UP1', 'name' => 'Up One', 'phone' => '9222200001', 'address' => 'Old lane', 'amount' => '200', 'plan_end' => T::day(-2)]);
T::customer(['service' => 'TCCL', 'user_ref' => 'UP2', 'name' => 'Up Two', 'phone' => '9222200002', 'address' => 'Second lane', 'amount' => '200', 'plan_end' => T::day(20)]);
T::customer(['service' => 'TCCL', 'user_ref' => 'UP3', 'name' => 'Up Three', 'phone' => '9222200003', 'address' => 'Third lane', 'amount' => '200', 'plan_end' => T::day(-10)]);
T::customer(['service' => 'TCCL', 'user_ref' => 'UP4', 'name' => 'Up Four', 'phone' => '9222200004', 'address' => 'Fourth lane', 'amount' => '200', 'plan_end' => T::day(100)]);
T::customer(['service' => 'TCCL', 'user_ref' => 'UP9', 'name' => 'Up Nine', 'phone' => '9222200019', 'plan_end' => T::day(5)]);
$file = [
    ['up1', 'Up One', '9222200001', '', '', '200', $d(28)],              // recharged, address blank
    ['UP2', 'Up Two', '9222200099', 'Second lane', '', '200', $d(20)],   // mobile changed
    ['UP3', '', '', '', '', '', $d(-10)],                                // expired, everything else blank
    ['UP4', 'Up Four', '9222200004', '', '', '', $d(10)],                // the portal ends long before our own date
    ['UP5', 'Up Five', '9222200005', 'Fifth lane', 'TV Gold', '250', $d(15)], // new
    ['UP6', '', '', '', '', '', $d(15)],                                 // unknown, nothing to add it with
    ['', 'Nobody', '9222200007', '', '', '', ''],                        // no user ID
    ['UP5', 'Up Five', '9222200005', '', '', '', $d(15)],                // twice in the file
    ['UP2B', 'Up Two', '9222200002', 'Shop', '', '200', $d(9)],          // a second line of Up Two
];
$u = $send($file); $c = $u['counts'];
T::same('the preview: new, recharged, expired, changed, not matched, to check', [2, 1, 1, 1, 1, 3], [$c['new'], $c['recharged'], $c['expired'], $c['changed'], $c['not_matched'], $c['check']]);
T::ok('customers missing from the file are only listed', $c['missing'] >= 1, $c);
T::same('nothing changes before Apply', [T::day(-2), '9222200002'], [$conn('UP1')['plan_end'], $conn('UP2')['phone']]); T::same('no new customer before Apply', [], $conn('UP5'));
T::refused('store may not upload', 'store', '/admin/uploads', [], 403);
T::save('office', "/admin/uploads/{$u['id']}/apply");
$one = $conn('UP1');
T::same('recharged: the new end date', T::day(28), $one['plan_end']); T::same('a blank address in the file wipes nothing', 'Old lane', $one['address']);
T::same('the recharge is paid online', ['paid', 'online', '200.00'], array_values(T::row('SELECT status, paid_via, paid_amount FROM recharges WHERE connection_id = ?', [$one['id']])));
T::same('the changed mobile is taken over', '9222200099', $conn('UP2')['phone']);
T::same('blank name, mobile and address wipe nothing', ['Up Three', '9222200003', 'Third lane'], [$conn('UP3')['name'], $conn('UP3')['phone'], $conn('UP3')['address']]);
T::same('a date that goes backwards is not applied', T::day(100), $conn('UP4')['plan_end']);
T::same('the new customer is there', ['Up Five', 'Fifth lane', 'TV Gold'], [$conn('UP5')['name'], $conn('UP5')['address'], $conn('UP5')['plan_name']]);
T::same('the same person with a second line is one customer', $conn('UP2')['customer_id'], (int)$conn('UP2B')['customer_id'] ?: null);
T::refused('applied only once', 'office', "/admin/uploads/{$u['id']}/apply", [], 409);

$all = [T::one('SELECT COUNT(*) FROM customers'), T::one('SELECT COUNT(*) FROM customer_connections'), T::one('SELECT COUNT(*) FROM recharges')];
$again = $send($file); $c = $again['counts'];
T::same('the same file again: nothing new, recharged or changed', [0, 0, 0], [$c['new'], $c['recharged'], $c['changed']]); T::ok('and it says the file was applied before', $again['applied_before'] !== null);
T::save('office', "/admin/uploads/{$again['id']}/apply");
T::same('no duplicates after applying it twice', $all, [T::one('SELECT COUNT(*) FROM customers'), T::one('SELECT COUNT(*) FROM customer_connections'), T::one('SELECT COUNT(*) FROM recharges')]);

// The office corrects a mobile by hand; the portal keeps sending its old one.
$two = $conn('UP2'); T::save('office', "/admin/customers/{$two['customer_id']}", ['name' => 'Up Two', 'phone' => '9222200055'], 'PUT');
$c = $send($file); T::same('a correction made here is not changed back every day', 0, $c['counts']['changed']);
$new = $file; $new[1][2] = '9222200066'; $c = $send($new); T::same('until the portal itself sends another number', 1, $c['counts']['changed']);

T::refused('only the newest file can be undone', 'office', "/admin/uploads/{$u['id']}/undo", [], 409, 'later');
T::save('office', "/admin/uploads/{$again['id']}/undo");
$t5 = T::save('office', '/admin/tickets', ['kind' => 'issue', 'connection_id' => (int)$conn('UP5')['id'], 'problem' => 'Red light']);
$r = T::ask('office', 'POST', "/admin/uploads/{$u['id']}/undo"); T::same('undo works', 200, $r['code']);
T::ok('a new customer with a ticket is kept', str_contains($r['message'], '1 kept') && $conn('UP5')['status'] === 'active', $r['message']);
T::same('undone: the old end date is back', T::day(-2), $conn('UP1')['plan_end']); T::same('undone: the recharge is gone', 0, (int)T::one('SELECT COUNT(*) FROM recharges WHERE connection_id = ?', [$one['id']]));
T::same('undone: a mobile corrected by hand stays', '9222200055', $conn('UP2')['phone']);
T::same('undone: the added line is hidden, its customer stays', ['removed', 'active'], [$conn('UP2B')['status'], $conn('UP2B')['c_status']]);
$back = $send($file); T::save('office', "/admin/uploads/{$back['id']}/apply"); T::same('applied again after undo: still one of each', [1, 'active'], [(int)T::one("SELECT COUNT(*) FROM customer_connections WHERE user_ref = 'UP2B'"), $conn('UP2B')['status']]);

// Somebody was sent to collect: the portal shows the recharge, the money is still to come.
T::customer(['service' => 'TIC', 'user_ref' => 'OWE1', 'name' => 'Owe One', 'phone' => '9222200011', 'amount' => '300', 'plan_end' => T::day(-1)]);
T::save('office', '/admin/tickets', ['kind' => 'collection', 'connection_id' => (int)$conn('OWE1')['id']]);
$u = $send([['OWE1', 'Owe One', '9222200011', '', '', '300', $d(29)]], 'TIC'); T::ok('the preview says it is to be collected', str_contains($rows($u['id'], 'recharged')[0]['note'], 'To be collected'), $rows($u['id'], 'recharged'));
T::save('office', "/admin/uploads/{$u['id']}/apply"); T::same('and the month is unpaid', 'unpaid', T::one('SELECT status FROM recharges WHERE connection_id = ?', [$conn('OWE1')['id']]));
$u = $send([['OWE1', 'Owe One', '9222200011', '', '', '300', $d(31)]], 'TIC'); T::same('two days difference is the same recharge', [0, 1], [$u['counts']['recharged'], $u['counts']['changed']]);
$saved = T::get('office', '/admin/uploads/columns/TIC')['saved']; T::same('the columns are remembered for the service', 'Expiry Date', $saved['plan_end']);
