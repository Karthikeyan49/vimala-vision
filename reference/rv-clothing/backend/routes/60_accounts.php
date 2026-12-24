<?php
/** @var Router $router */

// AC-01 Invoices & Supplier Bills
$router->get('/invoices',                     [AccountsController::class, 'invoices'],   'perm:accounts.view');
$router->get('/invoices/{id}',                [AccountsController::class, 'invoice'],    'perm:accounts.view|sales.view');
$router->put('/invoices/{id}',                [AccountsController::class, 'updateInvoice'], 'perm:accounts.manage');
$router->get('/supplier-bills',               [AccountsController::class, 'bills'],      'perm:accounts.view');
$router->post('/supplier-bills',              [AccountsController::class, 'createBill'], 'perm:accounts.manage');
$router->get('/supplier-bills/{id}',          [AccountsController::class, 'bill'],       'perm:accounts.view');
$router->post('/supplier-bills/{id}/cancel',  [AccountsController::class, 'cancelBill'], 'perm:accounts.manage');

// AC-02 Payments & Outstanding
$router->get('/finance/summary',                 [AccountsController::class, 'summary'],           'perm:accounts.view');
$router->get('/outstanding',                     [AccountsController::class, 'outstanding'],       'perm:accounts.view');
$router->get('/payments',                        [AccountsController::class, 'payments'],          'perm:accounts.view');
$router->post('/payments',                       [AccountsController::class, 'recordPayment'],     'perm:payments.record');
$router->get('/payments/{id}',                   [AccountsController::class, 'payment'],           'perm:accounts.view');
$router->put('/payments/{id}',                   [AccountsController::class, 'updatePayment'],     'perm:payments.record');
$router->post('/payments/{id}/allocate',         [AccountsController::class, 'allocatePayment'],   'perm:payments.record');
$router->post('/payments/{id}/refund',           [AccountsController::class, 'refundPayment'],     'perm:payments.record');
$router->post('/payments/{id}/void',             [AccountsController::class, 'voidPayment'],       'perm:payments.void');
$router->get('/pos-settlements',                 [AccountsController::class, 'settlements'],       'perm:settlements.close|accounts.view');
// GET /pos-settlements/expected and POST /pos-settlements (the day close) are in 56_pos_plus.php.
$router->post('/pos-settlements/{id}/approve',   [AccountsController::class, 'approveSettlement'], 'perm:settlements.approve');

// AC-03 Reports Hub
$router->get('/reports',              [ReportController::class, 'index'],      'perm:reports.view|reports.financial');
$router->get('/reports/{key}',        [ReportController::class, 'run'],        'perm:reports.view|reports.financial');
$router->post('/report-views',        [ReportController::class, 'saveView'],   'perm:reports.view|reports.financial');
$router->delete('/report-views/{id}', [ReportController::class, 'deleteView'], 'perm:reports.view|reports.financial');
