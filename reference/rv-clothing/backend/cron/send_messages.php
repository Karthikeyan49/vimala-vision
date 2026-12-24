<?php
declare(strict_types=1);

/**
 * Outbox sender for WhatsApp and SMS messages (ST-03).
 *
 * Drains up to 50 queued (or retryable failed, attempts < 3) messages per run.
 *
 * Crontab line (run every minute as the web/app user):
 *   * * * * * /usr/bin/php /home/karthikeyan/vscode/rv-clothing-/backend/cron/send_messages.php >> /var/log/rv-messages.log 2>&1
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit(1);
}

define('ROOT_PATH', dirname(__DIR__));

require_once ROOT_PATH . '/config/app.php';
require_once ROOT_PATH . '/core/MbPolyfill.php';
require_once ROOT_PATH . '/core/Response.php';
require_once ROOT_PATH . '/core/AppException.php';
require_once ROOT_PATH . '/config/database.php';
require_once ROOT_PATH . '/core/Database.php';

spl_autoload_register(function (string $class): void {
    if (!preg_match('/^[A-Za-z0-9_]+$/', $class)) return;
    foreach (['helpers', 'middleware', 'services', 'models', 'controllers'] as $dir) {
        $file = ROOT_PATH . '/' . $dir . '/' . $class . '.php';
        if (is_file($file)) {
            require_once $file;
            return;
        }
    }
});

$result = HealthController::runJob('message_sender', 'scheduler');
if (($result['sent'] ?? 0) > 0 || ($result['failed'] ?? 0) > 0) {
    fwrite(STDOUT, sprintf("[%s] sent=%d failed=%d\n", date('Y-m-d H:i:s'), $result['sent'], $result['failed']));
}
