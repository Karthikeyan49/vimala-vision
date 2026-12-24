<?php
/** @var Router $router */

// Brief v3 · V3-3 (RFQ samples) & V3-4 (Replacement purchase returns)

// V3-3: Samples per vendor × RFQ line
$router->post('/rfqs/{id}/samples',                        [RfqController::class, 'requestSample'],    'perm:purchase.manage');
$router->post('/rfq-samples/{id}/receive',                 [RfqController::class, 'receiveSample'],    'perm:purchase.manage');
$router->post('/rfq-samples/{id}/check',                   [RfqController::class, 'checkSample'],      'perm:purchase.manage');

// V3-4: Convert outstanding replacement return to debit note
$router->post('/purchase-returns/{id}/convert-to-debit-note', [PurchaseReturnController::class, 'convertToDebitNote'], 'perm:purchase.manage');
