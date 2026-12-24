<?php
/** @var Router $router */

// SL-02 counter: void, customers on credit, voucher tender lookup (the older /pos/* routes live in 50_sales.php)
$router->post('/pos/bills/{id}/void',        [PosController::class, 'voidBill'],     'perm:pos.void');
$router->get('/pos/customers',               [PosController::class, 'customers'],    'perm:pos.use');
$router->get('/pos/vouchers/lookup',         [VoucherController::class, 'lookup'],   'perm:pos.use|vouchers.manage');

// SL-07 Shifts & Cash
$router->get('/pos/shifts',                  [ShiftController::class, 'index'],      'perm:pos.use|settlements.close|settlements.approve|reports.view');
$router->get('/pos/shifts/current',          [ShiftController::class, 'current'],    'perm:pos.use');
$router->get('/pos/shifts/{id}',             [ShiftController::class, 'show'],       'perm:pos.use|settlements.close|settlements.approve|reports.view');
$router->get('/pos/shifts/{id}/x-report',    [ShiftController::class, 'xReport'],    'perm:pos.use|settlements.close|settlements.approve|reports.view');
$router->get('/pos/shifts/{id}/z-report',    [ShiftController::class, 'zReport'],    'perm:pos.use|settlements.close|settlements.approve|reports.view');
$router->post('/pos/shifts',                 [ShiftController::class, 'open'],       'perm:pos.use');
$router->post('/pos/shifts/{id}/close',      [ShiftController::class, 'close'],      'perm:pos.use');
$router->post('/pos/shifts/{id}/approve',    [ShiftController::class, 'approve'],    'perm:settlements.approve');
$router->post('/pos/shifts/{id}/cash',       [ShiftController::class, 'cash'],       'perm:pos.use');
$router->post('/pos/cash-movements/sync',    [ShiftController::class, 'syncCash'],   'perm:pos.use');
$router->get('/pos/cash-movements',          [ShiftController::class, 'cashList'],   'perm:pos.use|settlements.close|settlements.approve|reports.view');

// The day close (AC-02 Payments → POS settlements): the day sees the shifts' cash.
$router->get('/pos-settlements/expected',    [ShiftController::class, 'dayExpected'], 'perm:settlements.close|accounts.view');
$router->post('/pos-settlements',            [ShiftController::class, 'dayClose'],    'perm:settlements.close');

// SL-08 Credit Vouchers
$router->get('/vouchers',                    [VoucherController::class, 'index'],    'perm:pos.use|vouchers.manage');
$router->get('/vouchers/{id}',               [VoucherController::class, 'show'],     'perm:pos.use|vouchers.manage');
$router->post('/vouchers',                   [VoucherController::class, 'store'],    'perm:vouchers.manage');
$router->post('/vouchers/{id}/cancel',       [VoucherController::class, 'cancel'],   'perm:vouchers.manage');
$router->post('/vouchers/{id}/extend',       [VoucherController::class, 'extend'],   'perm:vouchers.manage');
