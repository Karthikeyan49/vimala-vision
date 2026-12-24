<?php
declare(strict_types=1);

// DB credentials come from the deployment-root .env (see .env.example).
foreach (['DB_HOST', 'DB_NAME', 'DB_USER'] as $_required) {
    if ((string)env_value($_required, '') === '') {
        error_log('[Config] Missing ' . $_required);
        http_response_code(500);
        header('Content-Type: application/json; charset=UTF-8');
        echo json_encode(['success' => false, 'message' => 'Server misconfiguration', 'code' => 'server_error']);
        exit;
    }
}
unset($_required);

define('DB_HOST',    (string)env_value('DB_HOST'));
define('DB_PORT',    (int)env_value('DB_PORT', '3306'));
define('DB_NAME',    (string)env_value('DB_NAME'));
define('DB_USER',    (string)env_value('DB_USER'));
define('DB_PASS',    (string)env_value('DB_PASS', ''));
define('DB_CHARSET', (string)env_value('DB_CHARSET', 'utf8mb4'));
