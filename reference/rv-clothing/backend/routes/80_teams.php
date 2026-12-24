<?php
/** @var Router $router */

// TM-01 Daily checklists (database/009_teams.sql). Runs are made the first time someone opens today's list.
$router->get('/checklists/today',                   [ChecklistController::class, 'today'],          'perm:checklists.do|checklists.manage|checklists.verify');
$router->get('/checklists/history',                 [ChecklistController::class, 'history'],        'perm:checklists.manage|checklists.verify');
$router->get('/checklists/templates',               [ChecklistController::class, 'templates'],      'perm:checklists.manage|checklists.verify');
$router->get('/checklists/templates/{id}',          [ChecklistController::class, 'template'],       'perm:checklists.manage|checklists.verify');
$router->post('/checklists/templates',              [ChecklistController::class, 'createTemplate'], 'perm:checklists.manage');
$router->put('/checklists/templates/{id}',          [ChecklistController::class, 'updateTemplate'], 'perm:checklists.manage');
$router->get('/checklists/runs/{id}',               [ChecklistController::class, 'run'],            'perm:checklists.do|checklists.manage|checklists.verify');
$router->post('/checklists/runs/{id}/tick',         [ChecklistController::class, 'tick'],           'perm:checklists.do|checklists.manage|checklists.verify');
$router->post('/checklists/runs/{id}/done',         [ChecklistController::class, 'markDone'],       'perm:checklists.do|checklists.manage|checklists.verify');
$router->post('/checklists/runs/{id}/verify',       [ChecklistController::class, 'verify'],         'perm:checklists.verify');
$router->post('/checklists/runs/{id}/send-back',    [ChecklistController::class, 'sendBack'],       'perm:checklists.verify');

// TM-02 Field marketing: the agent's phone (start / visit / end) and the desk's views.
$router->get('/field/me',                [FieldController::class, 'me'],       'perm:field.log');
$router->post('/field/trips/start',      [FieldController::class, 'start'],    'perm:field.log');
$router->get('/field/trips/{id}',        [FieldController::class, 'trip'],     'perm:field.log|leads.view|staff.manage|checklists.manage');
$router->put('/field/trips/{id}',        [FieldController::class, 'updateTrip'], 'perm:field.log|staff.manage|checklists.manage');
$router->post('/field/trips/{id}/end',   [FieldController::class, 'end'],      'perm:field.log|staff.manage|checklists.manage');
$router->post('/field/visits',           [FieldController::class, 'logVisit'], 'perm:field.log');
$router->get('/field/today',             [FieldController::class, 'today'],    'perm:field.log|leads.view|staff.manage|checklists.manage');
$router->get('/field/day',               [FieldController::class, 'day'],      'perm:field.log|leads.view|staff.manage|checklists.manage');
$router->get('/field/summary',           [FieldController::class, 'summary'],  'perm:field.log|leads.view|staff.manage|checklists.manage');
$router->post('/field/locations',        [FieldController::class, 'recordLocation'], 'perm:attendance.mark|field.log');
$router->get('/field/locations',         [FieldController::class, 'locations'],      'perm:attendance.mark|field.log|leads.view|staff.manage|checklists.manage');

// TM-03 Leads & quotations
$router->get('/leads',                      [LeadController::class, 'index'],   'perm:leads.view');
$router->get('/leads/owners',               [LeadController::class, 'owners'],  'perm:leads.view');
$router->get('/leads/{id}',                 [LeadController::class, 'show'],    'perm:leads.view');
$router->post('/leads',                     [LeadController::class, 'store'],   'perm:leads.manage');
$router->put('/leads/{id}',                 [LeadController::class, 'update'],  'perm:leads.manage');
$router->post('/leads/{id}/stage',          [LeadController::class, 'stage'],   'perm:leads.manage');
$router->post('/leads/{id}/convert',        [LeadController::class, 'convert'], 'perm:leads.manage');
$router->get('/quotations',                 [QuotationController::class, 'index'],  'perm:leads.view');
$router->get('/quotations/{id}',            [QuotationController::class, 'show'],   'perm:leads.view');
$router->post('/quotations',                [QuotationController::class, 'store'],  'perm:leads.manage');
$router->put('/quotations/{id}',            [QuotationController::class, 'update'], 'perm:leads.manage');
$router->post('/quotations/{id}/status',    [QuotationController::class, 'status'], 'perm:leads.manage');
$router->post('/quotations/{id}/revise',    [QuotationController::class, 'revise'], 'perm:leads.manage');

// TM-04 Product development
$router->get('/product-dev',                [ProductDevController::class, 'index'],    'perm:productdev.view');
$router->get('/product-dev/owners',         [ProductDevController::class, 'owners'],   'perm:productdev.view');
$router->get('/product-dev/versions',       [ProductDevController::class, 'versions'], 'perm:productdev.view|samples.view');
$router->get('/product-dev/{id}',           [ProductDevController::class, 'show'],     'perm:productdev.view');
$router->post('/product-dev',               [ProductDevController::class, 'store'],  'perm:productdev.manage');
$router->put('/product-dev/{id}',           [ProductDevController::class, 'update'], 'perm:productdev.manage');
$router->post('/product-dev/{id}/stage',    [ProductDevController::class, 'stage'],  'perm:productdev.manage');
