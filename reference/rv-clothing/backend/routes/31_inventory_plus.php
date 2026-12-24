<?php
/** @var Router $router */

// IN-06 Stock Count (database/015_inventory_plus.sql)
$router->get('/stock/counts',                          [StockCountController::class, 'index'],     'perm:stock.count|stock.adjust');
$router->post('/stock/counts',                         [StockCountController::class, 'store'],     'perm:stock.adjust');
$router->put('/stock/counts/{id}',                     [StockCountController::class, 'update'],    'perm:stock.adjust');
$router->get('/stock/counts/{id}',                     [StockCountController::class, 'show'],      'perm:stock.count|stock.adjust');
$router->post('/stock/counts/{id}/start',              [StockCountController::class, 'start'],     'perm:stock.adjust');
$router->get('/stock/counts/{id}/lines',               [StockCountController::class, 'lines'],     'perm:stock.count|stock.adjust');
$router->get('/stock/counts/{id}/entries',             [StockCountController::class, 'entries'],   'perm:stock.count|stock.adjust');
$router->post('/stock/counts/{id}/entries',            [StockCountController::class, 'enter'],     'perm:stock.count|stock.adjust');
$router->delete('/stock/counts/{id}/entries/{entryId}', [StockCountController::class, 'voidEntry'], 'perm:stock.count|stock.adjust');
$router->post('/stock/counts/{id}/review',             [StockCountController::class, 'review'],    'perm:stock.adjust');
$router->post('/stock/counts/{id}/reopen',             [StockCountController::class, 'reopen'],    'perm:stock.adjust');
$router->post('/stock/counts/{id}/recount',            [StockCountController::class, 'recount'],   'perm:stock.adjust');
$router->post('/stock/counts/{id}/post',               [StockCountController::class, 'post'],      'perm:stock.adjust');
$router->post('/stock/counts/{id}/cancel',             [StockCountController::class, 'cancel'],    'perm:stock.adjust');
$router->get('/stock/counts/{id}/print',               [StockCountController::class, 'printData'], 'perm:stock.count|stock.adjust');

// IN-07 Stock Valuation
$router->get('/stock/valuation',                       [ValuationController::class, 'index'],      'perm:stock.valuation');
$router->get('/stock/valuation/{variantId}',           [ValuationController::class, 'show'],       'perm:stock.valuation');

// IN-08 Opening Stock
$router->get('/stock/opening',                         [OpeningStockController::class, 'index'],   'perm:stock.adjust');
$router->post('/stock/opening/preview',                [OpeningStockController::class, 'preview'], 'perm:stock.adjust');
$router->post('/stock/opening',                        [OpeningStockController::class, 'store'],   'perm:stock.adjust');

// Stock card, bins, reason codes, material issue
$router->get('/stock/card',                            [StockController::class, 'card'],           'perm:stock.view');
$router->get('/stock/bins',                            [StockController::class, 'bins'],           'perm:stock.view');
$router->put('/stock/bins',                            [StockController::class, 'saveBins'],       'perm:stock.adjust');
$router->get('/stock/reason-codes',                    [StockController::class, 'reasonCodes'],    'perm:stock.view|stock.adjust');
$router->post('/stock/reason-codes',                   [StockController::class, 'saveReasonCode'], 'perm:stock.approve');
$router->put('/stock/reason-codes/{id}',               [StockController::class, 'saveReasonCode'], 'perm:stock.approve');

$router->get('/stock/material-issues',                 [MaterialIssueController::class, 'index'],  'perm:stock.view');
$router->get('/stock/material-issues/{id}',            [MaterialIssueController::class, 'show'],   'perm:stock.view');
$router->post('/stock/material-issues',                [MaterialIssueController::class, 'store'],  'perm:stock.adjust');
$router->post('/stock/material-issues/{id}/cancel',    [MaterialIssueController::class, 'cancel'], 'perm:stock.adjust');
