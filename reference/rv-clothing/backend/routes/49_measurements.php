<?php
/** @var Router $router */

// SL-09 Measurements (requiremt2.md 6.3): fields per garment, a person's trial and final sizes, summaries, orders.
$router->get('/measurement-fields',               [MeasurementController::class, 'fields'],     'perm:measurements.view|masters.view');
$router->put('/measurement-fields',               [MeasurementController::class, 'saveFields'], 'perm:masters.manage');
$router->get('/measurements',                     [MeasurementController::class, 'index'],      'perm:measurements.view');
$router->get('/measurements/class',               [MeasurementController::class, 'classSheet'], 'perm:measurements.view');
$router->post('/measurements/class',              [MeasurementController::class, 'storeClass'], 'perm:measurements.manage');
$router->get('/measurements/unmeasured',          [MeasurementController::class, 'unmeasured'], 'perm:measurements.view');
$router->get('/measurements/summary',             [MeasurementController::class, 'summary'],    'perm:measurements.view');
$router->post('/measurements/order',              [MeasurementController::class, 'order'],      'perm:measurements.manage');
$router->get('/measurements/person/{customerId}', [MeasurementController::class, 'person'],     'perm:measurements.view');
$router->get('/measurements/{id}',                [MeasurementController::class, 'show'],       'perm:measurements.view');
$router->post('/measurements',                    [MeasurementController::class, 'store'],      'perm:measurements.manage');
$router->put('/measurements/{id}',                [MeasurementController::class, 'update'],     'perm:measurements.manage');
$router->post('/measurements/{id}/approve',       [MeasurementController::class, 'approve'],    'perm:measurements.manage');
$router->post('/measurements/{id}/cancel',        [MeasurementController::class, 'cancel'],     'perm:measurements.manage');
$router->get('/sales-orders/{id}/measurements',   [MeasurementController::class, 'jobSheet'],   'perm:sales.view|measurements.view|production.view');
$router->get('/sales-orders/{id}/packing-list',   [MeasurementController::class, 'packingListForOrder'],    'perm:sales.view|measurements.view|production.view');
$router->get('/dispatches/{id}/packing-list',     [MeasurementController::class, 'packingListForDispatch'], 'perm:sales.view|measurements.view|sales.dispatch');
