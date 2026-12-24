<?php
/** @var Router $router */

// Reference data — one batched, ETag-cached call for every dropdown.
$router->get('/reference', [ReferenceController::class, 'show'], 'auth');
$router->get('/search',    [SearchController::class, 'search'], 'auth');

// Stored files — access is decided by the owning record inside the controller.
$router->post('/files',        [FilesController::class, 'upload'],  'auth');
$router->get('/files',         [FilesController::class, 'index'],   'auth');
$router->get('/files/{id}',    [FilesController::class, 'show'],    'auth');
$router->delete('/files/{id}', [FilesController::class, 'destroy'], 'auth');

// The bell.
$router->get('/notifications',           [NotificationController::class, 'index'],    'auth');
$router->put('/notifications/read',      [NotificationController::class, 'read'],     'auth');
$router->put('/notifications/read-all',  [NotificationController::class, 'readAll'],  'auth');
$router->put('/notifications/clear-all', [NotificationController::class, 'clearAll'], 'auth');
