<?php
/** @var Router $router */

// School production planning (docs/SCHOOL-PRODUCTION-PLAN.md, database/023_school_production.sql)

// Patterns: school, garment, class groups, boys / girls, sizes, size groups, consumption
$router->get('/patterns',                [PatternController::class, 'index'],  'perm:production.view|cutting.view|production.plan');
$router->get('/patterns/{id}',           [PatternController::class, 'show'],   'perm:production.view|cutting.view|production.plan');
$router->post('/patterns',               [PatternController::class, 'store'],  'perm:production.manage|cutting.manage');
$router->put('/patterns/{id}',           [PatternController::class, 'update'],    'perm:production.manage|cutting.manage');
$router->post('/patterns/{id}/duplicate',[PatternController::class, 'duplicate'], 'perm:production.manage|cutting.manage');

// Student strength (class × boys / girls per season) and last seasons' sales imported from before this system
$router->get('/school-strength',         [SchoolStrengthController::class, 'show'],          'perm:schools.view|production.plan');
$router->put('/school-strength',         [SchoolStrengthController::class, 'save'],          'perm:schools.manage|production.plan');
$router->get('/sales-history',           [SchoolStrengthController::class, 'history'],       'perm:schools.view|production.plan');
$router->delete('/sales-history',        [SchoolStrengthController::class, 'deleteHistory'], 'perm:data.import');

// Planning formulas (Settings): the business's own; tested with sample figures before use
$router->get('/planning-formulas',       [PlanningFormulaController::class, 'index'],  'perm:production.plan|production.approve|settings.manage');
$router->post('/planning-formulas/test', [PlanningFormulaController::class, 'test'],   'perm:production.plan|production.approve|settings.manage');
$router->get('/planning-formulas/{id}',   [PlanningFormulaController::class, 'show'],   'perm:production.plan|production.approve|settings.manage');
$router->post('/planning-formulas',      [PlanningFormulaController::class, 'store'],  'perm:production.approve|settings.manage');
$router->put('/planning-formulas/{id}',  [PlanningFormulaController::class, 'update'], 'perm:production.approve|settings.manage');

// School Job Cards: quota → approval → finished stock → fabric → purchase → release in stages → complete
$router->get('/production-plans',                         [ProductionPlanController::class, 'index'],         'perm:production.view|production.plan');
$router->get('/production-plans/readiness',               [ProductionPlanController::class, 'readiness'],     'perm:production.view|production.plan');
$router->get('/production-plans/agreements',              [ProductionPlanController::class, 'agreements'],    'perm:production.view|production.plan');
$router->post('/production-plans/preview',                [ProductionPlanController::class, 'preview'],       'perm:production.view|production.plan');
$router->get('/production-plans/{id}',                    [ProductionPlanController::class, 'show'],          'perm:production.view|production.plan');
$router->post('/production-plans',                        [ProductionPlanController::class, 'store'],      'perm:production.plan');
$router->put('/production-plans/{id}',                    [ProductionPlanController::class, 'update'],     'perm:production.plan');
$router->put('/production-plans/{id}/lines',              [ProductionPlanController::class, 'adjust'],     'perm:production.plan');
$router->put('/production-plans/{id}/fabrics',            [ProductionPlanController::class, 'fabrics'],    'perm:production.plan|purchase.manage');
$router->post('/production-plans/{id}/calculate',         [ProductionPlanController::class, 'calculate'],  'perm:production.plan');
$router->post('/production-plans/{id}/submit',            [ProductionPlanController::class, 'submit'],     'perm:production.plan');
$router->post('/production-plans/{id}/revise',            [ProductionPlanController::class, 'revise'],     'perm:production.plan');
$router->post('/production-plans/{id}/recheck',           [ProductionPlanController::class, 'recheck'],    'perm:production.plan');
$router->post('/production-plans/{id}/purchase',          [ProductionPlanController::class, 'purchase'],      'perm:purchase.manage');
$router->post('/production-plans/{id}/purchase-trims',    [ProductionPlanController::class, 'purchaseTrims'], 'perm:purchase.manage');
$router->post('/production-plans/{id}/purchase-items',    [ProductionPlanController::class, 'purchaseItems'], 'perm:purchase.manage');
$router->post('/production-plans/{id}/link-po',           [ProductionPlanController::class, 'linkPo'],        'perm:production.plan|purchase.manage');
$router->get('/production-plans/{id}/release-suggestion', [ProductionPlanController::class, 'suggestion'], 'perm:production.manage');
$router->post('/production-plans/{id}/release',           [ProductionPlanController::class, 'release'],    'perm:production.manage');
$router->post('/production-plans/{id}/close',             [ProductionPlanController::class, 'close'],      'perm:production.plan');
$router->post('/production-plans/{id}/cancel',            [ProductionPlanController::class, 'cancel'],     'perm:production.plan');
