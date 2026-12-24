<?php
/** @var Router $router */
// Developer brief v2.0, phase 1 — inventory (docs/BRIEF-V2-PLAN.md §3, database/025_inventory_v2.sql).

// I3 Supplier bill against the receipt: shortages / excess awaiting the supplier
$router->get('/receipt-differences',                [ReceiptDifferenceController::class, 'index'],   'perm:purchase.view');
$router->post('/receipt-differences/{id}/resolve',  [ReceiptDifferenceController::class, 'resolve'], 'perm:purchase.receive|purchase.manage');

// I5 Goods waiting to be labelled → ready to sell
$router->get('/stock/preparation',            [PreparationController::class, 'index'],    'perm:stock.view|labels.print|purchase.receive');
$router->post('/stock/preparation',           [PreparationController::class, 'ready'],    'perm:stock.adjust|labels.print|purchase.receive');
$router->post('/stock/logo-done',             [PreparationController::class, 'logoDone'], 'perm:stock.adjust|production.receive|production.manage');
$router->post('/stock/preparation/write-off', [PreparationController::class, 'writeOff'], 'perm:stock.adjust|stock.approve');

// I7 Label print requests, the queue and the print log
$router->get('/label-jobs',                       [LabelJobController::class, 'index'],      'perm:labels.print|stock.view');
$router->get('/label-jobs/work-cards',            [LabelJobController::class, 'workCards'],  'perm:labels.print|purchase.receive|stock.transfer|production.manage');
$router->get('/label-jobs/work-cards/{id}',       [LabelJobController::class, 'workCard'],   'perm:labels.print|purchase.receive|stock.transfer|production.manage');
$router->get('/label-jobs/{id}',                  [LabelJobController::class, 'show'],       'perm:labels.print|stock.view');
$router->post('/label-jobs',                      [LabelJobController::class, 'store'],      'perm:labels.print|purchase.receive|stock.transfer|production.manage');
$router->put('/label-jobs/{id}',                  [LabelJobController::class, 'update'],     'perm:labels.print|purchase.receive|stock.transfer|production.manage');
$router->post('/label-jobs/from-receipt/{id}',    [LabelJobController::class, 'fromReceipt'], 'perm:labels.print|purchase.receive');
$router->post('/label-jobs/{id}/print',           [LabelJobController::class, 'printJob'],   'perm:labels.print');
$router->post('/label-jobs/{id}/attached',        [LabelJobController::class, 'step'],       'perm:labels.print|stock.receive');
$router->post('/label-jobs/{id}/checked',         [LabelJobController::class, 'step'],        'perm:labels.print|stock.receive|stock.approve');
$router->post('/label-jobs/{id}/mark-ready',      [LabelJobController::class, 'markReady'],   'perm:labels.print|stock.adjust|stock.receive');
$router->post('/label-jobs/{id}/cancel',          [LabelJobController::class, 'cancel'],     'perm:labels.print');
$router->get('/label-prints',                     [LabelJobController::class, 'prints'],     'perm:labels.print|stock.view');
$router->post('/label-prints',                    [LabelJobController::class, 'logPrint'],   'perm:labels.print');

// I8 Supplier barcodes and bundle tags
$router->get('/barcodes/lookup',            [BarcodeController::class, 'lookup'],        'auth');
$router->get('/variant-barcodes',           [BarcodeController::class, 'barcodes'],      'perm:masters.view|labels.print');
$router->post('/variant-barcodes',          [BarcodeController::class, 'addBarcode'],    'perm:masters.manage|labels.print');
$router->delete('/variant-barcodes/{id}',   [BarcodeController::class, 'deleteBarcode'], 'perm:masters.manage|labels.print');
$router->get('/bundle-tags',                [BarcodeController::class, 'tags'],          'perm:labels.print|stock.view|stock.receive');
$router->post('/bundle-tags',               [BarcodeController::class, 'addTags'],       'perm:labels.print|stock.transfer|production.manage');
$router->post('/bundle-tags/{id}/status',   [BarcodeController::class, 'tagStatus'],     'perm:labels.print|stock.receive|stock.transfer');
