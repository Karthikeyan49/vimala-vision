<?php
/** @var Router $router */

// PR-01 Cutting Standards (the BOM, by school + pattern + size, with quantity slabs)
$router->get('/boms/standard',  [BomController::class, 'standard'],     'perm:production.view|cutting.view|sales.view');
$router->post('/boms/standard', [BomController::class, 'saveStandard'], 'perm:production.manage|cutting.manage');
$router->post('/boms/standard/remove-fabric', [BomController::class, 'removeComponent'], 'perm:production.manage|cutting.manage');

// IN-04 Fabric Rolls
$router->get('/rolls',           [RollController::class, 'index'],    'perm:stock.view|cutting.view|labels.print');
$router->get('/rolls/lookup',    [RollController::class, 'lookup'],   'perm:stock.view|cutting.view|labels.print|production.issue');
$router->get('/rolls/unrolled',  [RollController::class, 'unrolled'], 'perm:stock.adjust|purchase.receive|cutting.manage');
$router->get('/rolls/{id}',      [RollController::class, 'show'],     'perm:stock.view|cutting.view|labels.print');
$router->put('/rolls/{id}',      [RollController::class, 'updateSpecs'], 'perm:stock.adjust|purchase.receive|cutting.manage');
$router->post('/rolls/register', [RollController::class, 'register'], 'perm:stock.adjust|purchase.receive|cutting.manage');
$router->post('/rolls/split',    [RollController::class, 'split'],    'perm:stock.adjust|purchase.receive|cutting.manage');
$router->post('/rolls/{id}/waste', [RollController::class, 'waste'], 'perm:stock.adjust|cutting.manage|pos.use');

// PR-03 Cutting
$router->post('/cutting/plan',            [CutOrderController::class, 'plan'],   'perm:cutting.view|production.view');
$router->post('/cutting/plan-set',        [CutOrderController::class, 'planSet'], 'perm:cutting.view|production.view');
$router->get('/cut-orders',               [CutOrderController::class, 'index'],  'perm:cutting.view|production.view');
$router->get('/cut-orders/{id}',          [CutOrderController::class, 'show'],   'perm:cutting.view|production.view');
$router->post('/cut-orders',              [CutOrderController::class, 'store'],  'perm:cutting.manage|pos.use');
$router->post('/cut-orders/{id}/cancel',  [CutOrderController::class, 'cancel'], 'perm:cutting.manage');
