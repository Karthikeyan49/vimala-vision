<?php
declare(strict_types=1);

/** Credit purchase routes (V3-5): vendor credit usage & PO advances. Keep each call on a single literal line for scripts/ai-sync.mjs. */

$router->get('/vendors/{id}/credit',         [VendorController::class, 'b1Credit'],        'perm:purchase.view|contacts.manage|accounts.view');
$router->post('/purchase-orders/{id}/advance', [PurchaseController::class, 'b1RecordAdvance'], 'perm:payments.record');
