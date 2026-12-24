<?php
/** @var Router $router */

// SL-05 Customers and the customer 360
$router->get('/customers',                     [CustomerController::class, 'index'],       'perm:sales.view|accounts.view');
$router->get('/customers/{id}',                [CustomerController::class, 'show'],        'perm:sales.view|accounts.view');
$router->get('/customers/{id}/orders',         [CustomerController::class, 'orders'],      'perm:sales.view|accounts.view');
$router->get('/customers/{id}/deliveries',     [CustomerController::class, 'deliveries'],  'perm:sales.view|accounts.view');
$router->get('/customers/{id}/ledger',         [CustomerController::class, 'ledger'],      'perm:sales.view|accounts.view');
$router->get('/customers/{id}/price-rules',    [CustomerController::class, 'priceRules'],  'perm:sales.view|accounts.view');

// SL-c Transporters
$router->get('/transporters',                  [TransporterController::class, 'index'],    'perm:sales.view');
$router->get('/transporters/{id}',             [TransporterController::class, 'show'],     'perm:sales.view');
$router->post('/transporters',                 [TransporterController::class, 'store'],    'perm:sales.dispatch|sales.manage');
$router->put('/transporters/{id}',             [TransporterController::class, 'update'],   'perm:sales.dispatch|sales.manage');
$router->delete('/transporters/{id}',          [TransporterController::class, 'destroy'],  'perm:sales.dispatch|sales.manage');

// SL-d GST tax invoice: everything the print needs, and the e-invoice details made on the portal
$router->get('/invoices/{id}/print-data',      [InvoicePrintController::class, 'show'],     'perm:accounts.view|sales.view');
$router->put('/invoices/{id}/einvoice',        [InvoicePrintController::class, 'einvoice'], 'perm:accounts.manage');

// SL-06 Sales targets
$router->get('/targets',                       [TargetController::class, 'index'],         'perm:sales.view|targets.manage');
$router->get('/targets/subjects',              [TargetController::class, 'subjects'],      'perm:sales.view|targets.manage');
$router->get('/targets/{id}/breakdown',        [TargetController::class, 'breakdown'],     'perm:sales.view|targets.manage');
$router->post('/targets/copy',                 [TargetController::class, 'copy'],          'perm:targets.manage');
$router->post('/targets',                      [TargetController::class, 'store'],         'perm:targets.manage');
$router->put('/targets/{id}',                  [TargetController::class, 'update'],        'perm:targets.manage');
$router->delete('/targets/{id}',               [TargetController::class, 'destroy'],       'perm:targets.manage');
