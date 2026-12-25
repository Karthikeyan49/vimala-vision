<?php
// One month worked out by hand: May 2020, so nothing from the other tests is in it.
$in = ['from' => '2020-05-01', 'to' => '2020-05-31']; $q = http_build_query($in); $acc = 'accounts';
$ids = array_column(T::ask('accounts', 'GET', '/admin/cash-bank')['raw']['summary']['accounts'], 'id', 'kind'); $bal = static fn(string $kind): float => (float)array_column(T::ask('accounts', 'GET', '/admin/cash-bank')['raw']['summary']['accounts'], 'balance', 'kind')[$kind];

// No share entered: no made-up profit.
$tic = T::customer(['service' => 'TIC', 'amount' => '300', 'months' => 1, 'plan_end' => '2020-05-09'])['connections'][0]['id'];
$rw1 = T::customer(['service' => 'RailWire', 'amount' => '500', 'months' => 1, 'plan_end' => '2020-05-09'])['connections'][0]['id']; $rw2 = T::customer(['service' => 'RailWire', 'amount' => '600', 'months' => 1, 'plan_end' => '2020-05-19'])['connections'][0]['id'];
$c0 = $bal('cash'); $b0 = $bal('bank');
$take = static fn(int $k, string $a, string $m, string $on): array => T::save('accounts', '/admin/collections', ['connection_id' => $k, 'next' => true, 'next_amount' => $a, 'amount' => $a, 'method' => $m, 'collected_on' => $on]);
$take($tic, '300', 'cash', '2020-05-10'); $take($rw1, '500', 'gpay', '2020-05-10'); $last = $take($rw2, '600', 'online', '2020-05-20');
T::same('300 in cash, 1100 in the bank', [300.0, 1100.0], [$bal('cash') - $c0, $bal('bank') - $b0]);
$p = T::get($acc, "/admin/profit-loss?$q"); T::same('without a share there is no profit figure', [1400.0, null, null], [(float)$p['collected'], $p['total_income'], $p['profit']]); T::ok('and it says for which services', !array_diff(['RailWire', 'TIC'], $p['missing']));
T::refused('BSNL has no share of a collection', $acc, '/admin/provider-share', ['service' => 'BSNL', 'percent' => '50', 'from_date' => '2020-01-01'], 422); T::refused('at most 100 percent', $acc, '/admin/provider-share', ['service' => 'TIC', 'percent' => '101', 'from_date' => '2020-01-01'], 422);
foreach ([['TIC', '50', '2020-01-01'], ['RailWire', '40', '2020-01-01']] as [$s, $n, $d]) T::save($acc, '/admin/provider-share', ['service' => $s, 'percent' => $n, 'from_date' => $d]);
T::refused('a new share for days that have bills is asked about', $acc, '/admin/provider-share', ['service' => 'RailWire', 'percent' => '45', 'from_date' => '2020-05-15'], 409, 'split again');
T::save($acc, '/admin/provider-share', ['service' => 'RailWire', 'percent' => '45', 'from_date' => '2020-05-15', 'confirm' => true]);
$sh = static fn(string $s): array => array_column(T::get('accounts', "/admin/provider-share?$q")['services'], null, 'service')[$s];
T::same('TIC: 150 ours, 150 theirs', [150.0, 150.0], [(float)$sh('TIC')['ours'], (float)$sh('TIC')['theirs']]); T::same('RailWire: 40% of 500 and 45% of 600', 470.0, (float)$sh('RailWire')['ours']);
$owed = (float)$sh('RailWire')['to_pay']; T::save($acc, '/admin/provider-share/payments', ['service' => 'RailWire', 'direction' => 'paid', 'amount' => '400', 'paid_on' => '2020-05-25', 'account_id' => $ids['bank']]);
T::same('paying RailWire lowers what is left', $owed - 400, (float)$sh('RailWire')['to_pay']); T::same('and the bank', 700.0, $bal('bank') - $b0);
T::save($acc, '/admin/provider-share/payments', ['service' => 'BSNL', 'direction' => 'received', 'amount' => '800', 'paid_on' => '2020-05-26', 'account_id' => $ids['bank']]);

// Installation, other income, a sale, an order, expenses.
$cid = (int)T::one('SELECT customer_id FROM customer_connections WHERE id = ?', [$tic]);
T::sql("INSERT INTO collections (receipt_no, customer_id, connection_id, service, amount, method, collected_on) VALUES ('BILL-T1', ?, ?, 'TIC', 1000, 'cash', '2020-05-11')", [$cid, $tic]);
T::sql("INSERT INTO collection_lines (collection_id, kind, description, amount) SELECT id, 'installation', 'Installation', 1000 FROM collections WHERE receipt_no = 'BILL-T1'");
T::save($acc, '/admin/other-income', ['type' => 'Scrap sale', 'amount' => '250', 'on' => '2020-05-14', 'account_id' => $ids['cash'], 'who' => 'Test buyer']);
$sup = T::save('store', '/admin/mptv-vendors', ['name' => 'Accounts Supplier', 'phone' => '9200000088', 'gstin' => '33ABCDE1234F1Z5']);
$it = T::save('store', '/admin/products', ['name' => 'Accounts splitter', 'type' => 'Splitter', 'kind' => 'customer', 'unit' => 'Piece', 'buy_price' => '100', 'price' => '118', 'gst_rate' => '18', 'hsn_code' => '8517']);
$po = T::save('store', '/admin/mptv-purchase-orders', ['vendor_id' => $sup['id'], 'request_date' => '2020-05-03', 'items' => [['item_kind' => 'stock', 'product_id' => $it['id'], 'product_name' => 'Accounts splitter', 'uom' => 'Piece', 'quantity' => 10, 'rate' => 100, 'amount' => 1000, 'gst_rate' => 18]]]);
T::save('store', '/admin/mptv-goods-receipts', ['purchase_request_id' => $po['id'], 'received_on' => '2020-05-05', 'supplier_bill_no' => 'S-77', 'lines' => [['item_id' => $po['items'][0]['id'], 'quantity' => 10]]]);
$sale = T::save($acc, '/admin/mptv-sales', ['customer_id' => $cid, 'sold_on' => '2020-05-12', 'party_type' => 'customer', 'payment_mode' => 'cash', 'items' => [['product_id' => $it['id'], 'quantity' => 2, 'unit_price' => 118, 'gst_rate' => 18]]]);
T::save($acc, "/admin/mptv-sales/{$sale['id']}/confirm", []); $c1 = $bal('cash');
$sale = T::save($acc, "/admin/mptv-sales/{$sale['id']}/payments", ['amount' => 236, 'method' => 'Cash', 'paid_on' => '2020-05-12']); T::same('a sale paid in cash is in the book', 236.0, $bal('cash') - $c1);
$ex = ['type' => 'Rent', 'amount' => '2000', 'on' => '2020-05-02', 'account_id' => $ids['bank'], 'who' => 'Test owner'];
T::refused('office cannot write expenses', 'office', '/admin/expenses', $ex, 403); T::refused('not for tomorrow', $acc, '/admin/expenses', ['on' => T::day(1)] + $ex, 422, 'after today'); T::refused('an account is needed', $acc, '/admin/expenses', ['account_id' => ''] + $ex, 422);
$b1 = $bal('bank'); $e = T::save($acc, '/admin/expenses', $ex); T::same('rent leaves the bank', -2000.0, $bal('bank') - $b1);
T::save($acc, '/admin/expenses', ['type' => 'Fuel', 'amount' => '590', 'gst_amount' => '90', 'gstin' => '33ABCDE1234F1Z5', 'bill_no' => 'F1', 'who' => 'Test pump', 'on' => '2020-05-08'] + $ex);
T::refused('the same bill twice is asked about', $acc, '/admin/expenses', ['type' => 'Fuel', 'amount' => '590', 'bill_no' => 'F1', 'who' => 'Test pump'] + $ex, 409, 'already'); T::refused('more cash than there is, is asked about', $acc, '/admin/expenses', ['amount' => '9999999', 'account_id' => $ids['cash']] + $ex, 409, 'only');
$bad = T::save($acc, '/admin/expenses', ['amount' => '77'] + $ex); T::save($acc, "/admin/expenses/{$bad['id']}/cancel", ['reason' => 'Typed twice']); T::same('a cancelled expense is back in the bank', -2590.0, $bal('bank') - $b1); T::refused('cancelled only once', $acc, "/admin/expenses/{$bad['id']}/cancel", ['reason' => 'x'], 409);
T::ask($acc, 'POST', "/admin/expenses/{$e['id']}/photo", [], ['photo' => T::photo()]); T::ok('the bill photo is kept', T::get($acc, "/admin/expenses/{$e['id']}")['photo_id'] > 0);

// By hand: 150 + 470 + 1000 + 800 + 250 + 236 = 2906 in. 1180 + 2000 + 590 = 3770 out.
$p = T::get($acc, "/admin/profit-loss?$q"); T::same('Profit & Loss is the hand calculation', [2906.0, 3770.0, -864.0, 1400.0], [(float)$p['total_income'], (float)$p['total_costs'], (float)$p['profit'], (float)$p['collected']]);
T::same('the month table says the same', -864.0, (float)array_column($p['months'], 'profit', 'month')['2020-05-01']); T::same('April has nothing', 0.0, (float)array_column($p['months'], 'profit', 'month')['2020-04-01']);

// GST: nothing until Settings say what the bill covers.
$g = T::get($acc, "/admin/gst?$q"); T::same('not decided: no tax on sales is shown', [null, null, null], [$g['covers'], $g['sold'], $g['hsn']]); T::same('purchases are there: 180 + 90', 270.0, (float)$g['totals']['bought']['tax']);
$set = static fn(string $v) => T::sql("INSERT INTO settings (tenant_id, setting_key, setting_value) VALUES (1, 'gst_bill_covers', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [$v]);
// 22.88 + 38.14 + 45.76 + 76.27 + 18.00 = 201.05 for each half.
$set('full'); $g = T::get($acc, "/admin/gst?$q"); T::same('the full recharge', [2636.0, 201.05, 201.05, 2233.9], [(float)$g['totals']['sold']['value'], (float)$g['totals']['sold']['cgst'], (float)$g['totals']['sold']['sgst'], (float)$g['totals']['sold']['taxable']]);
// 11.44 + 15.25 + 20.59 + 76.27 + 18.00 = 141.55 for each half.
$set('share'); $g = T::get($acc, "/admin/gst?$q"); T::same('only our share', [1856.0, 141.55], [(float)$g['totals']['sold']['value'], (float)$g['totals']['sold']['cgst']]);
T::same('HSN 8517: 2 pieces, 36 tax', [2.0, 36.0], [(float)array_column($g['hsn'], 'qty', 'hsn')['8517'], (float)(array_column($g['hsn'], 'cgst', 'hsn')['8517'] * 2)]); T::same('the register, the HSN summary and the month agree', [(float)$g['totals']['sold']['cgst'], (float)$g['totals']['sold']['cgst']], [round(array_sum(array_column($g['hsn'], 'cgst')), 2), (float)array_column(array_column($g['months'], 'sold', 'month'), 'cgst')[1]]);
$set('');

$to = T::get($acc, '/admin/supplier-payments?tab=to_pay&dir=asc'); T::same('the supplier is under To pay', 1180.0, (float)(array_column($to, 'balance', 'id')[$sup['id']] ?? 0)); T::ok('the largest debt first', array_column($to, 'balance') === (static function ($x) { rsort($x); return $x; })(array_column($to, 'balance')));
// Paying the supplier: 1180 for the order and 20 as an advance; then taken back.
$pay = ['kind' => 'payment', 'amount' => '1200', 'payment_method' => 'Bank', 'entry_date' => '2020-05-28', 'allocations' => [['purchase_request_id' => $po['id'], 'amount' => 1180]]]; $b1 = $bal('bank');
T::refused('the store does not pay', 'store', "/admin/mptv-vendors/{$sup['id']}/entries", $pay, 403); T::save($acc, "/admin/supplier-payments/{$sup['id']}/pay", $pay);
T::same('1200 left the bank, 20 is an advance', [-1200.0, -20.0], [$bal('bank') - $b1, (float)T::get($acc, "/admin/supplier-payments/{$sup['id']}")['balance']]);
$rows = array_values(array_filter(T::get($acc, '/admin/supplier-payments?tab=payments'), static fn($x) => $x['vendor_id'] === $sup['id'])); $one = array_values(array_filter($rows, static fn($x) => (float)$x['amount'] === 1180.0))[0];
T::save($acc, "/admin/supplier-payments/{$one['id']}/cancel", ['reason' => 'Bounced']); $s = T::get($acc, "/admin/supplier-payments/{$sup['id']}"); T::same('cancelled: the order is open again', [1160.0, 1180.0], [(float)$s['balance'], (float)$s['purchases'][0]['outstanding']]); T::same('and the bank has it back', -20.0, $bal('bank') - $b1);
T::refused('cancelled only once', $acc, "/admin/supplier-payments/{$one['id']}/cancel", ['reason' => 'x'], 409);

// The book: a transfer, and opening balances.
$c1 = $bal('cash'); $b1 = $bal('bank'); T::refused('not into the same account', $acc, '/admin/cash-bank/transfer', ['from_id' => $ids['cash'], 'to_id' => $ids['cash'], 'amount' => '10'], 422);
T::save($acc, '/admin/cash-bank/transfer', ['from_id' => $ids['cash'], 'to_id' => $ids['bank'], 'amount' => '100', 'entry_on' => '2020-05-29', 'confirm' => true]); T::same('cash to the bank', [-100.0, 100.0], [$bal('cash') - $c1, $bal('bank') - $b1]);
$sum = T::ask($acc, 'GET', "/admin/cash-bank?$q&account_id={$ids['bank']}")['raw']['summary']['book']; T::same('opening + in - out = closing', round($sum['opening'] + $sum['in'] - $sum['out'], 2), (float)$sum['closing']);
$tid = (int)T::one("SELECT MAX(source_id) FROM money_entries WHERE source = 'transfer'"); T::save($acc, "/admin/cash-bank/transfer/$tid/cancel", ['reason' => 'Wrong day']); T::same('transfer cancelled', [0.0, 0.0], [$bal('cash') - $c1, $bal('bank') - $b1]);
T::refused('an opening balance needs its day', $acc, '/admin/cash-bank/accounts', ['name' => 'Second bank', 'kind' => 'bank', 'opening' => '5000'], 422, 'day'); T::save($acc, '/admin/cash-bank/accounts', ['name' => 'Second bank', 'kind' => 'bank', 'opening' => '5000', 'opening_on' => '2020-05-01']);
T::same('it starts with its opening balance', 5000.0, (float)array_column(T::ask($acc, 'GET', '/admin/cash-bank')['raw']['summary']['accounts'], 'balance', 'name')['Second bank']);
foreach (['cash-bank', 'expenses', 'other-income', 'provider-share', 'supplier-payments', 'gst', 'profit-loss'] as $path) foreach (['office', 'store', 'tech1'] as $who) T::same("$who may not open $path", 403, T::ask($who, 'GET', "/admin/$path")['code']);
