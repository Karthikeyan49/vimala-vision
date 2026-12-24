<?php
/** @var Router $router */

$router->get('/health', [HealthController::class, 'show']);

// DB-01 Dashboard
$router->get('/dashboard', [DashboardController::class, 'show'], 'perm:dashboard.view');
