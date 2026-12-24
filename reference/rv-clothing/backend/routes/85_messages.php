<?php
/** @var Router $router */

// ST-03 Messages — WhatsApp / SMS outbox and provider configuration
$router->get('/messages',               [MessageController::class, 'index'],        'perm:settings.manage');
$router->get('/messages/settings',      [MessageController::class, 'settings'],     'perm:settings.manage');
$router->put('/messages/settings',      [MessageController::class, 'saveSettings'], 'perm:settings.manage');
$router->post('/messages/settings',     [MessageController::class, 'saveSettings'], 'perm:settings.manage');
$router->post('/messages/flush',        [MessageController::class, 'flush'],        'perm:settings.manage');
$router->post('/messages/test',         [MessageController::class, 'test'],         'perm:settings.manage');
$router->post('/messages/preview',      [MessageController::class, 'preview'],      'perm:settings.manage');
$router->get('/messages/jobs',          [HealthController::class, 'jobs'],          'perm:settings.manage');
$router->post('/messages/jobs/nightly', [HealthController::class, 'runNightly'],    'perm:settings.manage');
$router->post('/messages/{id}/retry',   [MessageController::class, 'retry'],        'perm:settings.manage');
$router->post('/messages/{id}/cancel',  [MessageController::class, 'cancel'],       'perm:settings.manage');
$router->post('/messages/{id}/review',  [MessageController::class, 'review'],       'perm:settings.manage');
