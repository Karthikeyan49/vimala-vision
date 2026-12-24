<?php
/** @var Router $router */

$router->post('/auth/login',           [AuthController::class, 'login']);
$router->post('/auth/refresh',         [AuthController::class, 'refresh']);
$router->post('/auth/logout',          [AuthController::class, 'logout']);
$router->get('/auth/me',               [AuthController::class, 'me'],             'auth');
$router->post('/auth/change-password', [AuthController::class, 'changePassword'], 'auth');
