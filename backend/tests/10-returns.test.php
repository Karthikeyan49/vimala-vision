<?php
// A replaced ONT, tracked by its MAC out and back.
$tech = T::$staff['tech2']; $here = ['latitude' => 13.0846, 'longitude' => 79.6705];
$ont = T::save('store', '/admin/products', ['name' => 'Return ONT', 'type' => 'ONT', 'kind' => 'returnable', 'unit' => 'Piece', 'buy_price' => '900', 'price' => '1180', 'gst_rate' => '18', 'critical_level' => '2']);
$split = T::save('store', '/admin/products', ['name' => 'Return splitter', 'type' => 'Splitter', 'kind' => 'customer', 'unit' => 'Piece', 'buy_price' => '60', 'price' => '90', 'gst_rate' => '18']);
T::save('store', "/admin/products/{$ont['id']}/stock", ['why' => 'opening', 'make' => 'Maker', 'macs' => ['E0:00:00:00:00:01', 'E0:00:00:00:00:02', 'E0:00:00:00:00:03']]);
$v = T::save('store', '/admin/mptv-vendors', ['name' => 'Return Supplier', 'phone' => '9200000077']);
$have = static fn(): float => (float)T::get('store', "/admin/products/{$ont['id']}")['on_hand'];
$give = static fn(string $mac): array => T::save('store', '/admin/indents', ['employee_id' => $tech, 'reason' => 'replacement', 'issue' => true, 'items' => [['product_id' => $ont['id'], 'qty' => 1, 'mac' => $mac]]]);
$unit = static fn(string $mac): int => (int)T::one('SELECT id FROM machines WHERE mac_address = ?', [$mac]);
$c = T::customer(); $kid = $c['connections'][0]['id'];
$fix = static function (string $mac, string $why) use ($tech, $kid, $ont, $unit, $give, $here): array {
    $give($mac); $t = T::save('office', '/admin/tickets', ['kind' => 'issue', 'connection_id' => $kid, 'problem' => 'Red light', 'staff' => [$tech], 'confirm' => true]);
    foreach (['issue', 'power'] as $p) T::ask('tech2', 'POST', "/admin/tech/tickets/{$t['id']}/photos", ['type' => $p], ['photo' => T::photo()]);
    return T::save('tech2', "/admin/tech/tickets/{$t['id']}/finish", ['result' => 'full', 'power_reading' => '-20', 'found' => 'x', 'items_reason' => $why, 'items' => [['product_id' => $ont['id'], 'qty' => 1, 'machine_id' => $unit($mac)]]] + $here);
};
$fix('E0:00:00:00:00:01', 'replacement'); T::same('two left on the shelf', 2.0, $have());
T::same('at the customer, by its MAC', [$c['id'], 'active'], array_values(T::row('SELECT customer_id, status FROM machines WHERE mac_address = ?', ['E0:00:00:00:00:01'])));
$fix('E0:00:00:00:00:02', 'epon_gpon'); T::same('and one', 1.0, $have());
T::ok('at the critical level the dashboard warns', in_array('Return ONT', array_column(T::get('store', '/admin/inventory/dashboard')['low_items'], 'name'), true));
$card = T::get('office', "/admin/customers/{$c['id']}"); T::same('the change to GPON is its own reason', ['epon_gpon', 'GPON'], [$card['items'][0]['reason'] === 'epon_gpon' || $card['items'][1]['reason'] === 'epon_gpon' ? 'epon_gpon' : '', $card['connections'][0]['technology']]);
$wait = array_values(array_filter(T::get('store', '/admin/returns?status=pending'), static fn($x) => $x['mac'] === 'E0:00:00:00:00:01'))[0];
T::same('the first ONT is return pending with the technician', ['Tech2 Test', 'epon_gpon'], [$wait['staff'], $wait['reason']]);
$url = "/admin/returns/{$wait['id']}"; $rec = ['condition' => 'not_working', 'next' => 'in_service', 'received_mac' => 'E0:00:00:00:00:01'];
T::refused('office cannot receive it', 'office', "$url/receive", $rec, 403);
T::refused('another MAC came back: asked first', 'store', "$url/receive", ['received_mac' => 'E0:00:00:00:00:99'] + $rec, 409, 'expected');
T::refused('a broken one does not go on the shelf', 'store', "$url/receive", ['next' => 'in_stock'] + $rec, 422, 'working');
$x = T::save('store', "$url/receive", ['vendor_id' => $v['id']] + $rec); T::same('in service', ['in_service', 'under_repair'], [$x['status'], T::one('SELECT status FROM machines WHERE mac_address = ?', ['E0:00:00:00:00:01'])]);
T::refused('received only once', 'store', "$url/receive", $rec, 409);
$x = T::save('store', "$url/back", ['next' => 'in_stock']); T::same('serviced and back on the shelf', ['in_stock', 2.0], [$x['status'], $have()]);
T::same('its whole way is written down', ['received', 'issued', 'installed', 'taken_back', 'to_service', 'back_in_stock'], array_reverse(array_column($x['history'], 'what')));

// Exchanged at half price: the supplier owes us less, or we owe them less.
$fix('E0:00:00:00:00:03', 'replacement'); $wait = array_values(array_filter(T::get('store', '/admin/returns?status=pending'), static fn($x) => $x['mac'] === 'E0:00:00:00:00:02'))[0];
T::same('half the buying price is offered', 450.0, (float)$wait['half_price']); $url = "/admin/returns/{$wait['id']}";
$x = T::save('store', "$url/receive", ['condition' => 'not_working', 'next' => 'exchanged', 'received_mac' => 'E00000000002', 'vendor_id' => $v['id'], 'amount' => '450']);
T::same('exchanged: on the supplier\'s account', ['exchanged', -450.0], [$x['status'], (float)T::get('store', "/admin/mptv-vendors/{$v['id']}")['balance']]);

// Recovery: who, the ticket, the store, closed.
$old = T::customer(['service' => 'TIC', 'plan_end' => T::day(-120), 'make' => 'Other', 'mac' => 'E0:00:00:00:00:AA']); $k2 = $old['connections'][0]['id'];
$leave = T::customer(['service' => 'TIC', 'plan_end' => T::day(20)]); T::save('office', "/admin/connections/{$leave['connections'][0]['id']}/disconnect", ['disconnect_on' => T::day(3), 'reason' => 'Moving away']);
$ids = array_column(T::get('office', '/admin/recovery?tab=decide&per_page=100'), 'id');
T::ok('to decide: inactive for 3 months, and leaving in 3 days', in_array($k2, $ids, true) && in_array($leave['connections'][0]['id'], $ids, true) && !in_array($kid, $ids, true));
T::save('office', '/admin/recovery', ['connection_ids' => [$k2], 'staff' => [$tech]]); T::ok('with a ticket it is not asked again', !in_array($k2, array_column(T::get('office', '/admin/recovery?tab=decide&per_page=100'), 'id'), true));
$t = array_values(array_filter(T::get('office', '/admin/recovery?tab=open'), static fn($x) => $x['connection_id'] === $k2))[0]; $d = T::get('tech2', "/admin/tech/tickets/{$t['id']}");
$want = ['ONT' => true, 'Splitter' => true]; T::save('tech2', "/admin/tech/tickets/{$t['id']}/finish", ['items' => array_map(static fn($i) => ['id' => $i['id'], 'recovered' => isset($want[$i['label']]), 'reason' => 'Customer kept it'], $d['recovery'])]);
$w = array_values(array_filter(T::get('store', '/admin/returns?status=pending'), static fn($x) => $x['ticket_id'] === $t['id'])); T::same('two items wait for the store', 2, count($w));
foreach (array_reverse($w) as $i) {
    if ($i['item_name'] === 'ONT') { T::refused('an ONT from before this system: which item is it?', 'store', "/admin/returns/{$i['id']}/receive", ['condition' => 'working', 'next' => 'in_stock', 'received_mac' => 'E0:00:00:00:00:AA'], 422, 'which item'); T::save('store', "/admin/returns/{$i['id']}/receive", ['condition' => 'working', 'next' => 'in_stock', 'received_mac' => 'E0:00:00:00:00:AA', 'product_id' => $ont['id']]); T::same('it has a record by its MAC now', 'in_stock', T::one('SELECT status FROM machines WHERE mac_address = ?', ['E0:00:00:00:00:AA'])); T::same('still waiting for the splitter', 'fixed', T::get('office', "/admin/tickets/{$t['id']}")['status']); }
    else T::save('store', "/admin/returns/{$i['id']}/receive", ['condition' => 'working', 'next' => 'in_stock', 'product_id' => $split['id']]);
}
T::same('the splitter is counted again', 1.0, (float)T::get('store', "/admin/products/{$split['id']}")['on_hand']); T::same('and the ticket is closed', 'closed', T::get('office', "/admin/tickets/{$t['id']}")['status']);
