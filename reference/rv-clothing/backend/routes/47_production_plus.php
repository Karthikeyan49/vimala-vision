<?php
/** @var Router $router */

// PR-07 Costing (database/016_production_plus.sql)
$router->get('/cost-sheets',                  [CostingController::class, 'index'],     'perm:costing.view');
$router->post('/cost-sheets/calculate',       [CostingController::class, 'calculate'], 'perm:costing.view');
$router->get('/cost-sheets/{id}',             [CostingController::class, 'show'],      'perm:costing.view');
$router->post('/cost-sheets',                 [CostingController::class, 'store'],     'perm:costing.manage');
$router->put('/cost-sheets/{id}',             [CostingController::class, 'update'],    'perm:costing.manage');
$router->post('/cost-sheets/{id}/activate',   [CostingController::class, 'activate'],  'perm:costing.manage');
$router->post('/cost-sheets/{id}/clone',      [CostingController::class, 'cloneSheet'],'perm:costing.manage');
$router->delete('/cost-sheets/{id}',          [CostingController::class, 'destroy'],   'perm:costing.manage');

// PR-05 Material Planning
$router->get('/mrp/orders',                   [MrpController::class, 'orders'],        'perm:production.plan');
$router->get('/mrp/run',                      [MrpController::class, 'run'],           'perm:production.plan');
$router->get('/mrp/runs',                     [MrpController::class, 'runs'],          'perm:production.plan');
$router->get('/mrp/runs/{id}',                [MrpController::class, 'show'],          'perm:production.plan');
$router->post('/mrp/runs',                    [MrpController::class, 'save'],          'perm:production.plan');
$router->post('/mrp/work-orders',             [MrpController::class, 'workOrders'],    'perm:production.manage');
