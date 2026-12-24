<?php
declare(strict_types=1);

date_default_timezone_set('Asia/Kolkata');

/**
 * Ticket escalation sweep — run every 5 minutes.
 *
 * WHY THIS FILE EXISTS. The escalation rule is "a job the technician has not
 * accepted within T1 reaches L2, and one L2 has not resolved within T2 reaches
 * L3". Until now the ONLY thing that ran that sweep was a "Check escalations"
 * button on the Tickets page — so a ticket escalated when somebody happened to
 * open that page and click, and otherwise sat unescalated indefinitely. An SLA
 * counted in minutes cannot depend on a human remembering to press a button.
 *
 * Shares Mptv::escalationSweep() with the button, so the two can never drift.
 *
 * CLI:   php api/cron/escalate_tickets.php
 * HTTP:  /api/cron/escalate_tickets.php?key=<CRON_KEY>   (key required)
 */

define('ROOT_PATH', dirname(__DIR__));

$LOG_FILE = __DIR__ . '/cron.log';

function esc_log(string $msg, string $logFile): void
{
    @file_put_contents($logFile, '[' . date('Y-m-d H:i:s') . '] escalate: ' . $msg . PHP_EOL, FILE_APPEND);
}

try {
    require_once ROOT_PATH . '/config/app.php';
    require_once ROOT_PATH . '/core/Response.php';
    require_once ROOT_PATH . '/config/database.php';
    require_once ROOT_PATH . '/core/AppException.php';
    // tenancy.php defines TENANCY_ENABLED, and TenantContext is what
    // Database::tenantId() reaches for when it is on. Without them the constant
    // is simply undefined, tenantId() skips its single-tenant shortcut and calls
    // a class that was never loaded — "Class TenantContext not found", which is
    // what this job did on its first real run.
    require_once ROOT_PATH . '/config/tenancy.php';
    require_once ROOT_PATH . '/core/TenantContext.php';
    require_once ROOT_PATH . '/core/TenantScope.php';
    require_once ROOT_PATH . '/core/Database.php';
    require_once ROOT_PATH . '/helpers/Mptv.php';
} catch (Throwable $e) {
    esc_log('BOOTSTRAP FAILED: ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine(), $LOG_FILE);
    if (PHP_SAPI !== 'cli') { http_response_code(500); echo json_encode(['success' => false, 'message' => 'Bootstrap failed']); }
    else { fwrite(STDERR, '[cron] escalate bootstrap failed: ' . $e->getMessage() . PHP_EOL); }
    exit(1);
}

$isCli = (PHP_SAPI === 'cli');

// Same key guard the other cron entry points use: this endpoint mutates ticket
// state, so over HTTP it must never be callable without the shared secret.
if (!$isCli) {
    header('Content-Type: application/json; charset=UTF-8');
    $expectedKey = '';
    $envPath = dirname(__DIR__, 2) . '/.env';
    if (file_exists($envPath)) {
        foreach (file($envPath, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $line) {
            if (str_starts_with(trim($line), '#') || !str_contains($line, '=')) continue;
            [$k, $v] = array_map('trim', explode('=', $line, 2));
            if ($k === 'CRON_KEY') { $expectedKey = $v; break; }
        }
    }
    $providedKey = $_GET['key'] ?? $_SERVER['HTTP_X_CRON_KEY'] ?? '';
    if ($expectedKey === '' || !hash_equals($expectedKey, (string)$providedKey)) {
        esc_log('HTTP forbidden — key mismatch', $LOG_FILE);
        http_response_code(403);
        echo json_encode(['success' => false, 'message' => 'Forbidden']);
        exit;
    }
}

try {
    // Read the tenants out of the data rather than a tenants table: this stays
    // correct whether TENANCY_ENABLED is on or off, and a tenant with no tickets
    // has nothing to escalate anyway.
    $tenants = array_map(
        static fn (array $r): int => (int)$r['tenant_id'],
        Database::fetchAll('SELECT DISTINCT tenant_id FROM tickets')
    );
    if (!$tenants) { $tenants = [Database::tenantId()]; }

    $total = ['level_1' => 0, 'level_2' => 0];
    foreach ($tenants as $tenantId) {
        $r = Mptv::escalationSweep($tenantId);
        $total['level_1'] += (int)($r['level_1'] ?? 0);
        $total['level_2'] += (int)($r['level_2'] ?? 0);
    }

    // Only log when something actually moved, so cron.log stays readable at one
    // run every five minutes.
    if ($total['level_1'] || $total['level_2']) {
        esc_log('tenants=' . count($tenants) . ' raised=' . json_encode($total), $LOG_FILE);
    }

    $payload = ['success' => true, 'data' => ['tenants' => count($tenants), 'escalated' => $total], 'ranAt' => date('c')];
    echo $isCli ? '[cron] escalate_tickets: ' . json_encode($payload) . PHP_EOL : json_encode($payload);
} catch (Throwable $e) {
    esc_log('FAILED: ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine(), $LOG_FILE);
    if ($isCli) { fwrite(STDERR, '[cron] escalate failed: ' . $e->getMessage() . PHP_EOL); exit(1); }
    http_response_code(500);
    echo json_encode(['success' => false, 'message' => 'Escalation sweep failed']);
}
