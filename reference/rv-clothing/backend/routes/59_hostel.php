<?php
/** @var Router $router */
// Developer brief v3.0 — hostel booking by parents and inside / outside dhobi marking (docs/BRIEF-V3-PLAN.md §4).

// Marking work: inside done, outside batch send-out / slip / piece return
$router->post('/stitch-jobs/send-out',         [StitchController::class, 'sendOut'],   'perm:pos.use|sales.manage|sales.dispatch|production.stage');
$router->get('/stitch-jobs/batches/{batchNo}', [StitchController::class, 'batchSlip'], 'perm:pos.use|sales.view|sales.dispatch|stock.view');
$router->post('/stitch-jobs/batches/{batchNo}/bill', [StitchController::class, 'billBatch'], 'perm:accounts.manage');
$router->post('/stitch-jobs/{id}/done',        [StitchController::class, 'step'],      'perm:pos.use|sales.dispatch|production.stage');
$router->post('/stitch-jobs/{id}/back',        [StitchController::class, 'back'],      'perm:pos.use|sales.manage|sales.dispatch|production.stage');

// Parent hostel booking & booking slip
$router->post('/hostel-bookings',              [HostelBookingController::class, 'store'], 'perm:pos.use|sales.manage');
$router->get('/hostel-bookings/{id}/slip',     [HostelBookingController::class, 'slip'],  'perm:pos.use|sales.view|sales.manage|sales.dispatch');
