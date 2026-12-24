<?php
declare(strict_types=1);
/** @var Router $router */

/**
 * Phase 5 — CRM, sample kits, and outreach campaign routes (C1–C3).
 */

// ── C1: Season opportunities ─────────────────────────────────────────────────
$router->get('/opportunities',                [OpportunityController::class, 'index'],       'perm:leads.view');
$router->get('/opportunities/seasons',        [OpportunityController::class, 'seasons'],     'perm:leads.view');
$router->get('/opportunities/{id}',           [OpportunityController::class, 'show'],        'perm:leads.view');
$router->get('/opportunities/{id}/linkables', [OpportunityController::class, 'linkables'],   'perm:leads.view');
$router->post('/opportunities',               [OpportunityController::class, 'store'],       'perm:leads.manage');
$router->put('/opportunities/{id}',           [OpportunityController::class, 'update'],      'perm:leads.manage');
$router->post('/opportunities/{id}/stage',    [OpportunityController::class, 'stage'],       'perm:leads.manage');
$router->post('/opportunities/{id}/activities', [OpportunityController::class, 'addActivity'], 'perm:leads.manage');

// ── C2: Product dev versions & school showings ───────────────────────────────
$router->post('/product-dev/{id}/versions',         [ProductDevController::class, 'addVersion'],    'perm:productdev.manage');
$router->put('/product-dev/versions/{vid}',         [ProductDevController::class, 'updateVersion'], 'perm:productdev.manage');
$router->post('/product-dev/versions/{vid}/showings', [ProductDevController::class, 'addShowing'],  'perm:productdev.manage|leads.manage|field.log');
$router->put('/product-dev/showings/{sid}',         [ProductDevController::class, 'updateShowing'], 'perm:productdev.manage|leads.manage|field.log');

// ── C2: Sample kits & sample stock ───────────────────────────────────────────
$router->get('/sample-kits',                        [SampleKitController::class, 'index'],           'perm:samples.view');
$router->get('/sample-kits/stock',                  [SampleKitController::class, 'stock'],           'perm:samples.view|stock.view');
$router->get('/sample-kits/{id}',                   [SampleKitController::class, 'show'],            'perm:samples.view');
$router->post('/sample-kits',                       [SampleKitController::class, 'store'],           'perm:samples.manage');
$router->put('/sample-kits/{id}',                   [SampleKitController::class, 'update'],          'perm:samples.manage');
$router->post('/sample-kits/{id}/tasks',            [SampleKitController::class, 'addTasks'],        'perm:samples.manage');
$router->post('/sample-kits/{id}/items',            [SampleKitController::class, 'addItem'],         'perm:samples.manage');
$router->post('/sample-kits/{id}/checklist',        [SampleKitController::class, 'checklist'],       'perm:samples.manage');
$router->post('/sample-kits/{id}/issue',            [SampleKitController::class, 'issue'],           'perm:samples.manage');
$router->post('/sample-kits/{id}/return',           [SampleKitController::class, 'returnKit'],       'perm:samples.manage');
$router->post('/sample-kits/{id}/kept',             [SampleKitController::class, 'keptBySchool'],    'perm:samples.manage');
$router->post('/sample-kits/{id}/write-off',        [SampleKitController::class, 'requestWriteOff'], 'perm:samples.manage');
$router->post('/sample-kits/moves/{moveId}/approve', [SampleKitController::class, 'decideWriteOff'], 'perm:samples.approve');
$router->post('/sample-kits/moves/{moveId}/reject', [SampleKitController::class, 'decideWriteOff'],  'perm:samples.approve');

// ── C3: Contact consent prefs & WhatsApp/SMS campaigns ───────────────────────
$router->get('/contact-prefs',                         [CampaignController::class, 'prefs'],         'perm:campaigns.view|settings.manage');
$router->post('/contact-prefs',                        [CampaignController::class, 'savePref'],      'perm:campaigns.manage|settings.manage');
$router->put('/contact-prefs',                         [CampaignController::class, 'savePref'],      'perm:campaigns.manage|settings.manage');
$router->post('/contact-prefs/upsert',                 [CampaignController::class, 'savePref'],      'perm:campaigns.manage|settings.manage|leads.manage|pos.use|students.manage');
$router->post('/contact-prefs/import',                 [CampaignController::class, 'importPrefs'],   'perm:campaigns.manage|settings.manage');
$router->get('/campaigns',                             [CampaignController::class, 'index'],         'perm:campaigns.view');
$router->get('/campaigns/{id}',                        [CampaignController::class, 'show'],          'perm:campaigns.view');
$router->post('/campaigns',                            [CampaignController::class, 'store'],         'perm:campaigns.manage');
$router->put('/campaigns/{id}',                        [CampaignController::class, 'update'],        'perm:campaigns.manage');
$router->get('/campaigns/{id}/preview',                [CampaignController::class, 'preview'],       'perm:campaigns.view');
$router->post('/campaigns/{id}/submit',                [CampaignController::class, 'submit'],        'perm:campaigns.manage');
$router->post('/campaigns/{id}/approve',               [CampaignController::class, 'approve'],       'perm:campaigns.approve');
$router->post('/campaigns/{id}/reject',                [CampaignController::class, 'reject'],        'perm:campaigns.approve');
$router->post('/campaigns/{id}/cancel',                [CampaignController::class, 'cancel'],        'perm:campaigns.manage|campaigns.approve');
$router->post('/campaigns/{id}/send',                  [CampaignController::class, 'send'],          'perm:campaigns.manage');
$router->post('/campaigns/{id}/retry',                 [CampaignController::class, 'retry'],         'perm:campaigns.manage');
$router->post('/campaigns/{id}/recipients/{rid}/delivered', [CampaignController::class, 'markDelivered'], 'perm:campaigns.manage');
