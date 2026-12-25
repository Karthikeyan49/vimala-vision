<?php
declare(strict_types=1);

/**
 * Fills an EMPTY local database with made-up data, for trying the screens. Never run it on the real server.
 *
 *   VV_SEED_PASSWORD='something-long' php scripts/dev-seed.php
 *
 * It makes one login for each role, all with that password:
 *   office@example.com, store@example.com, accounts@example.com, tech1@example.com, tech2@example.com, tech3@example.com
 * Every name, number and address here is invented.
 */
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
$password = (string)getenv('VV_SEED_PASSWORD');
if (strlen($password) < 10) { fwrite(STDERR, "Set VV_SEED_PASSWORD to at least 10 characters.\n"); exit(1); }
define('ROOT_PATH', dirname(__DIR__) . '/backend');
date_default_timezone_set('Asia/Kolkata');
require ROOT_PATH . '/config/database.php';
if (!in_array(DB_HOST, ['127.0.0.1', 'localhost'], true)) { fwrite(STDERR, "Only for a database on this computer.\n"); exit(1); }
$db = new PDO('mysql:host=' . DB_HOST . ';port=' . DB_PORT . ';dbname=' . DB_NAME . ';charset=utf8mb4', DB_USER, DB_PASS, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
$db->exec("SET time_zone = '+05:30'");
if ((int)$db->query('SELECT COUNT(*) FROM customers')->fetchColumn() > 0) { fwrite(STDERR, "This database already has customers. Nothing was added.\n"); exit(1); }

mt_srand(7);
$ins = static function (string $table, array $row) use ($db): int {
    $c = array_keys($row);
    $db->prepare("INSERT INTO `$table` (`" . implode('`,`', $c) . '`) VALUES (' . implode(',', array_fill(0, count($c), '?')) . ')')->execute(array_values($row));
    return (int)$db->lastInsertId();
};
$day = static fn(int $n): string => date('Y-m-d', strtotime(($n >= 0 ? '+' : '') . $n . ' days'));
$months = static function (string $d, int $n): string { $x = new DateTimeImmutable($d); $f = $x->modify('first day of this month')->modify(($n >= 0 ? '+' : '') . $n . ' months'); return $f->setDate((int)$f->format('Y'), (int)$f->format('n'), min((int)$x->format('j'), (int)$f->format('t')))->format('Y-m-d'); };
$hash = password_hash($password, PASSWORD_BCRYPT);

// ── Areas and staff ─────────────────────────────────────────────────────────
$areas = [];
foreach (['Sample Nagar', 'Test Street', 'Demo Colony', 'Example Road'] as $i => $n) $areas[] = $ins('hubs', ['hub_code' => sprintf('AREA-%04d', $i + 1), 'name' => $n, 'latitude' => 13.08 + $i / 200, 'longitude' => 79.67 + $i / 300]);
$staff = [];
foreach ([['Office Person', 'office', 'office'], ['Store Person', 'store', 'store'], ['Accounts Person', 'accounts', 'accounts'], ['Technician One', 'field_technician', 'tech1'], ['Technician Two', 'field_technician', 'tech2'], ['Technician Three', 'field_technician', 'tech3']] as $i => [$n, $role, $mail]) {
    $phone = '90000001' . sprintf('%02d', $i);
    $u = $ins('users', ['name' => $n, 'email' => "$mail@example.com", 'phone' => $phone, 'password_hash' => $hash, 'user_type' => 'employee', 'tenant_id' => 1]);
    $staff[$mail] = $ins('employees', ['tenant_id' => 1, 'name' => $n, 'email' => "$mail@example.com", 'phone' => $phone, 'user_id' => $u, 'staff_role' => $role, 'hub_id' => $areas[$i % 4], 'status' => 'active']);
}

// ── Plans (made-up prices) ──────────────────────────────────────────────────
$plans = [];
foreach ([['RailWire', 'Sample 50 Mbps', 100, 1], ['RailWire', 'Sample 100 Mbps, 6 months', 550, 6], ['BSNL', 'Sample Fibre', 200, 1], ['TIC', 'Sample TIC 40', 150, 1], ['TCCL', 'Sample TV pack', 90, 1]] as [$s, $n, $a, $m]) $plans[$s][] = ['id' => $ins('mptv_recharge_plans', ['service' => $s, 'name' => $n, 'amount' => $a, 'months' => $m]), 'name' => $n, 'amount' => $a, 'months' => $m];

// ── Customers ───────────────────────────────────────────────────────────────
$first = ['Anbu', 'Bala', 'Chitra', 'Deepa', 'Ezhil', 'Ganesh', 'Hema', 'Indu', 'Jaya', 'Kavin', 'Latha', 'Mani', 'Nila', 'Oviya', 'Prabu', 'Ravi', 'Selvi', 'Tamil', 'Uma', 'Vasu'];
$ends = [0, 0, 1, 1, 2, 3, -1, -1, -2, -5, -12, 9, 14, 18, 22, 25, 28, -100, -130, 40, 95, 160, -95, 6, 12];
$conns = [];
for ($i = 0; $i < 60; $i++) {
    $svc = ['RailWire', 'RailWire', 'RailWire', 'BSNL', 'TIC', 'TCCL'][$i % 6]; $pl = $plans[$svc][$svc === 'RailWire' && $i % 5 === 0 ? 1 : 0];
    $name = $first[$i % 20] . ' ' . chr(65 + $i % 26); $phone = '98000' . sprintf('%05d', 1000 + $i * 7); $area = $areas[$i % 4];
    $end = $day($ends[$i % count($ends)]); $start = date('Y-m-d', strtotime($months($end, -$pl['months']) . ' +1 day')); $addr = ($i + 1) . ', ' . ['First', 'Second', 'Third'][$i % 3] . ' Sample Street';
    $lat = $i % 7 === 0 ? null : 13.08 + mt_rand(0, 300) / 10000; $lng = $lat === null ? null : 79.66 + mt_rand(0, 300) / 10000;
    $ref = $svc === 'BSNL' ? '04177' . sprintf('%06d', 200000 + $i) : ['RailWire' => 'RWTEST', 'TIC' => 'TICTEST', 'TCCL' => 'TVTEST'][$svc] . sprintf('%04d', $i + 1);
    $c = $ins('customers', ['name' => $name, 'phone' => $phone, 'customer_code' => sprintf('CUST-%04d', $i + 1), 'customer_type' => $svc, 'code' => $ref, 'address' => $addr, 'hub_id' => $area, 'latitude' => $lat ?? 0, 'longitude' => $lng ?? 0, 'permanent_address' => $i % 4 === 0 ? 'Village house, Sample Town' : null, 'plan_id' => $pl['id'], 'recharge_amount' => $pl['amount']]);
    $mac = $svc === 'TCCL' ? '' : sprintf('A0:B1:C2:00:%02X:%02X', intdiv($i, 256), $i);
    $k = $ins('customer_connections', ['customer_id' => $c, 'service' => $svc, 'user_ref' => $ref, 'plan_id' => $pl['id'], 'plan_name' => $pl['name'], 'amount' => $pl['amount'], 'months' => $pl['months'], 'plan_start' => $start, 'plan_end' => $end, 'address' => $addr, 'hub_id' => $area, 'latitude' => $lat, 'longitude' => $lng, 'technology' => $svc === 'TCCL' ? '' : ($i % 3 ? 'GPON' : 'EPON'), 'make' => $svc === 'TCCL' ? '' : 'Sample Make', 'mac' => $mac, 'power_level' => $svc === 'TCCL' ? '' : '-' . (18 + $i % 8), 'connected_on' => $day(-400 + $i * 3)]);
    $ins('connection_history', ['customer_id' => $c, 'connection_id' => $k, 'kind' => 'added', 'note' => "Customer added with $svc $ref", 'done_by' => 'Office Person']);
    $conns[] = ['id' => $k, 'customer_id' => $c, 'service' => $svc, 'plan' => $pl, 'start' => $start, 'end' => $end, 'hub' => $area];
    // The running period: paid online for BSNL, collected for most others, a few not paid.
    $paid = $svc === 'BSNL' ? 'online' : ($i % 9 === 4 ? '' : ($i % 2 ? 'staff' : 'office')); $paidOn = min($start, $day(0));
    $rc = $ins('recharges', ['customer_id' => $c, 'connection_id' => $k, 'service' => $svc, 'plan_id' => $pl['id'], 'plan_name' => $pl['name'], 'months' => $pl['months'], 'period_start' => $start, 'period_end' => $end, 'amount' => $pl['amount'], 'paid_amount' => $paid ? $pl['amount'] : 0, 'status' => $paid ? 'paid' : 'unpaid', 'paid_on' => $paid ? $paidOn : null, 'paid_via' => $paid]);
    if ($paid === 'staff' || $paid === 'office') {
        $m = $i % 3 ? 'cash' : 'gpay';
        $b = $ins('collections', ['receipt_no' => sprintf('BILL-%04d', count($conns)), 'customer_id' => $c, 'connection_id' => $k, 'service' => $svc, 'amount' => $pl['amount'], 'method' => $m, 'collected_on' => $paidOn, 'employee_id' => $paid === 'staff' ? $staff['tech' . (1 + $i % 3)] : null, 'with_staff' => $paid === 'staff' && $m === 'cash' && $i % 4 === 1 ? 1 : 0]);
        $ins('collection_lines', ['collection_id' => $b, 'recharge_id' => $rc, 'description' => $pl['name'], 'amount' => $pl['amount']]);
        // Money the office has is in the cash and bank book, as the app writes it. Cash a technician still holds is not.
        if (!($paid === 'staff' && $m === 'cash' && $i % 4 === 1)) $ins('money_entries', ['account_id' => $db->query("SELECT id FROM money_accounts WHERE kind = '" . ($m === 'cash' ? 'cash' : 'bank') . "' ORDER BY id LIMIT 1")->fetchColumn(), 'entry_on' => $paidOn, 'direction' => 'in', 'amount' => $pl['amount'], 'source' => 'collection', 'source_id' => $b, 'ref' => sprintf('BILL-%04d', count($conns)), 'party' => $name, 'note' => $m === 'cash' ? 'Cash' : 'Google Pay']);
    }
}
// One customer with two connections.
$pl = $plans['TCCL'][0];
$ins('customer_connections', ['customer_id' => $conns[1]['customer_id'], 'service' => 'TCCL', 'user_ref' => 'TVTEST9001', 'plan_id' => $pl['id'], 'plan_name' => $pl['name'], 'amount' => $pl['amount'], 'months' => 1, 'plan_start' => $day(-10), 'plan_end' => $day(20), 'address' => '2, Second Sample Street', 'hub_id' => $conns[1]['hub'], 'connected_on' => $day(-200)]);

// ── Tickets ─────────────────────────────────────────────────────────────────
$problems = ['Fibre cut', 'Red light', 'Speed issue', 'Net not connected'];
for ($i = 0; $i < 18; $i++) {
    $k = $conns[$i * 3 % 60]; $state = ['new', 'assigned', 'accepted', 'fixed', 'closed', 'closed'][$i % 6]; $who = $staff['tech' . (1 + $i % 3)]; $raised = date('Y-m-d H:i:s', time() - ($i % 6 > 2 ? 86400 * ($i % 7) : 3600 * $i) - 4000);
    $temp = $i === 2 || $i === 8;
    $t = $ins('tickets', ['ticket_number' => sprintf('TKT-%04d', $i + 1), 'kind' => 'issue', 'title' => $problems[$i % 4], 'problem' => $problems[$i % 4], 'customer_id' => $k['customer_id'], 'connection_id' => $k['id'], 'service' => $k['service'], 'hub_id' => $k['hub'], 'status' => $state, 'priority' => $temp || $i % 5 === 0 ? 'urgent' : 'medium', 'assigned_employee_id' => $state === 'new' ? null : $who, 'assigned_at' => $state === 'new' ? null : $raised, 'accepted_at' => in_array($state, ['accepted', 'fixed', 'closed'], true) ? $raised : null, 'resolved_at' => in_array($state, ['fixed', 'closed'], true) ? date('Y-m-d H:i:s', strtotime($raised) + 3600 * (2 + $i % 5)) : null, 'closed_at' => $state === 'closed' ? date('Y-m-d H:i:s', strtotime($raised) + 3600 * 9) : null, 'power_reading' => in_array($state, ['fixed', 'closed'], true) ? '-21' : '', 'found' => in_array($state, ['fixed', 'closed'], true) ? 'Cable joined again' : '', 'created_at' => $raised, 'raised_by' => 'Office Person', 'temp_fix' => $temp ? 1 : 0, 'temp_reason' => $temp ? 'Rain, cable to be changed' : '', 'temp_date' => $temp ? $day($i === 2 ? 0 : -1) : null, 'temp_set_at' => $temp ? $raised : null, 'temp_count' => $temp ? 1 : 0]);
    if ($state !== 'new') { $ins('ticket_technicians', ['ticket_id' => $t, 'employee_id' => $who]); if ($i % 2) $ins('ticket_technicians', ['ticket_id' => $t, 'employee_id' => $staff['tech' . (1 + ($i + 1) % 3)]]); }
    $ins('ticket_notes', ['ticket_id' => $t, 'author_name' => 'Office Person', 'note' => 'Issue ticket raised', 'created_at' => $raised]);
}
// ── Store ───────────────────────────────────────────────────────────────────
foreach ([['Sample Fibre Traders', '9000000201'], ['Test Network Supplies', '9000000202']] as $i => [$n, $ph]) $ins('mptv_vendors', ['vendor_code' => sprintf('VEN-%04d', $i + 1), 'name' => $n, 'phone' => $ph, 'city' => 'Sample Town']);
$items = [];
foreach ([['ONT, single band', 'ONT', 'returnable', 'Piece', 0, 4, 800], ['Router, dual band', 'Router', 'returnable', 'Piece', 0, 2, 1200], ['Patch cord', 'Patch cord', 'customer', 'Piece', 60, 20, 30], ['Drop cable', 'Cable', 'customer', 'Metre', 900, 300, 6], ['Fibre sleeve', 'Sleeve', 'common', 'Piece', 15, 50, 2], ['Insulation tape', 'Tape', 'common', 'Piece', 24, 10, 12], ['Closure box', 'Closure', 'customer', 'Piece', 8, 5, 150]] as $i => [$n, $type, $kind, $unit, $qty, $low, $price]) {
    $items[] = $ins('products', ['name' => $n, 'sku' => sprintf('ITM-%04d', $i + 1), 'category' => $type, 'kind' => $kind, 'unit' => $unit, 'stock_qty' => $qty, 'critical_level' => $low, 'is_serialised' => $kind === 'returnable' ? 1 : 0, 'buy_price' => $price, 'unit_price' => $price * 1.5, 'gst_rate' => 18, 'buy_gst_rate' => 18]);
}
for ($i = 0; $i < 7; $i++) {
    $ont = $i < 5;
    $ins('machines', ['machine_id' => sprintf('STK-%04d', $i + 1), 'product_id' => $items[$ont ? 0 : 1], 'model' => $ont ? 'ONT, single band' : 'Router, dual band', 'name' => $ont ? 'ONT, single band' : 'Router, dual band', 'item_type' => $ont ? 'ONT, single band' : 'Router, dual band', 'item_code' => $ont ? 'ITM-0001' : 'ITM-0002', 'category' => $ont ? 'ONT' : 'Router', 'make' => 'Sample Make', 'serial_no' => 'SN-TEST-' . (1000 + $i), 'mac_address' => sprintf('D4:00:00:00:00:%02X', $i + 1), 'status' => 'in_stock', 'inventory_class' => 'stock', 'unit' => 'Piece', 'buy_price' => $ont ? 800 : 1200, 'unit_price' => $ont ? 1200 : 1800]);
}
echo "Made-up data added.\n";
