<?php
/** @var Router $router */

// PU-01 Purchase Orders
$router->get('/purchase-orders',               [PurchaseController::class, 'index'],     'perm:purchase.view');
$router->get('/purchase-orders/open-lines',    [PurchaseController::class, 'openLines'], 'perm:purchase.view|replenish.view');
$router->get('/purchase-orders/{id}',          [PurchaseController::class, 'show'],      'perm:purchase.view');
$router->get('/purchase-orders/{id}/revisions', [PurchaseController::class, 'revisions'], 'perm:purchase.view');
$router->post('/purchase-orders',              [PurchaseController::class, 'store'],     'perm:purchase.manage');
$router->put('/purchase-orders/{id}',          [PurchaseController::class, 'update'],    'perm:purchase.manage');
$router->post('/purchase-orders/{id}/place',   [PurchaseController::class, 'place'],     'perm:purchase.manage');
$router->post('/purchase-orders/{id}/amend',   [PurchaseController::class, 'amend'],     'perm:purchase.manage');
$router->post('/purchase-orders/{id}/cancel',  [PurchaseController::class, 'cancel'],    'perm:purchase.manage');
$router->post('/purchase-orders/{id}/close',   [PurchaseController::class, 'close'],     'perm:purchase.manage');

// PU-02 Goods Receipts (QC and supplier returns are actions on the receipt)
$router->get('/goods-receipts',               [PurchaseController::class, 'receipts'],        'perm:purchase.view');
$router->get('/goods-receipts/defaults',      [PurchaseController::class, 'receiptDefaults'], 'perm:purchase.view|purchase.receive');
$router->get('/goods-receipts/variant-info',  [PurchaseController::class, 'variantInfo'],     'perm:purchase.view|purchase.receive');
$router->get('/goods-receipts/work-cards',    [UnitPurchaseReceipt::class, 'cards'],           'perm:purchase.receive');
$router->get('/goods-receipts/{id}',          [PurchaseController::class, 'receipt'],         'perm:purchase.view');
$router->put('/goods-receipts/{id}',          [PurchaseController::class, 'updateReceipt'],   'perm:purchase.receive');
$router->post('/goods-receipts',              [PurchaseController::class, 'receive'],        'perm:purchase.receive');
$router->post('/goods-receipts/direct',       [PurchaseController::class, 'receiveDirect'],  'perm:purchase.receive');
$router->post('/goods-receipts/{id}/qc',      [PurchaseController::class, 'qc'],             'perm:purchase.receive');
$router->post('/goods-receipts/{id}/cancel',  [PurchaseController::class, 'cancelReceipt'],  'perm:purchase.receive|purchase.manage');

// PU-j Landed cost on a receipt
$router->get('/goods-receipts/{id}/landed-costs',          [LandedCostController::class, 'index'],   'perm:purchase.view');
$router->get('/goods-receipts/{id}/landed-costs/preview',  [LandedCostController::class, 'preview'], 'perm:purchase.view');
$router->post('/goods-receipts/{id}/landed-costs',         [LandedCostController::class, 'store'],   'perm:purchase.manage');
$router->delete('/landed-costs/{id}',                      [LandedCostController::class, 'destroy'], 'perm:purchase.manage');
