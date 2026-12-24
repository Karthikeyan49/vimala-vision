<?php
/** @var Router $router */

// PR-01 BOM & Consumption
$router->get('/boms',               [BomController::class, 'index'],    'perm:production.view|cutting.view');
$router->post('/boms',              [BomController::class, 'store'],    'perm:production.manage');
$router->get('/boms/{id}',           [BomController::class, 'show'],     'perm:production.view|cutting.view');
$router->post('/boms/estimate',     [BomController::class, 'estimate'], 'perm:production.view|sales.view|replenish.view');
$router->post('/boms/{id}/revise',  [BomController::class, 'revise'],   'perm:production.manage');
$router->post('/boms/{id}/retire',  [BomController::class, 'retire'],   'perm:production.manage');

// PR-01 Trims in the BOM (buttons, thread, labels, zips …)
$router->get('/bom-trims',          [BomController::class, 'trims'],       'perm:production.view|cutting.view|sales.view');
$router->get('/bom-trims/{id}',     [BomController::class, 'showTrim'],    'perm:production.view|cutting.view|sales.view');
$router->post('/bom-trims',         [BomController::class, 'storeTrim'],   'perm:production.manage|cutting.manage');
$router->put('/bom-trims/{id}',     [BomController::class, 'updateTrim'],  'perm:production.manage|cutting.manage');
$router->delete('/bom-trims/{id}',  [BomController::class, 'deleteTrim'],  'perm:production.manage|cutting.manage');

// PR-02 Work Cards & Job Work
$router->get('/production-overview',                 [WorkOrderController::class, 'overview'],        'perm:production.view|production.plan|production.approve|cutting.view|costing.view');
$router->get('/work-orders',                         [WorkOrderController::class, 'index'],           'perm:production.view');
$router->get('/work-orders/options',                 [WorkOrderController::class, 'options'],         'perm:production.view');
$router->get('/work-orders/readiness',               [WorkOrderController::class, 'readiness'],       'perm:production.view|production.manage');
$router->get('/work-orders/unit-summary',            [WorkOrderController::class, 'unitSummary'],     'perm:production.view');
$router->get('/work-orders/{id}',                    [WorkOrderController::class, 'show'],            'perm:production.view');
$router->post('/work-orders',                        [WorkOrderController::class, 'store'],           'perm:production.manage');
$router->put('/work-orders/{id}',                    [WorkOrderController::class, 'update'],          'perm:production.manage');
$router->post('/work-orders/{id}/terms',             [WorkOrderController::class, 'updateTerms'],     'perm:production.manage');
$router->post('/work-orders/{id}/split',             [WorkOrderController::class, 'split'],           'perm:production.manage');
$router->post('/work-orders/{id}/unit-notices',      [WorkOrderController::class, 'unitNotice'],      'perm:production.stage|production.manage');
$router->post('/work-orders/{id}/release',           [WorkOrderController::class, 'release'],         'perm:production.manage');
$router->post('/work-orders/{id}/issue',             [WorkOrderController::class, 'issue'],           'perm:production.issue');
$router->post('/work-orders/{id}/stage',             [WorkOrderController::class, 'stage'],           'perm:production.stage|production.manage');
$router->post('/work-orders/{id}/start',             [WorkOrderController::class, 'start'],           'perm:production.issue|production.receive|production.stage');
$router->post('/work-orders/{id}/receive',           [WorkOrderController::class, 'receive'],         'perm:production.receive');
$router->post('/work-orders/{id}/approve-variance',  [WorkOrderController::class, 'approveVariance'], 'perm:production.approve');
$router->post('/work-orders/{id}/recount-variance',  [WorkOrderController::class, 'recountVariance'], 'perm:production.receive');
$router->post('/work-orders/{id}/close',             [WorkOrderController::class, 'close'],           'perm:production.approve');
$router->post('/work-orders/{id}/cancel',            [WorkOrderController::class, 'cancel'],          'perm:production.manage');
$router->put('/work-orders/{id}/follow-up',          [WorkOrderController::class, 'followUp'],        'perm:production.manage|production.stage');
$router->put('/work-orders/{id}/assign',             [WorkOrderController::class, 'assign'],          'perm:production.manage|production.stage');

// Trims on the work card, rework / seconds / scrap, and what a work card cost (PR-a, PR-e, PR-c)
$router->post('/work-orders/{id}/trims/issue',       [WorkOrderController::class, 'issueTrims'],     'perm:production.issue');
$router->post('/work-orders/{id}/trims/return',      [WorkOrderController::class, 'returnTrims'],    'perm:production.issue|production.receive');
$router->post('/work-orders/{id}/rework/receive',    [WorkOrderController::class, 'reworkReceive'],  'perm:production.receive');
$router->post('/work-orders/{id}/rework/send-back',  [WorkOrderController::class, 'reworkSendBack'], 'perm:production.manage|production.approve');
$router->post('/work-orders/{id}/seconds/resolve',   [WorkOrderController::class, 'secondsResolve'], 'perm:production.receive|production.approve');
$router->post('/work-orders/{id}/rejects/resolve',   [WorkOrderController::class, 'resolveRejects'], 'perm:production.receive|production.approve');
$router->get('/work-orders/{id}/cost',               [CostingController::class, 'workOrder'],        'perm:costing.view');
$router->put('/work-orders/{id}/cost',               [CostingController::class, 'recordActual'],     'perm:costing.manage');
