<?php
/** @var Router $router */
// Developer brief v2.0, phase 3 — delivery (docs/BRIEF-V2-PLAN.md §5, database/027_collection.sql).

// D1 The collection desk · D3 the call log
$router->get('/collections',                         [CollectionController::class, 'index'],    'perm:pos.use|sales.view|sales.dispatch');
$router->get('/collections/handovers/{id}/receipt',  [CollectionController::class, 'receipt'],  'perm:pos.use|sales.view|sales.dispatch');
$router->get('/collections/{id}',                    [CollectionController::class, 'show'],     'perm:pos.use|sales.view|sales.dispatch');
$router->post('/collections/{id}/payment',     [CollectionController::class, 'payment'],  'perm:pos.use|payments.record|sales.dispatch');
$router->post('/collections/{id}/handover',    [CollectionController::class, 'handover'], 'perm:pos.use|sales.dispatch');
$router->post('/collections/{id}/notify',      [CollectionController::class, 'notify'],   'perm:pos.use|sales.view|sales.dispatch');
$router->get('/contact-attempts',              [CollectionController::class, 'attempts'],   'perm:pos.use|sales.view|leads.view');
$router->post('/contact-attempts',             [CollectionController::class, 'logAttempt'], 'perm:pos.use|sales.view|leads.manage');

// D2 Dhobi stitching
$router->get('/stitch-jobs',                   [StitchController::class, 'index'],     'perm:pos.use|sales.view|stock.view');
$router->post('/stitch-jobs/from-order/{id}',  [StitchController::class, 'fromOrder'], 'perm:pos.use|sales.manage|sales.dispatch');
$router->post('/stitch-jobs/from-bill/{id}',   [StitchController::class, 'fromBill'],  'perm:pos.use|sales.manage');
$router->post('/stitch-jobs/{id}/stitched',    [StitchController::class, 'step'],      'perm:pos.use|sales.dispatch|production.stage');
$router->post('/stitch-jobs/{id}/checked',     [StitchController::class, 'step'],      'perm:pos.use|sales.dispatch|stock.approve');
$router->post('/stitch-jobs/{id}/cancel',      [StitchController::class, 'step'],      'perm:sales.manage|stock.approve');
