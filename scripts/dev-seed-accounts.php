<?php
declare(strict_types=1);

/**
 * Fills an EMPTY local database with the made-up month of docs/ACCOUNTS-REPORT.md (November 2026), so its figures can be
 * looked at on the screens. Never run it on the real server.
 *
 *   VV_SEED_PASSWORD='something-long' php scripts/dev-seed-accounts.php
 *
 * It makes one login for each role, all with that password: office@example.com, store@example.com, accounts@example.com,
 * tech1@example.com. The owner's login comes from backend/cli/create_admin.php. Names, prices and percentages are invented.
 */
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
$password = (string)getenv('VV_SEED_PASSWORD');
if (strlen($password) < 10) { fwrite(STDERR, "Set VV_SEED_PASSWORD to at least 10 characters.\n"); exit(1); }
date_default_timezone_set('Asia/Kolkata');
require dirname(__DIR__) . '/backend/config/database.php';
if (!in_array(DB_HOST, ['127.0.0.1', 'localhost'], true)) { fwrite(STDERR, "Only for a database on this computer.\n"); exit(1); }
$db = new PDO('mysql:host=' . DB_HOST . ';port=' . DB_PORT . ';dbname=' . DB_NAME . ';charset=utf8mb4', DB_USER, DB_PASS, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
if ((int)$db->query('SELECT COUNT(*) FROM customers')->fetchColumn() > 0) { fwrite(STDERR, "This database already has customers. Nothing was added.\n"); exit(1); }
$ins = static function (string $table, array $row) use ($db): int {
    $c = array_keys($row);
    $db->prepare("INSERT INTO `$table` (`" . implode('`,`', $c) . '`) VALUES (' . implode(',', array_fill(0, count($c), '?')) . ')')->execute(array_values($row));
    return (int)$db->lastInsertId();
};

$staff = [];
foreach ([['Office Person', 'office', 'office'], ['Store Person', 'store', 'store'], ['Accounts Person', 'accounts', 'accounts'], ['Technician One', 'field_technician', 'tech1']] as $i => [$n, $role, $mail]) {
    $u = $ins('users', ['name' => $n, 'email' => "$mail@example.com", 'phone' => '900000030' . $i, 'password_hash' => password_hash($password, PASSWORD_BCRYPT), 'user_type' => 'employee', 'tenant_id' => 1]);
    $staff[$mail] = $ins('employees', ['name' => $n, 'email' => "$mail@example.com", 'phone' => '900000030' . $i, 'user_id' => $u, 'staff_role' => $role, 'status' => 'active']);
}
$areas = [$ins('hubs', ['hub_code' => 'AREA-0001', 'name' => 'Sample Nagar', 'latitude' => 13.08, 'longitude' => 79.67]), $ins('hubs', ['hub_code' => 'AREA-0002', 'name' => 'Test Street', 'latitude' => 13.09, 'longitude' => 79.68])];
$who = [];
foreach ([['RailWire', 'Anbu Sample', 'RWTEST0001'], ['TIC', 'Bala Sample', 'TICTEST0002'], ['TCCL', 'Chitra Sample', 'TVTEST0003'], ['BSNL', 'Deepa Sample', '04177200004']] as $i => [$s, $n, $ref]) {
    $c = $ins('customers', ['name' => $n, 'phone' => '980000100' . $i, 'customer_code' => sprintf('CUST-%04d', $i + 1), 'customer_type' => $s, 'code' => $ref, 'address' => ($i + 1) . ', Sample Street', 'hub_id' => $areas[$i % 2]]);
    $who[$s] = [$c, $ins('customer_connections', ['customer_id' => $c, 'service' => $s, 'user_ref' => $ref, 'plan_name' => "Sample $s", 'amount' => 500, 'plan_start' => '2026-11-01', 'plan_end' => date('Y-m-d', strtotime('+20 days')), 'address' => ($i + 1) . ', Sample Street', 'hub_id' => $areas[$i % 2], 'connected_on' => '2026-01-10'])];
}

$acc = $db->query('SELECT kind, MIN(id) FROM money_accounts GROUP BY kind')->fetchAll(PDO::FETCH_KEY_PAIR); $cash = (int)$acc['cash']; $bank = (int)$acc['bank'];
$db->exec("UPDATE money_accounts SET opening_balance = 5000, opening_on = '2026-11-01' WHERE id = $cash"); $db->exec("UPDATE money_accounts SET opening_balance = 20000, opening_on = '2026-11-01' WHERE id = $bank");
foreach ([['RailWire', 50, '2026-10-01'], ['RailWire', 40, '2026-11-16'], ['TIC', 50, '2026-10-01'], ['TCCL', 30, '2026-10-01'], ['BSNL', 40, '2026-10-01']] as [$s, $p, $d]) $ins('provider_shares', ['service' => $s, 'percent' => $p, 'starts_on' => $d, 'note' => 'Made-up share']);
foreach ([['RailWire', '2026-11-05', 10000, 'cash', []], ['RailWire', '2026-11-20', 999, 'gpay', []], ['TIC', '2026-11-10', 501, 'cash', ['with_staff' => 1, 'employee_id' => $staff['tech1']]], ['TCCL', '2026-11-12', 333, 'cash', []], ['RailWire', '2026-11-08', 700, 'cash', ['status' => 'cancelled', 'cancel_reason' => 'Typed twice']], ['RailWire', '2026-10-31', 800, 'cash', []], ['RailWire', '2026-12-01', 600, 'cash', []], ['RailWire', '2026-11-25', 1180, 'gpay', []]] as $i => [$s, $d, $a, $m, $more]) {
    $b = $ins('collections', ['receipt_no' => sprintf('BILL-%04d', $i + 1), 'customer_id' => $who[$s][0], 'connection_id' => $who[$s][1], 'service' => $s, 'amount' => $a, 'method' => $m, 'collected_on' => $d] + $more);
    foreach ($a === 1180 ? [['recharge', 590], ['item', 590]] : [['recharge', $a]] as [$k, $x]) $ins('collection_lines', ['collection_id' => $b, 'kind' => $k, 'description' => $k === 'item' ? 'Router, half price' : "Sample $s", 'amount' => $x]);
}
$ins('recharges', ['customer_id' => $who['BSNL'][0], 'connection_id' => $who['BSNL'][1], 'service' => 'BSNL', 'plan_name' => 'Sample BSNL', 'period_start' => '2026-11-15', 'period_end' => '2026-12-14', 'amount' => 900, 'paid_amount' => 900, 'status' => 'paid', 'paid_on' => '2026-11-15', 'paid_via' => 'online']);
foreach ([['Rent', 300, '2026-11-03', $bank, []], ['Fuel', 450.50, '2026-11-07', $cash, ['note' => 'Two bikes']], ['Other', 999, '2026-11-09', $cash, ['status' => 'cancelled', 'cancel_reason' => 'Typed twice', 'cancelled_at' => '2026-11-09 18:00:00']], ['Office items', 1180, '2026-11-14', $cash, ['paid_to' => 'Test Stationery', 'bill_no' => 'OF-9', 'gstin' => '33ABCDE1234F1Z5', 'gst_rate' => 18]], ['Salary', 800, '2026-11-30', $bank, ['paid_to' => 'Test person']]] as $i => [$t, $a, $d, $x, $more]) $ins('expenses', ['expense_no' => sprintf('EXP-%04d', $i + 1), 'type' => $t, 'amount' => $a, 'spent_on' => $d, 'account_id' => $x] + $more);
$ins('other_incomes', ['income_no' => 'INC-0001', 'type' => 'New connection', 'amount' => 590, 'received_on' => '2026-11-18', 'account_id' => $cash, 'customer_id' => $who['TIC'][0], 'gst_rate' => 18, 'hsn_code' => '9954']);
$ins('other_incomes', ['income_no' => 'INC-0002', 'type' => 'Other', 'amount' => 100, 'received_on' => '2026-11-19', 'account_id' => $cash, 'status' => 'cancelled', 'cancel_reason' => 'Typed twice', 'cancelled_at' => '2026-11-19 18:00:00']);
$ins('money_transfers', ['from_account_id' => $cash, 'to_account_id' => $bank, 'amount' => 1500, 'moved_on' => '2026-11-13', 'note' => 'Put in the bank']);

$v = $ins('mptv_vendors', ['vendor_code' => 'VEN-0001', 'name' => 'Sample Fibre Traders', 'phone' => '9000000201', 'city' => 'Sample Town', 'gstin' => '33AAAAA0000A1Z5']);
$p = $ins('products', ['name' => 'Sample cable', 'sku' => 'ITM-0001', 'category' => 'Cable', 'kind' => 'customer', 'unit' => 'Metre', 'stock_qty' => 180, 'critical_level' => 50, 'buy_price' => 10, 'unit_price' => 17.7, 'gst_rate' => 18, 'hsn_code' => '8544']);
$o = $ins('purchase_requests', ['pr_number' => 'PR-0001', 'po_number' => 'PO-0001', 'origin' => 'order', 'requested_by' => $staff['store'], 'request_date' => '2026-11-06', 'status' => 'purchased', 'bill_no' => 'SB-77', 'vendor_id' => $v]);
$l = $ins('purchase_request_items', ['purchase_request_id' => $o, 'product_id' => $p, 'quantity' => 200, 'rate' => 10, 'uom' => 'Metre', 'amount' => 2000, 'cgst' => 180, 'sgst' => 180, 'gst_rate' => 18]);
$g = $ins('mptv_goods_receipts', ['grn_number' => 'GRN-0001', 'purchase_request_id' => $o, 'received_on' => '2026-11-09', 'supplier_bill_no' => 'SB-77']);
$ins('mptv_goods_receipt_lines', ['goods_receipt_id' => $g, 'purchase_request_item_id' => $l, 'quantity' => 200]);
$ins('mptv_vendor_ledger', ['vendor_id' => $v, 'entry_date' => '2026-11-06', 'kind' => 'purchase', 'amount' => 2360, 'reference' => 'SB-77', 'purchase_request_id' => $o]);
$pay = $ins('mptv_vendor_ledger', ['vendor_id' => $v, 'entry_date' => '2026-11-11', 'kind' => 'payment', 'amount' => -1000, 'payment_method' => 'Bank', 'reference' => 'NEFT 1', 'purchase_request_id' => $o]);
$ins('supplier_payment_info', ['ledger_id' => $pay, 'account_id' => $bank]);
$s = $ins('mptv_sales', ['sale_code' => 'SAL-0001', 'bill_number' => 'SB-0001', 'customer_id' => $who['TCCL'][0], 'sold_on' => '2026-11-22', 'status' => 'invoiced', 'invoice_kind' => 'tax', 'invoice_no' => 'INV-0001']);
$ins('mptv_sale_items', ['sale_id' => $s, 'product_id' => $p, 'quantity' => 20, 'unit_price' => 17.7, 'gst_rate' => 18]);
$ins('mptv_sale_payments', ['sale_id' => $s, 'paid_on' => '2026-11-22', 'amount' => 200, 'method' => 'Cash']);
$ins('provider_payments', ['service' => 'RailWire', 'direction' => 'out', 'amount' => 700, 'paid_on' => '2026-11-28', 'account_id' => $bank, 'reference' => 'UTR TEST 1']);
$ins('provider_payments', ['service' => 'BSNL', 'direction' => 'in', 'amount' => 300, 'paid_on' => '2026-11-29', 'account_id' => $bank, 'reference' => 'UTR TEST 2']);
echo "The made-up month of November 2026 is added.\n";
