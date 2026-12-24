<?php
/** @var Router $router */

$router->get('/stage-wage-rates',         [StageWageController::class, 'index'],       'perm:costing.view');
$router->get('/stage-wage-rates/{id}',    [StageWageController::class, 'show'],        'perm:costing.view');
$router->post('/stage-wage-rates',        [StageWageController::class, 'store'],       'perm:costing.manage');
$router->put('/stage-wage-rates',         [StageWageController::class, 'saveGarment'], 'perm:costing.manage');
$router->put('/stage-wage-rates/{id}',    [StageWageController::class, 'update'],      'perm:costing.manage');
$router->delete('/stage-wage-rates/{id}', [StageWageController::class, 'destroy'],     'perm:costing.manage');
