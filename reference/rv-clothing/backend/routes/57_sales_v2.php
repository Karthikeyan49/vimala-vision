<?php
/** @var Router $router */
// Developer brief v2.0, phase 2 — sales (docs/BRIEF-V2-PLAN.md §4, database/026_promotions_orders.sql).

// S1 Offers
$router->get('/promotions',                 [PromotionController::class, 'index'],   'perm:prices.view|pos.use|offers.manage');
$router->post('/promotions/preview',        [PromotionController::class, 'preview'], 'perm:prices.view|pos.use|offers.manage');
$router->get('/promotions/{id}',            [PromotionController::class, 'show'],    'perm:prices.view|pos.use|offers.manage');
$router->post('/promotions',                [PromotionController::class, 'store'],   'perm:offers.manage');
$router->put('/promotions/{id}',            [PromotionController::class, 'update'],  'perm:offers.manage');
$router->post('/promotions/{id}/activate',  [PromotionController::class, 'status'],     'perm:offers.manage');
$router->post('/promotions/{id}/stop',      [PromotionController::class, 'status'],     'perm:offers.manage');
$router->post('/promotions/{id}/clone',     [PromotionController::class, 'cloneOffer'], 'perm:offers.manage');

// S2 Collection point and the order's progress · S4 reservation rules
$router->post('/sales-orders/allocate',          [OrderFlowController::class, 'allocate'],       'perm:sales.manage|sales.reallocate');
$router->post('/sales-orders/release-expired',   [OrderFlowController::class, 'releaseExpired'], 'perm:sales.manage|sales.reallocate');
$router->post('/sales-orders/{id}/progress',     [OrderFlowController::class, 'progress'],       'perm:sales.manage|sales.dispatch|labels.print');
$router->post('/sales-orders/{id}/reallocate',   [OrderFlowController::class, 'reallocate'],     'perm:sales.reallocate');

// S3 Stocked packages
$router->post('/bundles/{id}/assemble',  [BundleController::class, 'build'], 'perm:packages.build');
$router->post('/bundles/{id}/unpack',    [BundleController::class, 'build'], 'perm:packages.build');
