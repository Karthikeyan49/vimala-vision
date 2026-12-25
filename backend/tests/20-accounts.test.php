<?php
// Accounts: one full made-up month, November 2026, worked out by hand in docs/ACCOUNTS-REPORT.md. Every figure here is
// the figure of that page. The percentages, prices and names are invented for the test.
foreach (['Shares', 'Gst', 'Books'] as $f) require_once ROOT_PATH . "/helpers/$f.php";

// ── The rules alone ───────────────────────────────────────────────────────────
T::same('our 40% of 999.00 is 399.60', 399.60, Shares::ours(999.00, 40)); T::same('our 33.33% of 100.05 rounds to the paisa', 33.35, Shares::ours(100.05, 33.33));
$g = Gst::split(118, 18); T::ok('GST inside 118 at 18%: 100 + 9 + 9', $g['taxable'] === 100.0 && $g['cgst'] === 9.0 && $g['sgst'] === 9.0 && $g['igst'] === 0.0, $g);
$g = Gst::split(100, 18); T::ok('GST inside 100: equal halves, and it adds up to 100', $g['cgst'] === 7.63 && $g['sgst'] === 7.63 && $g['taxable'] === 84.74, $g);
$g = Gst::split(100, 18, true); T::ok('another state: IGST', $g['igst'] === 15.25 && $g['cgst'] === 0.0 && $g['taxable'] === 84.75, $g);
$bad = 0; foreach ([0.01, 0.05, 1, 99.99, 333, 501, 12345.67] as $a) foreach ([0, 5, 12, 18, 28] as $r) { $g = Gst::split($a, $r); if (abs($g['taxable'] + $g['cgst'] + $g['sgst'] - $a) > 0.0001 || $g['cgst'] !== $g['sgst']) $bad++; }
T::same('35 amounts and rates: value and tax always add up', 0, $bad);
T::same('a discount shared over lines adds up', 100.0, array_sum(Gst::spread(100, [1, 1, 1])));
T::ok('"Google Pay", "gpay" and "UPI" are one way', Books::method('Google Pay') === 'gpay' && Books::method('gpay') === 'gpay' && Books::method('UPI') === 'gpay' && Books::method('Bank') === 'bank' && Books::method('') === 'other');

// ── Who may open what ─────────────────────────────────────────────────────────
$pages = ['cash-bank', 'expenses', 'other-income', 'provider-share', 'supplier-payments', 'gst', 'profit-loss'];
foreach ($pages as $p) foreach (['owner' => 200, 'accounts' => 200, 'office' => 403, 'store' => 403, 'tech1' => 403] as $who => $code) T::same("$who $p", $code, T::ask($who, 'GET', "/admin/$p")['code']);
T::refused('a technician cannot add an expense', 'tech1', '/admin/expenses', ['type' => 'Fuel', 'amount' => '1'], 403);
T::refused('office cannot set a share', 'office', '/admin/provider-share/shares', ['service' => 'TIC'], 403);
T::sql("INSERT INTO staff_role_modules (tenant_id, staff_role, module_key, access_level) VALUES (1, 'office', 'expenses', 'edit'), (1, 'office', 'photo_cleanup', 'edit')");
T::same('office is refused even when somebody ticks Expenses for it', 403, T::ask('office', 'GET', '/admin/expenses')['code']);
T::ok('and its menu does not show it', !in_array('expenses', T::get('office', '/admin/me')['modules'], true));
T::sql("DELETE FROM staff_role_modules WHERE staff_role = 'office' AND module_key IN ('expenses', 'photo_cleanup')");

// ── The month ─────────────────────────────────────────────────────────────────
$A = 'accounts'; $M = 'month=2026-11'; $N = 'from=2026-11-01&to=2026-11-30';
$acc = array_column(T::get($A, '/admin/cash-bank/accounts'), 'id', 'kind'); $cash = $acc['cash']; $bank = $acc['bank'];
T::save($A, "/admin/cash-bank/accounts/$cash", ['name' => 'Cash', 'opening_balance' => '5000', 'opening_on' => '2026-11-01'], 'PUT');
T::save($A, "/admin/cash-bank/accounts/$bank", ['name' => 'Bank', 'opening_balance' => '20000', 'opening_on' => '2026-11-01'], 'PUT');
T::refused('an opening balance needs its day', $A, "/admin/cash-bank/accounts/$bank", ['name' => 'Bank', 'opening_balance' => '20000'], 422, 'which day', 'PUT');

$who = []; foreach (['RailWire', 'TIC', 'TCCL', 'BSNL'] as $s) { $c = T::customer(['service' => $s, 'user_ref' => $s === 'BSNL' ? '04177399001' : "ACC$s"]); $who[$s] = [$c['id'], $c['connections'][0]['id']]; }
$bill = static function (string $no, string $service, string $day, float $amount, string $method, array $more = [], ?array $lines = null) use ($who): int {
    $row = ['receipt_no' => $no, 'customer_id' => $who[$service][0], 'connection_id' => $who[$service][1], 'service' => $service, 'amount' => $amount, 'method' => $method, 'collected_on' => $day] + $more + ['status' => 'posted', 'with_staff' => 0, 'employee_id' => null];
    T::sql('INSERT INTO collections (' . implode(',', array_keys($row)) . ') VALUES (' . implode(',', array_fill(0, count($row), '?')) . ')', array_values($row));
    $id = (int)T::$pdo->lastInsertId();
    foreach ($lines ?? [['recharge', $amount]] as [$kind, $a]) T::sql('INSERT INTO collection_lines (collection_id, kind, amount) VALUES (?, ?, ?)', [$id, $kind, $a]);
    return $id;
};
$held = static fn(): float => (float)array_sum(array_column(T::ask('accounts', 'GET', '/admin/cash-bank')['raw']['summary']['with_staff'], 'amount')); $heldBefore = $held();
$bill('ACC-1', 'RailWire', '2026-11-05', 10000, 'cash');
$bill('ACC-2', 'RailWire', '2026-11-20', 999, 'gpay');
$b3 = $bill('ACC-3', 'TIC', '2026-11-10', 501, 'cash', ['with_staff' => 1, 'employee_id' => T::$staff['tech1']]);
$bill('ACC-4', 'TCCL', '2026-11-12', 333, 'cash');
$bill('ACC-5', 'RailWire', '2026-11-08', 700, 'cash', ['status' => 'cancelled', 'cancel_reason' => 'Test']);
$bill('ACC-6', 'RailWire', '2026-10-31', 800, 'cash');
$bill('ACC-7', 'RailWire', '2026-12-01', 600, 'cash');
$bill('ACC-8', 'RailWire', '2026-11-25', 1180, 'gpay', [], [['recharge', 590], ['installation', 590]]);
T::sql("INSERT INTO recharges (customer_id, connection_id, service, period_start, period_end, amount, paid_amount, status, paid_on, paid_via) VALUES (?, ?, 'BSNL', '2026-11-15', '2026-12-14', 900, 900, 'paid', '2026-11-15', 'online')", $who['BSNL']);

// No share is set yet: no split and no profit, only the reason.
$s = T::get($A, "/admin/provider-share?$M"); $rw = $s['rows'][0];
T::ok('no share: the collection shows, the split does not', $rw['collected'] === 11589 && $rw['ours'] === null && $rw['theirs'] === null && $rw['share_missing'] === true && $rw['owed'] === null, $rw);
$pl = T::get($A, "/admin/profit-loss?$M");
T::ok('no share: no profit is shown', $pl['profit'] === null && $pl['income'] === null, $pl['profit']); $miss = $pl['missing']; sort($miss); T::same('and it names the services', ['BSNL', 'RailWire', 'TCCL', 'TIC'], $miss);

$share = static fn(string $s, string $p, string $d, array $more = []) => ['service' => $s, 'percent' => $p, 'from_date' => $d] + $more;
T::save($A, '/admin/provider-share/shares', $share('RailWire', '50', '2026-10-01'));
T::ok('one share set, others missing: still no profit', T::get($A, "/admin/profit-loss?$M")['profit'] === null);
T::save($A, '/admin/provider-share/shares', $share('TIC', '50', '2026-10-01')); T::save($A, '/admin/provider-share/shares', $share('TCCL', '30', '2026-10-01')); T::save($A, '/admin/provider-share/shares', $share('BSNL', '40', '2026-10-01'));
T::refused('two shares from the same day', $A, '/admin/provider-share/shares', $share('TIC', '45', '2026-10-01'), 422, 'already');
T::refused('0% is refused', $A, '/admin/provider-share/shares', $share('TIC', '0', '2026-12-01'), 422);
$oct = T::get($A, '/admin/provider-share?month=2026-10')['rows'][0];
T::refused('a change in a month that is over asks first', $A, '/admin/provider-share/shares', $share('RailWire', '40', '2026-11-16'), 409, 'changes the figures');
T::save($A, '/admin/provider-share/shares', $share('RailWire', '40', '2026-11-16', ['confirm' => true]));
T::same('a new share leaves the month before it alone', $oct['ours'], T::get($A, '/admin/provider-share?month=2026-10')['rows'][0]['ours']);

// Money that is typed in.
$e = static fn(string $t, $a, string $d, int $acc, array $m = []) => T::save('accounts', '/admin/expenses', ['type' => $t, 'amount' => (string)$a, 'expense_on' => $d, 'account_id' => $acc] + $m);
$e('Rent', 300, '2026-11-03', $bank); $fuel = $e('Fuel', '450.50', '2026-11-07', $cash); $e('Salary', 800, '2026-11-30', $bank, ['paid_to' => 'Test person']);
$off = $e('Office items', 1180, '2026-11-14', $cash, ['gst_rate' => '18', 'gstin' => '33ABCDE1234F1Z5', 'bill_no' => 'OF-9', 'paid_to' => 'Test Stationery']); $gone = $e('Other', 999, '2026-11-09', $cash);
$sal = $e('Salary', 1, '2026-12-02', $bank, ['employee_id' => T::$staff['tech1']]); T::same('a salary can name the person', 'Tech1 Test', $sal['staff_name']);
T::ok('GST inside an expense', $off['gst']['taxable'] === 1000 && $off['gst']['cgst'] === 90 && $off['gst']['sgst'] === 90, $off['gst']);
$inc = T::save($A, '/admin/other-income', ['type' => 'New connection', 'amount' => '590', 'income_on' => '2026-11-18', 'account_id' => $cash, 'customer_id' => $who['TIC'][0], 'gst_rate' => '18', 'hsn_code' => '9954']);
$inc2 = T::save($A, '/admin/other-income', ['type' => 'Other', 'amount' => '100', 'income_on' => '2026-11-19', 'account_id' => $cash]);
T::save($A, '/admin/cash-bank/transfers', ['from_account_id' => $cash, 'to_account_id' => $bank, 'amount' => '1500', 'moved_on' => '2026-11-13']);
$tr = T::save($A, '/admin/cash-bank/transfers', ['from_account_id' => $cash, 'to_account_id' => $bank, 'amount' => '77', 'moved_on' => '2026-11-13']);

// Goods for 2,000 + 18%, received and part paid.
$v = T::save('store', '/admin/mptv-vendors', ['name' => 'Accounts Supplier', 'phone' => '9200000099', 'gstin' => '33AAAAA0000A1Z5']);
$i = T::save('store', '/admin/products', ['name' => 'Accounts cable', 'type' => 'Cable', 'kind' => 'customer', 'unit' => 'Metre', 'critical_level' => '1', 'buy_price' => '10', 'price' => '17.7', 'gst_rate' => '18', 'hsn_code' => '8544']);
$po = T::save('store', '/admin/mptv-purchase-orders', ['vendor_id' => $v['id'], 'request_date' => '2026-11-06', 'items' => [['item_kind' => 'stock', 'product_id' => $i['id'], 'product_name' => 'Accounts cable', 'uom' => 'Metre', 'quantity' => 200, 'rate' => 10, 'amount' => 2000, 'gst_rate' => 18]]]);
T::save('store', '/admin/mptv-goods-receipts', ['purchase_request_id' => $po['id'], 'received_on' => '2026-11-09', 'supplier_bill_no' => 'SB-77', 'lines' => [['item_id' => $po['items'][0]['id'], 'quantity' => 200]]]);
$form = T::get($A, "/admin/supplier-payments/supplier/{$v['id']}"); T::ok('the payment form knows what is owed', $form['owed'] === 2360 && count($form['orders']) === 1 && $form['orders'][0]['left'] === 2360, $form);
T::save($A, '/admin/supplier-payments', ['supplier_id' => $v['id'], 'amount' => '1000', 'paid_on' => '2026-11-11', 'account_id' => $bank, 'reference' => 'NEFT 1']);
$wrong = T::save($A, '/admin/supplier-payments', ['supplier_id' => $v['id'], 'amount' => '500', 'paid_on' => '2026-11-11', 'account_id' => $cash])['ids'][0];
T::same('two payments: the supplier page agrees', 860, T::get('store', "/admin/mptv-vendors/{$v['id']}")['balance']);
T::refused('more than we owe asks first', $A, '/admin/supplier-payments', ['supplier_id' => $v['id'], 'amount' => '900', 'paid_on' => '2026-11-11', 'account_id' => $bank], 409, 'advance');

// An item sold for 354 with 18% inside, 200 of it paid.
$sale = T::save('owner', '/admin/mptv-sales', ['customer_id' => $who['TCCL'][0], 'sold_on' => '2026-11-22', 'party_type' => 'customer', 'payment_mode' => 'cash', 'items' => [['product_id' => $i['id'], 'quantity' => 20, 'unit_price' => 17.7, 'gst_rate' => 18]]]);
T::save('owner', "/admin/mptv-sales/{$sale['id']}/confirm"); T::save('owner', "/admin/mptv-sales/{$sale['id']}/invoice", ['kind' => 'tax']);
T::save('owner', "/admin/mptv-sales/{$sale['id']}/payments", ['amount' => 200, 'method' => 'Cash', 'paid_on' => '2026-11-22']);

T::refused('paying a provider more than is owed asks first', $A, '/admin/provider-share/payments', ['service' => 'RailWire', 'direction' => 'out', 'amount' => '99999', 'paid_on' => '2026-11-28', 'account_id' => $bank], 409, 'Only');
T::save($A, '/admin/provider-share/payments', ['service' => 'RailWire', 'direction' => 'out', 'amount' => '700', 'paid_on' => '2026-11-28', 'account_id' => $bank]);
T::save($A, '/admin/provider-share/payments', ['service' => 'BSNL', 'direction' => 'in', 'amount' => '300', 'paid_on' => '2026-11-29', 'account_id' => $bank]);
$pw = T::save($A, '/admin/provider-share/payments', ['service' => 'TIC', 'direction' => 'out', 'amount' => '50', 'paid_on' => '2026-11-28', 'account_id' => $bank]);

// ── Cancelling ────────────────────────────────────────────────────────────────
T::refused('a reason is needed', $A, "/admin/expenses/{$gone['id']}/cancel", ['reason' => ''], 422, 'Reason');
foreach (["/admin/expenses/{$gone['id']}", "/admin/other-income/{$inc2['id']}", "/admin/cash-bank/transfers/{$tr['id']}", "/admin/supplier-payments/$wrong", "/admin/provider-share/payments/{$pw['id']}"] as $u) {
    T::save($A, "$u/cancel", ['reason' => 'Typed twice']); T::refused("cancelled once only: $u", $A, "$u/cancel", ['reason' => 'Again'], 409);
}
T::same('a cancelled expense is still there with its reason', 'Typed twice', T::get($A, "/admin/expenses/{$gone['id']}")['cancel_reason']);
T::same('nothing can delete an expense', 405, T::ask($A, 'DELETE', "/admin/expenses/{$gone['id']}")['code']);
T::refused('a cancelled expense cannot be changed', $A, "/admin/expenses/{$gone['id']}", ['type' => 'Fuel'], 409, '', 'PUT');
$x = T::save($A, "/admin/expenses/{$fuel['id']}", ['type' => 'Fuel', 'note' => 'Two bikes', 'amount' => '1', 'expense_on' => '2020-01-01'], 'PUT'); T::ok('an edit cannot change the amount or the day', $x['amount'] === 450.5 && $x['expense_on'] === '2026-11-07' && $x['note'] === 'Two bikes', $x);
$sup = T::get('store', "/admin/mptv-vendors/{$v['id']}"); T::ok('a cancelled supplier payment: balance 1360, paid 1000, order 1360 left', $sup['balance'] === 1360 && $sup['paid_total'] === 1000 && $sup['purchases'][0]['outstanding'] === 1360, [$sup['balance'], $sup['paid_total']]);
$list = T::ask($A, 'GET', '/admin/supplier-payments?status=all&vendor_id=' . $v['id'])['raw']; T::ok('it is listed once, as cancelled', count($list['data']) === 2 && $list['summary']['cancelled'] === 1 && $list['summary']['amount'] === 1000, $list['summary']);

// ── Cash and bank ─────────────────────────────────────────────────────────────
$book = T::ask($A, 'GET', "/admin/cash-bank?$N&per_page=200&dir=asc")['raw']; $a = array_column($book['summary']['accounts'], null, 'id'); $f = static fn(array $x) => [$x['opening'], $x['money_in'], $x['money_out'], $x['closing']];
T::same('cash: 5,000.00 + 11,123.00 - 3,130.50 = 12,992.50', [5000, 11123, 3130.5, 12992.5], $f($a[$cash]));
T::same('bank: 20,000.00 + 3,979.00 - 2,800.00 = 21,179.00', [20000, 3979, 2800, 21179], $f($a[$bank]));
T::same('the last line of the book is the closing balance of both', 34171.5, end($book['data'])['balance']);
T::same('a bill of 501 with the technician is not in the office cash', 0, count(array_filter($book['data'], static fn($l) => $l['ref'] === 'ACC-3')));
T::same('it is shown as cash with staff', $heldBefore + 501.0, $held());
T::same('no cancelled entry is in the book', 0, count(array_filter($book['data'], static fn($l) => $l['ref'] === 'ACC-5' || in_array(abs($l['amount']), [999.0, 77.0, 500.0, 50.0, 100.0], false) && $l['ref'] !== 'ACC-2')));
T::same('BSNL paid online is not in our cash', 0, count(array_filter($book['data'], static fn($l) => abs($l['amount']) == 900)));
$dec = array_column(T::ask($A, 'GET', '/admin/cash-bank?from=2026-12-01&to=2026-12-01')['raw']['summary']['accounts'], null, 'id'); T::same('December opens with what November closed with', 12992.5, $dec[$cash]['opening']); T::same('the bill of 1 December is in December', 600, $dec[$cash]['money_in']);
$oct = array_column(T::ask($A, 'GET', '/admin/cash-bank?from=2026-10-01&to=2026-10-31')['raw']['summary']['accounts'], null, 'id'); T::same('nothing before the opening day is counted', [0, 0, 0, 0], $f($oct[$cash]));
T::refused('an expense before the opening day is refused', $A, '/admin/expenses', ['type' => 'Fuel', 'amount' => '5', 'expense_on' => '2026-10-30', 'account_id' => $cash], 422, 'starts on 01-11-2026');
// The office receives it on 3 December: that day, in the account it was put in. November does not change.
$hand = T::save('office', '/admin/cash-handover', ['employee_id' => T::$staff['tech1'], 'bill_ids' => [$b3], 'counted' => '501', 'handed_on' => '2026-12-03'])['id'];
$at = static fn(string $q, int $id): array => array_column(T::ask('accounts', 'GET', "/admin/cash-bank?$q")['raw']['summary']['accounts'], null, 'id')[$id];
T::same('received in December: November stays', 12992.5, $at($N, $cash)['closing']); T::same('and it is in the cash of 3 December', 501, $at('from=2026-12-03&to=2026-12-03', $cash)['money_in']);
T::save('office', "/admin/cash-handover/$hand/cancel", ['reason' => 'Test']); T::same('handover cancelled: out of the office cash, with the technician again', [0, $heldBefore + 501.0], [$at('from=2026-12-03&to=2026-12-03', $cash)['money_in'], $held()]);

// A real bill made by the office, and cancelled: in the book once, then not at all.
$c = T::customer(['service' => 'TIC', 'amount' => '321', 'months' => 1, 'plan_end' => T::day(-1)]); $now = 'from=' . T::day(0) . '&to=' . T::day(0); $was = [$at($now, $cash)['money_in'], $at($now, $bank)['money_in']];
$b = T::save('office', '/admin/collections', ['connection_id' => $c['connections'][0]['id'], 'next' => true, 'next_amount' => '321', 'amount' => '321', 'method' => 'cash', 'collected_on' => T::day(0)]);
T::same('a bill made on Collections is in the cash once', $was[0] + 321.0, $at($now, $cash)['money_in']);
T::save('office', "/admin/collections/{$b['id']}/cancel", ['reason' => 'Test']); T::same('cancelled there: out of the cash', (float)$was[0], (float)$at($now, $cash)['money_in']);

// ── Provider share ────────────────────────────────────────────────────────────
$s = array_column(T::get($A, "/admin/provider-share?$M")['rows'], null, 'service');
T::same('RailWire: 5,000.00 + 399.60 + 236.00 is ours', 5635.6, $s['RailWire']['ours']); T::same('5,953.40 is theirs', 5953.4, $s['RailWire']['theirs']);
T::same('RailWire at the end of November: 400 of October + 5,953.40 - 700 paid', 5653.4, $s['RailWire']['owed']);
T::ok('TIC 250.50, TCCL 99.90', $s['TIC']['ours'] === 250.5 && $s['TCCL']['ours'] === 99.9, [$s['TIC']['ours'], $s['TCCL']['ours']]);
T::ok('BSNL: paid online 900, our part 360, 300 received, they owe us 60', $s['BSNL']['collected'] === 0 && $s['BSNL']['online'] === 900 && $s['BSNL']['online_ours'] === 360 && $s['BSNL']['owed'] === -60, $s['BSNL']);

// One bill with a month of RailWire and a month of TCCL: each month has the share of its own service.
$mixed = static function (string $day) use ($who): int { $ids = []; foreach (['RailWire' => 200, 'TCCL' => 101] as $sv => $a) { T::sql("INSERT INTO recharges (customer_id, connection_id, service, period_start, period_end, amount, paid_amount, status, paid_on, paid_via) VALUES (?, ?, ?, '2026-09-01', '2026-09-30', ?, ?, 'paid', ?, 'office')", [$who[$sv][0], $who[$sv][1], $sv, $a, $a, $day]); $ids[] = [(int)T::$pdo->lastInsertId(), $a]; }
    T::sql("INSERT INTO collections (receipt_no, customer_id, connection_id, service, amount, method, collected_on) VALUES ('ACC-MIX', ?, ?, 'RailWire', 301, 'cash', ?)", [...$who['RailWire'], $day]); $b = (int)T::$pdo->lastInsertId(); foreach ($ids as [$i, $a]) T::sql('INSERT INTO collection_lines (collection_id, recharge_id, amount) VALUES (?, ?, ?)', [$b, $i, $a]); return $b; };
$mix = $mixed('2026-10-20'); $o = array_column(T::get($A, '/admin/provider-share?month=2026-10')['rows'], null, 'service');
T::same('one bill for two services is split by month: 50% of 200 and 30% of 101', [1000, 500, 101, 30.3], [$o['RailWire']['collected'], $o['RailWire']['ours'], $o['TCCL']['collected'], $o['TCCL']['ours']]);
T::sql('DELETE FROM collection_lines WHERE collection_id = ?', [$mix]); T::sql('DELETE FROM collections WHERE id = ?', [$mix]); T::sql("DELETE FROM recharges WHERE period_start = '2026-09-01' AND paid_via = 'office'");

// ── Profit & Loss ─────────────────────────────────────────────────────────────
$pl = T::get($A, "/admin/profit-loss?$M"); $l = array_column($pl['lines'], 'amount', 'key');
T::same('income 7,880.00', 7880, $pl['income']); T::same('costs 5,090.50', 5090.5, $pl['costs']); T::same('profit 2,789.50', 2789.5, $pl['profit']);
T::ok('the full collection is shown but is not income', $pl['collected'] === 12423 && $l['share-RailWire'] === 5635.6 && $l['own'] === 590 && $l['sales'] === 354 && $l['purchases'] === 2360 && $l['expense-Salary'] === 800, $l);
T::same('October: only 400.00', 400, T::get($A, '/admin/profit-loss?month=2026-10')['profit']);
T::sql("INSERT INTO item_returns (return_no, item_name, status, amount, done_on) VALUES ('ACC-RET', 'Old ONT', 'exchanged', 450, '2026-10-15')"); $o = T::get($A, '/admin/profit-loss?month=2026-10'); T::same('an old item given back for 450 makes the costs smaller', [-450, 850], [$o['costs'], $o['profit']]); T::sql("DELETE FROM item_returns WHERE return_no = 'ACC-RET'");
T::same('the year table has the same profit', 2789.5, array_column($pl['year'], 'profit', 'month')['2026-11']);

// ── GST ───────────────────────────────────────────────────────────────────────
$gst = T::get($A, "/admin/gst?$M"); T::ok('what the bill covers is not chosen: no sales register', $gst['covers'] === '' && $gst['sales'] === null && $gst['hsn'] === null && $gst['rate'] === 18 && $gst['state'] === '33', $gst['covers']);
T::same('the purchase register does not need it', 540, $gst['purchases_total']['tax']);
T::save('owner', '/admin/settings', ['gst_bill_covers' => 'full', 'recharge_sac' => '9984'], 'PUT');
$gst = T::get($A, "/admin/gst?$M");
T::same('sales: 11,827.98 + 1,064.51 + 1,064.51 = 13,957.00', [11827.98, 1064.51, 1064.51, 0, 13957], [$gst['sales_total']['taxable'], $gst['sales_total']['cgst'], $gst['sales_total']['sgst'], $gst['sales_total']['igst'], $gst['sales_total']['total']]);
T::same('8 rows, no cancelled bill', 8, count($gst['sales']));
T::same('purchases: 3,000.00 + 270.00 + 270.00', [3000, 270, 270, 3540], [$gst['purchases_total']['taxable'], $gst['purchases_total']['cgst'], $gst['purchases_total']['sgst'], $gst['purchases_total']['total']]);
T::same("the supplier's own bill number is on it", 'SB-77', $gst['purchases'][0]['bill_no']);
$h = array_column($gst['hsn'], 'total', 'hsn'); T::ok('HSN summary: 9984 recharge 12,423, 8544 cable 354, 9954 work 590', $h['9984'] === 12423 && $h['8544'] === 354 && $h['9954'] === 590, $h);
T::same('the HSN summary adds up to the sales register', $gst['sales_total']['total'], array_sum($h));
$m = array_column(T::get($A, "/admin/gst/months?$M")['rows'], null, 'month'); T::same('to pay for November: 2,129.02 - 540.00', 1589.02, $m['2026-11']['to_pay']); T::ok('months from April to now', isset($m['2026-04'], $m['2026-12']) && !isset($m['2026-03']), array_keys($m));
T::save('owner', '/admin/settings', ['gst_bill_covers' => 'share'], 'PUT');
$gst = T::get($A, "/admin/gst?$M"); $r = array_values(array_filter($gst['sales'], static fn($x) => $x['bill_no'] === 'ACC-2'))[0];
T::ok('only our share: 399.60 = 338.64 + 30.48 + 30.48', $r['total'] === 399.6 && $r['taxable'] === 338.64 && $r['cgst'] === 30.48, $r); T::same('our part of what BSNL was paid online is pointed out', 360, $gst['online_ours']);
T::save('owner', '/admin/settings', ['gst_bill_covers' => ''], 'PUT');

// ── The same tables in the file for older databases ───────────────────────────
$tail = static fn(string $f) => trim(preg_replace('/\n-- ── End of accounts.*$/s', '', substr($t = (string)file_get_contents(ROOT . "/database/$f"), (int)strpos($t, '-- Accounts: the first tables'))));
T::ok('install.sql and 020_accounts_messages.sql have the same tables', $tail('install.sql') === $tail('020_accounts_messages.sql'));
$load = T::$pdo->query((string)file_get_contents(ROOT . '/database/020_accounts_messages.sql')); while ($load->nextRowset()) { } $load->closeCursor();
T::same('loading 020 again changes nothing', 2, (int)T::one('SELECT COUNT(*) FROM money_accounts'));
