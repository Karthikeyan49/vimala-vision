<?php
/** @var Router $router */

// SC-01 School 360 — one call for the whole page
$router->get('/schools/{id}/overview',            [SchoolHubController::class, 'overview'],        'perm:schools.view');

// SC-02 Agreements (database/008_schools.sql)
$router->get('/school-agreements',                [SchoolHubController::class, 'agreements'],      'perm:schools.view');
$router->get('/school-agreements/{id}',           [SchoolHubController::class, 'showAgreement'],   'perm:schools.view');
$router->get('/school-agreements/{id}/plan',      [SchoolHubController::class, 'plan'],            'perm:schools.view');
$router->post('/school-agreements',               [SchoolHubController::class, 'storeAgreement'],  'perm:schools.manage');
$router->put('/school-agreements/{id}',           [SchoolHubController::class, 'updateAgreement'], 'perm:schools.manage');
$router->post('/school-agreements/{id}/renew',    [SchoolHubController::class, 'renew'],           'perm:schools.manage');
$router->post('/school-agreements/{id}/cancel',   [SchoolHubController::class, 'cancel'],          'perm:schools.manage');
// Also needs prices.manage (checked in the controller): it writes price rules.
$router->post('/school-agreements/{id}/apply-rates', [SchoolHubController::class, 'applyRates'],   'perm:schools.manage');

// SC-03 Stalls & Live Counters, and the Stall phone app
$router->get('/trial-stock',                      [TrialStockController::class, 'index'],          'perm:stalls.manage|schools.view|pos.use');
$router->put('/trial-stock',                      [TrialStockController::class, 'set'],            'perm:stalls.manage|stock.adjust');
$router->get('/stalls',                           [StallController::class, 'index'],               'perm:stalls.manage|schools.view');
$router->get('/stalls/{id}',                      [StallController::class, 'show'],                'perm:stalls.manage|schools.view');
$router->get('/stalls/{id}/settlement',           [StallController::class, 'settlement'],          'perm:stalls.manage|schools.view');
$router->post('/stalls',                          [StallController::class, 'store'],               'perm:stalls.manage');
$router->put('/stalls/{id}',                      [StallController::class, 'update'],              'perm:stalls.manage');
$router->get('/stalls/{id}/staff-options',        [StallController::class, 'staffOptions'],        'perm:stalls.manage');
$router->post('/stalls/{id}/staff',               [StallController::class, 'assignStaff'],         'perm:stalls.manage');
$router->post('/stalls/{id}/open',                [StallController::class, 'open'],                'perm:stalls.manage');
$router->post('/stalls/{id}/close',               [StallController::class, 'close'],               'perm:stalls.manage');
$router->get('/stall-app/home',                   [StallController::class, 'home'],                'perm:stock.view|pos.use|stalls.manage');

// IN-01 stock by location: how much is where
$router->get('/stock/matrix',                     [StockController::class, 'matrix'],              'perm:stock.view');
