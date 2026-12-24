<?php
/** @var Router $router */

// Purchase & Vendors — ERP standard (docs/ERP-GAP-ANALYSIS.md §2)

// PU-06 Vendors (PU-a, PU-k)
$router->get('/vendors',                         [VendorController::class, 'index'],      'perm:purchase.view|contacts.manage');
$router->get('/vendors/{id}',                    [VendorController::class, 'show'],       'perm:purchase.view|contacts.manage');
$router->get('/vendors/{id}/summary',            [VendorController::class, 'summary'],    'perm:purchase.view|accounts.view');
$router->get('/vendors/{id}/payments',           [VendorController::class, 'payments'],   'perm:purchase.view|accounts.view');
$router->get('/vendors/{id}/returns',            [VendorController::class, 'returns'],    'perm:purchase.view|accounts.view');
$router->get('/vendors/{id}/rfqs',               [VendorController::class, 'rfqs'],       'perm:purchase.view');
$router->get('/vendors/{id}/job-work',           [VendorController::class, 'jobWork'],    'perm:purchase.view|accounts.view');
$router->get('/vendors/{id}/ledger',             [VendorController::class, 'ledger'],     'perm:purchase.view|accounts.view');
$router->get('/vendors/{id}/activity',           [VendorController::class, 'activity'],   'perm:purchase.view|accounts.view|contacts.manage');
$router->get('/vendors/{id}/orders',             [VendorController::class, 'orders'],     'perm:purchase.view');
$router->get('/vendors/{id}/receipts',           [VendorController::class, 'receipts'],   'perm:purchase.view');
$router->get('/vendors/{id}/bills',              [VendorController::class, 'bills'],      'perm:purchase.view|accounts.view');
$router->get('/vendors/{id}/items',              [VendorController::class, 'items'],      'perm:purchase.view|contacts.manage');
$router->get('/vendors/{id}/performance',        [VendorController::class, 'monthly'],    'perm:purchase.view');
$router->post('/vendors/{id}/items',             [VendorController::class, 'addItem'],    'perm:purchase.manage|contacts.manage');
$router->put('/vendors/{id}/items/{itemId}',     [VendorController::class, 'updateItem'], 'perm:purchase.manage|contacts.manage');
$router->delete('/vendors/{id}/items/{itemId}',  [VendorController::class, 'removeItem'], 'perm:purchase.manage|contacts.manage');
$router->get('/vendor-rates',                    [VendorController::class, 'rates'],      'perm:purchase.view|purchase.manage');

// Contact people of any party (vendors here, customers later)
$router->get('/parties/{id}/contacts',           [PartyController::class, 'contacts'],      'perm:masters.view|contacts.manage|purchase.view|accounts.view');
$router->post('/parties/{id}/contacts',          [PartyController::class, 'addContact'],   'perm:contacts.manage|masters.manage');
$router->put('/party-contacts/{id}',             [PartyController::class, 'updateContact'], 'perm:contacts.manage|masters.manage');
$router->delete('/party-contacts/{id}',          [PartyController::class, 'deleteContact'], 'perm:contacts.manage|masters.manage');

// PU-03 Requisitions (PU-b)
$router->get('/requisitions',                                 [RequisitionController::class, 'index'],             'perm:purchase.view|purchase.requisition');
$router->get('/requisitions/stock-context',                   [RequisitionController::class, 'stockContext'],      'perm:purchase.view|purchase.requisition');
$router->get('/requisitions/{id}',                            [RequisitionController::class, 'show'],              'perm:purchase.view|purchase.requisition');
$router->get('/requisitions/{id}/lines/{lineId}/transfers',   [RequisitionController::class, 'eligibleTransfers'], 'perm:purchase.view|purchase.requisition|stock.transfer');
$router->post('/requisitions',                                [RequisitionController::class, 'store'],             'perm:purchase.requisition|purchase.manage|production.plan');
$router->put('/requisitions/{id}',                            [RequisitionController::class, 'update'],            'perm:purchase.requisition|purchase.manage');
$router->post('/requisitions/{id}/submit',                    [RequisitionController::class, 'submit'],            'perm:purchase.requisition|purchase.manage');
$router->post('/requisitions/{id}/cancel',                    [RequisitionController::class, 'cancel'],            'perm:purchase.requisition|purchase.manage');
$router->post('/requisitions/{id}/close',                     [RequisitionController::class, 'close'],             'perm:purchase.manage');
$router->post('/requisitions/{id}/to-po',                     [RequisitionController::class, 'toPo'],              'perm:purchase.manage');
$router->post('/requisitions/{id}/lines/{lineId}/covered',    [RequisitionController::class, 'covered'],           'perm:purchase.manage|stock.transfer');

// PU-04 RFQs and quotes (PU-c)
$router->get('/rfqs',                                  [RfqController::class, 'index'],     'perm:purchase.view');
$router->get('/rfqs/{id}',                             [RfqController::class, 'show'],      'perm:purchase.view');
$router->get('/rfqs/{id}/compare',                     [RfqController::class, 'compare'],   'perm:purchase.view');
$router->post('/rfqs',                                 [RfqController::class, 'store'],     'perm:purchase.manage');
$router->put('/rfqs/{id}',                             [RfqController::class, 'update'],    'perm:purchase.manage');
$router->post('/rfqs/{id}/vendors',                    [RfqController::class, 'addVendor'], 'perm:purchase.manage');
$router->post('/rfqs/{id}/send',                       [RfqController::class, 'send'],      'perm:purchase.manage');
$router->post('/rfqs/{id}/vendors/{vendorRowId}/quote',   [RfqController::class, 'quote'],   'perm:purchase.manage');
$router->post('/rfqs/{id}/vendors/{vendorRowId}/decline', [RfqController::class, 'decline'], 'perm:purchase.manage');
$router->post('/rfqs/{id}/award',                      [RfqController::class, 'award'],     'perm:purchase.manage');
$router->post('/rfqs/{id}/close',                      [RfqController::class, 'close'],     'perm:purchase.manage');
$router->post('/rfqs/{id}/cancel',                     [RfqController::class, 'cancel'],    'perm:purchase.manage');

// PU-05 Purchase returns and debit notes (PU-f, PU-g)
$router->get('/purchase-returns',                      [PurchaseReturnController::class, 'index'],      'perm:purchase.view');
$router->get('/purchase-returns/candidates',           [PurchaseReturnController::class, 'candidates'], 'perm:purchase.view');
$router->get('/purchase-returns/{id}',                 [PurchaseReturnController::class, 'show'],       'perm:purchase.view');
$router->post('/purchase-returns',                     [PurchaseReturnController::class, 'store'],      'perm:purchase.receive|purchase.manage');
$router->put('/purchase-returns/{id}',                 [PurchaseReturnController::class, 'update'],     'perm:purchase.receive|purchase.manage');
$router->post('/purchase-returns/{id}/dispatch',       [PurchaseReturnController::class, 'dispatch'],   'perm:purchase.receive|purchase.manage');
$router->post('/purchase-returns/{id}/cancel',         [PurchaseReturnController::class, 'cancel'],     'perm:purchase.receive|purchase.manage');

$router->get('/debit-notes',                           [DebitNoteController::class, 'index'],   'perm:purchase.view|accounts.view');
$router->get('/debit-notes/{id}',                      [DebitNoteController::class, 'show'],    'perm:purchase.view|accounts.view');
$router->get('/debit-notes/{id}/bills',                [DebitNoteController::class, 'bills'],   'perm:purchase.view|accounts.view');
$router->post('/debit-notes',                          [DebitNoteController::class, 'store'],   'perm:purchase.manage');
$router->post('/debit-notes/{id}/adjust',                           [DebitNoteController::class, 'adjust'],            'perm:purchase.manage|accounts.manage');
$router->post('/debit-notes/{id}/adjustments/{settlementId}/reverse', [DebitNoteController::class, 'reverseAdjustment'], 'perm:purchase.manage|accounts.manage');
$router->post('/debit-notes/{id}/refund',                           [DebitNoteController::class, 'refund'],            'perm:purchase.manage|accounts.manage');
$router->post('/debit-notes/{id}/refunds/{refundId}/reverse',       [DebitNoteController::class, 'reverseRefund'],     'perm:purchase.manage|accounts.manage');
$router->post('/debit-notes/{id}/cancel',                           [DebitNoteController::class, 'cancel'],            'perm:purchase.manage');
