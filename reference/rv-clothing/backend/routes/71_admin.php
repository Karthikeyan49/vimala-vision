<?php
/** @var Router $router */

// ST-04 Business Profile (database settings keys business_*, print_*). Any signed-in user reads it: every print needs it.
$router->get('/business-profile',        [BusinessProfileController::class, 'show'],       'auth');
$router->put('/business-profile',        [BusinessProfileController::class, 'update'],     'perm:settings.manage');
$router->post('/business-profile/logo',  [BusinessProfileController::class, 'uploadLogo'], 'perm:settings.manage');
$router->delete('/business-profile/logo', [BusinessProfileController::class, 'removeLogo'], 'perm:settings.manage');

// ST-05 Roles & Permissions (database/021_admin.sql). Reading the list is also what the user form needs.
$router->get('/roles',                   [RoleController::class, 'index'],   'perm:roles.manage|users.manage');
$router->get('/roles/{key}',             [RoleController::class, 'show'],    'perm:roles.manage|users.manage');
$router->post('/roles',                  [RoleController::class, 'store'],   'perm:roles.manage');
$router->put('/roles/{key}',             [RoleController::class, 'update'],  'perm:roles.manage');
$router->delete('/roles/{key}',          [RoleController::class, 'destroy'], 'perm:roles.manage');

// ST-06 Data Import & Backup
$router->get('/imports',                  [ImportController::class, 'index'],   'perm:data.import');
$router->post('/imports/{entity}/preview', [ImportController::class, 'preview'], 'perm:data.import');
$router->post('/imports/{entity}/commit',  [ImportController::class, 'commit'],  'perm:data.import');
$router->get('/backup/log',               [BackupController::class, 'log'],      'perm:data.backup');
$router->get('/backup/download',          [BackupController::class, 'download'], 'perm:data.backup');

// ST-10 Setup Checklist — every master the business sets up before go-live, with how many each has (counts only).
$router->get('/setup/checklist',          [SetupController::class, 'checklist'], 'perm:settings.manage|masters.manage|data.import');
