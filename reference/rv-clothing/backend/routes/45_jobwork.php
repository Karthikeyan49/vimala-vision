<?php
/** @var Router $router */

// PR-02 Production batches — a school's season of work cards (database/007_jobwork.sql).
// Work card actions (stage, issue cut pieces, unit summary) sit with the work cards in 40_production.php.
$router->get('/production-batches',             [ProductionBatchController::class, 'index'], 'perm:production.view');
$router->get('/production-batches/{id}',        [ProductionBatchController::class, 'show'],  'perm:production.view');
$router->post('/production-batches',            [ProductionBatchController::class, 'store'], 'perm:production.manage');
$router->post('/production-batches/{id}/close', [ProductionBatchController::class, 'close'], 'perm:production.manage');

// PR-06 Job-work challans (database/016_production_plus.sql) — made by the work card's issue, settled by its receipts
$router->get('/challans',              [ChallanController::class, 'index'],  'perm:production.view');
$router->get('/challans/itc04',        [ChallanController::class, 'itc04'],  'perm:production.view');
$router->get('/challans/{id}',         [ChallanController::class, 'show'],   'perm:production.view');
$router->put('/challans/{id}',         [ChallanController::class, 'update'], 'perm:production.issue|production.manage');
$router->post('/challans/{id}/void',   [ChallanController::class, 'void'], 'perm:production.issue|production.manage');
$router->get('/challans/{id}/documents', [ChallanController::class, 'documents'], 'perm:production.view');
$router->post('/challans/{id}/documents', [ChallanController::class, 'attach'], 'perm:production.issue|production.manage');
$router->get('/challans/{id}/documents/{fileId}', [ChallanController::class, 'document'], 'perm:production.view');
