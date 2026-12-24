<?php
/** @var Router $router */

// MD-08 Staff (database/003_foundation.sql)
$router->get('/staff',          [StaffController::class, 'index'],   'perm:staff.manage|checklists.manage|masters.view');
$router->get('/staff/options',  [StaffController::class, 'options'], 'perm:pos.use|staff.manage|checklists.manage|checklists.verify|leads.view|sales.view|production.view|tasks.do|tasks.manage|expenses.record');
$router->get('/staff/{id}',     [StaffController::class, 'show'],    'perm:staff.manage|checklists.manage');
$router->post('/staff',         [StaffController::class, 'store'],   'perm:staff.manage');
$router->put('/staff/{id}',     [StaffController::class, 'update'],  'perm:staff.manage');

// The approvals queue routes are in 14_approvals.php.
