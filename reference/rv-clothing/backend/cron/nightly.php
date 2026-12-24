<?php
declare(strict_types=1);

/**
 * The nightly jobs (developer brief v2 S4): reservations past `reservation_expiry_days` go back to free stock and
 * the freed stock goes to the waiting orders by priority. Logged in reservation_log.
 *
 * Crontab line (once a night as the web/app user):
 *   15 1 * * * /usr/bin/php /path/to/backend/cron/nightly.php >> /var/log/rv-nightly.log 2>&1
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

$result = HealthController::runJob('nightly', 'scheduler');
ChecklistController::ensureRuns();
$expiredQuotes = QuotationController::sweepExpired(null);
$spawnedTasks = TaskController::spawnRecurring();
fwrite(STDOUT, sprintf("[%s] reservations released=%d expense drafts=%d daily alerts=%d quotes expired=%d recurring tasks=%d\n",
    date('Y-m-d H:i:s'), $result['reservations_released'], $result['expense_drafts'], $result['daily_alerts'], $expiredQuotes, $spawnedTasks));
