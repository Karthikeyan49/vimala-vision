<?php
// Buying, receiving by MAC, selling, and the critical level.
$v = T::save('store', '/admin/mptv-vendors', ['name' => 'Test Supplier', 'phone' => '9200000001', 'gstin' => '']);
$cable = T::save('store', '/admin/products', ['name' => 'Test cable', 'type' => 'Cable', 'kind' => 'customer', 'unit' => 'Metre', 'critical_level' => '100', 'buy_price' => '6', 'price' => '9', 'gst_rate' => '18']);
$ont = T::save('store', '/admin/products', ['name' => 'Test ONT', 'type' => 'ONT', 'kind' => 'returnable', 'unit' => 'Piece', 'critical_level' => '1', 'buy_price' => '800', 'price' => '1180', 'gst_rate' => '18']);
$po = T::save('store', '/admin/mptv-purchase-orders', ['vendor_id' => $v['id'], 'request_date' => T::day(0), 'items' => [['item_kind' => 'stock', 'product_id' => $cable['id'], 'product_name' => 'Test cable', 'uom' => 'Metre', 'quantity' => 500, 'rate' => 6, 'amount' => 3000, 'gst_rate' => 18], ['item_kind' => 'stock', 'product_id' => $ont['id'], 'product_name' => 'Test ONT', 'uom' => 'Piece', 'quantity' => 2, 'rate' => 800, 'amount' => 1600, 'gst_rate' => 18]]]);
$lines = $po['items'];
T::same('order total with GST: 3000 + 1600 + 18%', 5428.0, (float)array_sum(array_map(static fn($l) => $l['amount'] + $l['cgst'] + $l['sgst'] + $l['igst'], $lines)));
$grn = static fn(array $units): array => ['purchase_request_id' => $po['id'], 'received_on' => T::day(0), 'supplier_bill_no' => 'B1', 'lines' => [['item_id' => $lines[0]['id'], 'quantity' => 500], ['item_id' => $lines[1]['id'], 'quantity' => 2, 'units' => $units]]];
T::refused('an ONT without its MAC is not received', 'store', '/admin/mptv-goods-receipts', $grn([['mac' => 'A0:00:00:00:00:01']]), 422);
$g = T::save('store', '/admin/mptv-goods-receipts', $grn([['mac' => 'a0-00-00-00-00-01', 'make' => 'Test'], ['mac' => 'A00000000002', 'make' => 'Test']]));
T::same('500 metres on the shelf', 500.0, (float)T::get('store', "/admin/products/{$cable['id']}")['on_hand']);
$o = T::get('store', "/admin/products/{$ont['id']}"); T::same('two ONTs on the shelf', 2.0, (float)$o['on_hand']);
T::same('the MAC is kept in one form', 1, (int)T::one("SELECT COUNT(*) FROM machines WHERE mac_address = 'A0:00:00:00:00:01'"));
$c = T::customer(); $unit = (int)T::one("SELECT id FROM machines WHERE mac_address = 'A0:00:00:00:00:01'");
$over = ['customer_id' => $c['id'], 'sold_on' => T::day(0), 'party_type' => 'customer', 'payment_mode' => 'cash', 'items' => [['product_id' => $cable['id'], 'quantity' => 501, 'unit_price' => 9, 'gst_rate' => 18]]];
$r = T::ask('store', 'POST', '/admin/mptv-sales', $over); T::ok('more than there is cannot be sold', $r['code'] >= 400 || T::ask('store', 'POST', "/admin/mptv-sales/{$r['data']['id']}/confirm")['code'] >= 400, $r['code'] . $r['message']);
