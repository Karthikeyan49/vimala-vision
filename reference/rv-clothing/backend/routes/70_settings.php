<?php
/** @var Router $router */

// ST-01 Users & Access (+ business rules and numbering)
$router->get('/users',                          [AdminController::class, 'users'],        'perm:users.manage');
$router->get('/users/{id}',                     [AdminController::class, 'user'],         'perm:users.manage');
$router->post('/users',                         [AdminController::class, 'createUser'],   'perm:users.manage');
$router->put('/users/{id}',                     [AdminController::class, 'updateUser'],   'perm:users.manage');
// GET /roles and the role editor moved to routes/71_admin.php (RoleController).
$router->get('/audit-log',                      [AdminController::class, 'audit'],        'perm:audit.view|users.manage');
$router->get('/settings',                       [AdminController::class, 'settings'],     'perm:settings.manage');
$router->put('/settings',                       [AdminController::class, 'saveSettings'], 'perm:settings.manage');
$router->put('/settings/sequences/{docType}',   [AdminController::class, 'saveSequence'], 'perm:settings.manage');

// ST-02 Website Sync & POS Devices
$router->get('/integrations/website',                 [IntegrationController::class, 'connectors'],      'perm:integrations.manage');
$router->get('/integrations/website/{id}',            [IntegrationController::class, 'connector'],       'perm:integrations.manage');
$router->post('/integrations/website',                [IntegrationController::class, 'createConnector'], 'perm:integrations.manage');
$router->put('/integrations/website/{id}',            [IntegrationController::class, 'updateConnector'], 'perm:integrations.manage');
$router->post('/integrations/website/{id}/rotate',    [IntegrationController::class, 'rotate'],          'perm:integrations.manage');
$router->get('/integrations/website/{id}/mappings',   [IntegrationController::class, 'mappings'],        'perm:integrations.manage');
$router->post('/integrations/website/{id}/mappings',  [IntegrationController::class, 'saveMapping'],     'perm:integrations.manage');
$router->delete('/integrations/mappings/{id}',        [IntegrationController::class, 'deleteMapping'],   'perm:integrations.manage');
$router->get('/integrations/events',                  [IntegrationController::class, 'events'],          'perm:integrations.manage|sync.resolve');
$router->post('/integrations/events/{id}/retry',      [IntegrationController::class, 'retry'],           'perm:integrations.manage|sync.resolve');
$router->get('/pos-devices',                          [IntegrationController::class, 'devices'],         'perm:integrations.manage');
$router->get('/pos-devices/{id}',                     [IntegrationController::class, 'device'],          'perm:integrations.manage');
$router->post('/pos-devices',                         [IntegrationController::class, 'saveDevice'],      'perm:integrations.manage');
$router->put('/pos-devices/{id}',                     [IntegrationController::class, 'saveDevice'],      'perm:integrations.manage');
$router->get('/sync-issues',                          [IntegrationController::class, 'issues'],          'perm:integrations.manage|sync.resolve');
$router->post('/sync-issues/{id}/resolve',            [IntegrationController::class, 'resolve'],         'perm:integrations.manage|sync.resolve');

// Called by the existing website (public; authenticated by the connector secret).
$router->post('/webhooks/website/{store}',      [IntegrationController::class, 'webhook']);
$router->get('/webhooks/website/{store}/stock', [IntegrationController::class, 'stockFeed']);
$router->get('/webhooks/website/{store}/catalog', [IntegrationController::class, 'catalog']);
$router->get('/webhooks/website/{store}/orders', [IntegrationController::class, 'orderChanges']);
$router->get('/webhooks/website/{store}/orders/{order}', [IntegrationController::class, 'orderStatus']);

// The AI assistant — read-only, answers from backend/ai/*.json and scoped live figures.
$router->post('/ai/ask',         [AiController::class, 'ask'],         'perm:ai.use');
$router->get('/ai/suggestions',  [AiController::class, 'suggestions'], 'perm:ai.use');
$router->get('/ai/knowledge',    [AiController::class, 'knowledge'],   'perm:ai.use');
