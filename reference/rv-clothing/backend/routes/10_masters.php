<?php
/** @var Router $router */

// MD-01 Items & Variants (Inventory → Items & Variants)
$router->get('/items',                 [ItemController::class, 'index'],          'perm:masters.view|stock.view|purchase.view|sales.view|production.view');
$router->post('/items/import',         [ItemController::class, 'import'],         'perm:masters.manage');
$router->get('/items/{id}',            [ItemController::class, 'show'],           'perm:masters.view|stock.view|purchase.view|sales.view|production.view');
$router->post('/items',                [ItemController::class, 'store'],          'perm:masters.manage');
$router->put('/items/{id}',            [ItemController::class, 'update'],         'perm:masters.manage');
$router->post('/items/{id}/variants',  [ItemController::class, 'addVariant'],     'perm:masters.manage');
$router->put('/variants/{id}',         [ItemController::class, 'updateVariant'],  'perm:masters.manage');
$router->get('/variants/search',       [ItemController::class, 'searchVariants'], 'auth');
$router->get('/variants/{id}',         [ItemController::class, 'variant'],        'auth');

// MD-02 Schools & Sizes (Schools → Schools & Sizes)
$router->get('/schools',                   [SchoolController::class, 'index'],      'perm:masters.view|sales.view');
$router->get('/schools/{id}',              [SchoolController::class, 'show'],       'perm:masters.view|sales.view');
$router->post('/schools',                  [SchoolController::class, 'store'],      'perm:masters.manage');
$router->put('/schools/{id}',              [SchoolController::class, 'update'],     'perm:masters.manage');
$router->get('/school-items',              [SchoolController::class, 'items'],      'perm:masters.view|sales.view');
$router->get('/school-groups',             [SchoolController::class, 'groups'],     'perm:masters.view|sales.view|schools.view');
$router->post('/school-groups',            [SchoolController::class, 'saveGroup'],  'perm:masters.manage');
$router->put('/school-groups/{id}',        [SchoolController::class, 'saveGroup'],  'perm:masters.manage');
$router->post('/school-items',             [SchoolController::class, 'linkItem'],   'perm:masters.manage');
$router->put('/school-items/{id}',          [SchoolController::class, 'updateItem'], 'perm:masters.manage');
$router->delete('/school-items/{id}',      [SchoolController::class, 'unlinkItem'], 'perm:masters.manage');
$router->get('/size-charts',               [SchoolController::class, 'sizeCharts'], 'perm:masters.view|sales.view|production.view');
$router->post('/size-charts',              [SchoolController::class, 'addSize'],    'perm:masters.manage');
$router->post('/size-charts/{id}/retire',  [SchoolController::class, 'retireSize'], 'perm:masters.manage');

// MD-03 Contacts — one party record, shown as Sales → Customers and Purchase → Vendors
$router->get('/parties',          [PartyController::class, 'index'],   'perm:masters.view|contacts.manage|accounts.view');
$router->get('/parties/search',   [PartyController::class, 'search'],  'auth');
$router->get('/parties/{id}',     [PartyController::class, 'show'],    'perm:masters.view|contacts.manage|accounts.view');
$router->post('/parties',         [PartyController::class, 'store'],   'perm:contacts.manage|masters.manage');
$router->put('/parties/{id}',     [PartyController::class, 'update'],  'perm:contacts.manage|masters.manage');
$router->delete('/parties/{id}',  [PartyController::class, 'destroy'], 'perm:masters.manage');

// MD-04 Locations (Inventory → Locations)
$router->get('/locations',             [LocationController::class, 'index'],       'perm:masters.view|users.manage');
$router->get('/locations/{id}',        [LocationController::class, 'show'],        'perm:masters.view|users.manage');
$router->post('/locations',            [LocationController::class, 'store'],       'perm:masters.manage');
$router->put('/locations/{id}',        [LocationController::class, 'update'],      'perm:masters.manage');
$router->put('/locations/{id}/staff',  [LocationController::class, 'assignStaff'], 'perm:users.manage');

// MD-05 Price Rules (Sales → Price Rules)
$router->get('/price-rules',              [PriceRuleController::class, 'index'],       'perm:prices.view|prices.manage');
$router->get('/price-rules/preview',      [PriceRuleController::class, 'preview'],     'perm:prices.view|prices.manage|sales.view|pos.use');
$router->post('/price-rules',             [PriceRuleController::class, 'store'],       'perm:prices.manage');
$router->post('/price-rules/bulk-preview',[PriceRuleController::class, 'bulkPreview'], 'perm:prices.manage');
$router->post('/price-rules/bulk',        [PriceRuleController::class, 'bulk'],        'perm:prices.manage');
$router->post('/price-rules/clone-list',  [PriceRuleController::class, 'cloneList'],   'perm:prices.manage');
$router->get('/price-rules/{id}/history', [PriceRuleController::class, 'history'],     'perm:prices.view|prices.manage');
$router->post('/price-rules/{id}/clone',  [PriceRuleController::class, 'cloneRule'],   'perm:prices.manage');
$router->get('/price-rules/{id}',         [PriceRuleController::class, 'show'],        'perm:prices.view|prices.manage');
$router->put('/price-rules/{id}',         [PriceRuleController::class, 'update'],      'perm:prices.manage');
