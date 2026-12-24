<?php
declare(strict_types=1);

// Meeting 3 · Item 3: Unique barcode per physical piece (`items.barcode_per_piece = 1`).
$router->get('/piece-barcodes',             [PieceBarcodeController::class, 'index'],       'perm:labels.print|stock.view');
$router->get('/piece-barcodes/lookup',      [PieceBarcodeController::class, 'lookup'],      'auth');
$router->get('/piece-barcodes/label-meta',  [PieceBarcodeController::class, 'labelMeta'],   'perm:labels.print|stock.view');
$router->post('/piece-barcodes/generate',   [PieceBarcodeController::class, 'generate'],    'perm:labels.print|purchase.receive|stock.adjust');
$router->post('/piece-barcodes/printed',    [PieceBarcodeController::class, 'markPrinted'], 'perm:labels.print');
$router->post('/piece-barcodes/{id}/void',  [PieceBarcodeController::class, 'voidPiece'],   'perm:labels.print|stock.adjust');
