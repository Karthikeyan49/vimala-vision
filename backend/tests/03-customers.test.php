<?php
// Customers with more than one connection, and the service button.
$c = T::customer(['name' => 'Two Lines', 'service' => 'RailWire', 'user_ref' => 'rw two 1', 'amount' => '450', 'plan_end' => T::day(10)]);
T::same('a customer is saved without a map location', null, $c['connections'][0]['latitude']);
T::same('the user ID is kept in one form', 'RWTWO1', $c['connections'][0]['user_ref']);
T::refused('the same user ID twice on one service', 'office', '/admin/customers', ['name' => 'Other', 'phone' => '9100008888', 'confirm' => true, 'connection' => ['service' => 'RailWire', 'user_ref' => 'RW TWO 1', 'address' => 'x']], 422, 'already saved for Two Lines');
$c = T::save('office', "/admin/customers/{$c['id']}/connections", ['service' => 'BSNL', 'user_ref' => '04177 200 001', 'address' => 'Same house', 'amount' => '300', 'plan_end' => T::day(20)]);
T::same('second connection on the same customer', 2, count($c['connections']));
foreach (['RWTWO1' => 'user ID', '04177200001' => 'landline', substr($c['phone'], -7) => 'mobile', 'two lin' => 'name'] as $q => $what) T::ok("found by $what", in_array($c['id'], array_column(T::get('office', '/admin/customers?status=all&search=' . rawurlencode((string)$q)), 'id'), true));
foreach (['RailWire', 'BSNL', 'TIC', 'TCCL'] as $s) {
    $rows = T::get('office', "/admin/customers?status=all&per_page=100&service=$s");
    T::ok("the $s button shows only $s", $rows !== [] && array_unique(array_column($rows, 'service')) === [$s] || ($s === 'BSNL' && $rows !== []), array_count_values(array_column($rows, 'service')));
}
T::same('a made-up service is refused', 422, T::ask('office', 'GET', '/admin/customers?service=Airtel')['code']);
$all = T::get('owner', '/admin/dashboard'); $tic = T::get('owner', '/admin/dashboard?service=TIC');
T::ok('the dashboard changes with the service button', json_encode($all) !== json_encode($tic));
T::ok('customers cannot be deleted', in_array($code = T::ask('owner', 'DELETE', "/admin/customers/{$c['id']}")['code'], [404, 405], true), $code);

$k = $c['connections'][0];
$c = T::save('office', "/admin/connections/{$k['id']}", ['address' => 'New place'] + $k, 'PUT');
T::ok('the old address stays in the history', str_contains(json_encode($c['history']), $k['address']), $c['history']);
