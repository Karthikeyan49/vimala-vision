<?php
/** @var Router $router */

// SL-01 Sales Orders
$router->get('/sales-orders',                  [SalesOrderController::class, 'index'],     'perm:sales.view');
$router->post('/sales-orders/promise',         [SalesOrderController::class, 'promise'],   'perm:sales.view');
$router->get('/sales-orders/backorders',       [SalesOrderController::class, 'backorders'], 'perm:sales.view');
$router->get('/sales-orders/tracking',         [SalesOrderController::class, 'tracking'],  'perm:sales.view');
$router->post('/sales-orders/{id}/purchase',   [SalesOrderController::class, 'purchase'],  'perm:sales.manage|purchase.manage');
$router->get('/sales-orders/options',          [SalesOrderController::class, 'options'],   'perm:sales.view|sales.manage');
$router->get('/sales-orders/{id}',             [SalesOrderController::class, 'show'],      'perm:sales.view');
$router->get('/sales-orders/{id}/shortfall',   [SalesOrderController::class, 'shortfall'], 'perm:sales.view|production.manage');
$router->post('/sales-orders',                 [SalesOrderController::class, 'store'],     'perm:sales.manage');
$router->put('/sales-orders/{id}',             [SalesOrderController::class, 'update'],    'perm:sales.manage');
$router->post('/sales-orders/{id}/confirm',    [SalesOrderController::class, 'confirm'],   'perm:sales.manage');
$router->post('/sales-orders/{id}/reserve',    [SalesOrderController::class, 'reserve'],   'perm:sales.manage|sales.dispatch');
$router->post('/sales-orders/{id}/proof',      [SalesOrderController::class, 'proof'],     'perm:sales.manage');
$router->get('/sales-orders/{id}/cancel-preview', [SalesOrderController::class, 'cancelPreview'], 'perm:sales.manage|collections.release_unpaid');
$router->post('/sales-orders/{id}/cancel',     [SalesOrderController::class, 'cancel'],    'perm:sales.manage|collections.release_unpaid');
$router->post('/sales-orders/{id}/payments',   [SalesOrderController::class, 'recordPayment'], 'perm:payments.record|advances.collect|pos.use');
$router->post('/sales-orders/{id}/recheck-credit', [SalesOrderController::class, 'recheckCredit'], 'perm:sales.manage');
$router->post('/sales-orders/{id}/amend',      [SalesOrderController::class, 'amend'],     'perm:sales.manage');
$router->post('/sales-orders/{id}/lines/{lineId}/short-close', [SalesOrderController::class, 'shortClose'], 'perm:sales.manage');
$router->get('/sales-orders/{id}/print-data',  [SalesOrderController::class, 'printData'], 'perm:sales.view');

// SL-02 Retail Bill
$router->get('/pos/devices',                 [PosController::class, 'devices'],          'perm:pos.use');
$router->post('/pos/register',               [PosController::class, 'register'],         'perm:pos.use');
$router->get('/pos/catalog',                 [PosController::class, 'catalog'],          'perm:pos.use');
$router->post('/pos/sync',                   [PosController::class, 'sync'],             'perm:pos.use');
$router->get('/pos/bills',                   [PosController::class, 'bills'],            'perm:pos.use|accounts.view');
$router->get('/pos/bills/{id}',              [PosController::class, 'bill'],             'perm:pos.use|accounts.view');
$router->post('/pos/bills/{id}/printed',     [PosController::class, 'printed'],          'perm:pos.use');
$router->post('/pos/bills/{id}/return',      [PosController::class, 'returnBill'],       'perm:pos.return');
$router->post('/pos/bills/{id}/return-preview', [PosController::class, 'returnPreview'], 'perm:pos.return');
$router->post('/pos/bills/{id}/verify-upi',  [AccountsController::class, 'verifyUpi'],   'perm:payments.record|settlements.approve');

// SL-03 Dispatch & Sales Returns
$router->get('/dispatches',                    [DispatchController::class, 'index'],           'perm:sales.view');
$router->get('/dispatches/pack-context',       [DispatchController::class, 'packContext'],     'perm:sales.dispatch');
$router->get('/dispatches/{id}',               [DispatchController::class, 'show'],            'perm:sales.view');
$router->post('/dispatches',                   [DispatchController::class, 'pack'],            'perm:sales.dispatch');
$router->post('/dispatches/{id}/ship',         [DispatchController::class, 'ship'],            'perm:sales.dispatch');
$router->put('/dispatches/{id}/transport',     [DispatchController::class, 'transport'],       'perm:sales.dispatch');
$router->get('/dispatches/{id}/print-data',    [DispatchController::class, 'printData'],       'perm:sales.view');
$router->post('/dispatches/{id}/deliver',      [DispatchController::class, 'deliver'],         'perm:sales.dispatch');
$router->post('/dispatches/{id}/check',        [DispatchController::class, 'check'],           'perm:deliveries.check|sales.dispatch');
$router->post('/dispatches/{id}/cancel',       [DispatchController::class, 'cancel'],          'perm:sales.dispatch');
$router->post('/dispatches/{id}/resolve-shortage', [DispatchController::class, 'resolveShortage'], 'perm:sales.dispatch');
$router->get('/sales-returns',                 [DispatchController::class, 'returns'],         'perm:sales.view|pos.return');
$router->get('/sales-returns/{id}',            [DispatchController::class, 'showReturn'],      'perm:sales.view|pos.return');
$router->post('/sales-returns',                [DispatchController::class, 'createReturn'],    'perm:sales.return|pos.return');
$router->post('/sales-returns/{id}/restock',   [DispatchController::class, 'settleReturn'],    'perm:sales.return|stock.adjust');
$router->post('/sales-returns/{id}/write-off', [DispatchController::class, 'settleReturn'],    'perm:stock.approve');
$router->post('/sales-returns/{id}/settle',    [DispatchController::class, 'settleReturn'],    'perm:sales.return|stock.adjust|stock.approve');
