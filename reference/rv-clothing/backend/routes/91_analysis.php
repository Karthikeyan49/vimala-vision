<?php
/** @var Router $router */

// Phase 6 — Combined analysis: expense work/person ref picker & any analysis routes.
$router->get('/expense-refs', [ExpenseController::class, 'refs'], 'perm:expenses.record|accounts.view');
