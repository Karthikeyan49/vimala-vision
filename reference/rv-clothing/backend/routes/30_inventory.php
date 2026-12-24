<?php
/** @var Router $router */

// IN-01 Stock Overview
$router->get('/stock',                            [StockController::class, 'index'],       'perm:stock.view');
$router->get('/stock/on-hold',                    [StockOnHoldController::class, 'index'], 'perm:stock.view');
$router->get('/stock/movements',                  [StockController::class, 'movements'],   'perm:stock.view');
$router->get('/stock/balance',                    [StockController::class, 'balance'],     'perm:stock.view|production.issue|sales.dispatch');
$router->get('/stock/adjustments',                [StockController::class, 'adjustments'], 'perm:stock.view');
$router->post('/stock/adjustments',               [StockController::class, 'adjust'],      'perm:stock.adjust');
$router->post('/stock/adjustments/{id}/approve',  [StockController::class, 'decide'],      'perm:stock.approve');
$router->post('/stock/adjustments/{id}/reject',   [StockController::class, 'decide'],      'perm:stock.approve');

// IN-02 Stock Transfers
$router->get('/transfers',                 [TransferController::class, 'index'],    'perm:stock.view|stock.transfer|stock.receive');
$router->get('/transfers/{id}',            [TransferController::class, 'show'],     'perm:stock.view|stock.transfer|stock.receive');
$router->post('/transfers',                [TransferController::class, 'store'],    'perm:stock.transfer');
$router->put('/transfers/{id}',            [TransferController::class, 'update'],   'perm:stock.transfer');
$router->post('/transfers/{id}/dispatch',  [TransferController::class, 'dispatch'], 'perm:stock.transfer');
$router->post('/transfers/{id}/receive',   [TransferController::class, 'receive'],  'perm:stock.receive');
$router->post('/transfers/{id}/resolve',          [TransferController::class, 'resolve'],          'perm:stock.approve|stock.adjust');
$router->post('/transfers/{id}/return-to-source', [TransferController::class, 'returnToSource'],   'perm:stock.transfer|stock.receive');
$router->post('/transfers/{id}/dispose-damaged',  [TransferController::class, 'disposeDamaged'],   'perm:stock.approve|stock.adjust|stock.receive');
$router->post('/transfers/{id}/damage-photo',     [TransferController::class, 'uploadDamagePhoto'],'perm:stock.receive|stock.transfer');
$router->post('/transfers/{id}/cancel',           [TransferController::class, 'cancel'],           'perm:stock.transfer');
$router->put('/transfers/{id}/transport',  [TransferController::class, 'transport'], 'perm:stock.transfer');
$router->get('/transfers/{id}/print',      [TransferController::class, 'printData'], 'perm:stock.view|stock.transfer|stock.receive');

// IN-03 Replenishment Planner
$router->get('/replenishment',          [ReplenishController::class, 'index'],      'perm:replenish.view');
$router->get('/reorder-rules',          [ReplenishController::class, 'rules'],      'perm:replenish.view');
$router->post('/reorder-rules',         [ReplenishController::class, 'saveRule'],   'perm:replenish.manage|stock.adjust');
$router->delete('/reorder-rules/{id}',  [ReplenishController::class, 'deleteRule'], 'perm:replenish.manage|stock.adjust');
