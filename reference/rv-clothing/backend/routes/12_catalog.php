<?php
/** @var Router $router */

// IN-05 Barcode Labels — barcodes for garments, essential tiers and sets; what to print a label for.
// (Items & Variants themselves — MD-01 — stay in 10_masters.php; their validation lives in ItemController.)
$router->get('/labels/variants',          [LabelController::class, 'variants'], 'perm:labels.print');
$router->post('/labels/assign-barcodes',  [LabelController::class, 'assign'],   'perm:labels.print');
