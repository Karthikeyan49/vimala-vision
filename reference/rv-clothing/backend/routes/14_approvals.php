<?php
/** @var Router $router */

// ST-08 Approvals inbox — the only place these routes are registered. The guards list every permission that can
// decide one of the kinds in Approvals::KINDS, plus the people who ask (they see what they asked for).
$_decide = array_values(array_unique(array_column(Approvals::KINDS, 1)));
$_view = implode('|', array_unique(array_merge(['refunds.request', 'purchase.manage', 'purchase.requisition', 'stock.count', 'stock.adjust', 'stock.transfer', 'sales.manage', 'expenses.record', 'leave.request', 'production.approve', 'settlements.approve'], $_decide)));
$_decide = implode('|', $_decide);

$router->get('/approvals',               [ApprovalController::class, 'index'],   'perm:' . $_view);
$router->get('/approvals/elsewhere',     [ApprovalController::class, 'elsewhere'], 'perm:' . $_view . '|payments.record');
$router->get('/approvals/{id}',          [ApprovalController::class, 'show'],    'perm:' . $_view);
$router->post('/approvals/{id}/approve', [ApprovalController::class, 'approve'], 'perm:' . $_decide);
$router->post('/approvals/{id}/reject',  [ApprovalController::class, 'reject'],  'perm:' . $_decide);
unset($_decide, $_view);
