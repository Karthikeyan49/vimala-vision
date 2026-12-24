<?php
/** @var Router $router */

// MD-07 Students (meeting 2: advances against a student ID / dhobi number)
$router->get('/students',                      [StudentController::class, 'index'],         'perm:students.view');
$router->get('/students/lookup',               [StudentController::class, 'lookup'],        'perm:students.view|pos.use');
$router->get('/students/promotion',            [StudentController::class, 'promotion'],     'perm:students.view');
$router->post('/students/promotion',           [StudentController::class, 'promote'],       'perm:students.manage');
$router->get('/students/{id}',                 [StudentController::class, 'show'],          'perm:students.view');
$router->get('/students/{id}/history',         [StudentController::class, 'history'],       'perm:students.view');
$router->get('/students/{id}/orders',          [StudentController::class, 'orders'],        'perm:refunds.request');
$router->post('/students',                     [StudentController::class, 'store'],         'perm:students.manage');
$router->put('/students/{id}',                 [StudentController::class, 'update'],        'perm:students.manage');

// SL-04 Advances & Refunds
$router->get('/advances',                      [AdvanceController::class, 'index'],         'perm:students.view|advances.collect|refunds.approve');
$router->post('/students/{id}/advances',       [AdvanceController::class, 'deposit'],       'perm:advances.collect');
$router->post('/students/{id}/refund-request', [AdvanceController::class, 'requestRefund'], 'perm:refunds.request');

// MD-06 Sets & Packages
$router->get('/bundles',                       [BundleController::class, 'index'],          'perm:masters.view|prices.view|pos.use|labels.print');
$router->get('/bundles/lookup',                [BundleController::class, 'lookup'],         'perm:masters.view|prices.view|pos.use|sales.view');
$router->get('/bundles/{id}/availability',     [BundleController::class, 'availability'],   'perm:masters.view|prices.view|pos.use|packages.build');
$router->get('/bundles/{id}',                  [BundleController::class, 'show'],           'perm:masters.view|prices.view|pos.use|labels.print');
$router->post('/bundles',                      [BundleController::class, 'store'],          'perm:masters.manage|prices.manage');
$router->put('/bundles/{id}',                  [BundleController::class, 'update'],         'perm:masters.manage|prices.manage');
