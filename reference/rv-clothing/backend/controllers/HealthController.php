<?php
declare(strict_types=1);

/**
 * GET /health — liveness/readiness for uptime monitoring (Standards §15.3).
 * Public, cheap, and says nothing an attacker can use: no versions, paths,
 * hostnames or error text — only ok/fail per dependency.
 */
class HealthController
{
    private const JOBS = [
        'message_sender' => ['Message sender', 3 * 60],
        'nightly' => ['Nightly operations', 26 * 60 * 60],
    ];

    public function show(Request $request): void
    {
        $db = 'ok';
        $pending = null;
        try {
            Database::value('SELECT 1');
            $files = glob(dirname(ROOT_PATH) . '/database/[0-9][0-9][0-9]_*.sql') ?: [];
            $applied = (int)Database::value('SELECT COUNT(*) FROM schema_migrations');
            $pending = max(0, count($files) - $applied);
        } catch (Throwable $e) {
            error_log('[Health] DB check failed: ' . $e->getMessage());
            $db = 'fail';
        }
        $storage = is_dir(STORAGE_PATH) && is_writable(STORAGE_PATH) ? 'ok' : 'fail';
        $ok = $db === 'ok' && $storage === 'ok' && $pending === 0;

        http_response_code($ok ? 200 : 503);
        echo json_encode([
            'success' => $ok,
            'status'  => $ok ? 'ok' : 'degraded',
            'checks'  => ['database' => $db, 'storage' => $storage, 'migrations' => $pending === 0 ? 'ok' : ($pending === null ? 'unknown' : 'pending')],
            'time'    => date('c'),
        ]);
        exit;
    }

    public function jobs(Request $request): void
    {
        $receipts = [];
        foreach (Database::fetchAll('SELECT * FROM system_job_receipts') as $row) {
            $source = $row['source'];
            $job = $row['job'];
            unset($row['source'], $row['job']);
            $row['elapsed_ms'] = $row['elapsed_ms'] === null ? null : (int)$row['elapsed_ms'];
            $receipts[$job][$source] = $row;
        }
        $jobs = [];
        foreach (self::JOBS as $key => [$label, $interval]) {
            $scheduled = $receipts[$key]['scheduler'] ?? null;
            $success = $scheduled['last_success_at'] ?? null;
            $jobs[] = [
                'key' => $key,
                'label' => $label,
                'scheduler' => $scheduled,
                'manual' => $receipts[$key]['manual'] ?? null,
                'missed' => $success === null || time() - strtotime($success) > $interval,
            ];
        }
        Response::success([
            'jobs' => $jobs,
            'queue' => self::queueHealth(),
            'daily_alerts' => Notify::dailyOperationsAlerts($request->user),
            'can_run_nightly' => Scope::locations($request->user) === null,
        ]);
    }

    public function runNightly(Request $request): void
    {
        if (Scope::locations($request->user) !== null) {
            throw AppException::forbidden('Running nightly operations requires access to all locations.');
        }
        $summary = self::runJob('nightly', 'manual', 20, $request);
        Audit::log($request, 'nightly_operations_run', 'system_job_receipts', null, null, $summary);
        Response::success($summary, 'Nightly operations completed');
    }

    /** Run the registered job and update its receipt without counting manual actions as scheduled runs. */
    public static function runJob(string $job, string $source, int $limit = 50, ?Request $request = null): array
    {
        if (!isset(self::JOBS[$job])) throw new InvalidArgumentException('Unknown scheduled job');
        $lock = 'rv_job_' . substr(hash('sha256', DB_NAME . ':' . $job), 0, 48);
        if ((int)Database::value('SELECT GET_LOCK(?, 0)', [$lock]) !== 1) {
            throw AppException::conflict('This job is already running.');
        }
        try {
            $start = hrtime(true);
            Database::execute(
                'INSERT INTO system_job_receipts (job, source, last_started_at) VALUES (?, ?, NOW())
                 ON DUPLICATE KEY UPDATE last_started_at = NOW(), last_finished_at = NULL, elapsed_ms = NULL, last_error = NULL', [$job, $source]
            );
            try {
                $summary = match ($job) {
                    'message_sender' => Messenger::flush($limit) + ['queue' => self::queueHealth()],
                    'nightly' => [
                        'reservations_released' => count(Database::transaction(fn() => OrderFlow::releaseExpired($request))),
                        'expense_drafts' => count(ExpenseController::generateScheduledDrafts()),
                        'daily_alerts' => Notify::registerDailyOperationsAlerts(),
                        'location_points_deleted' => FieldController::pruneLocationPoints(30),
                    ],
                };
            } catch (Throwable $e) {
                Database::execute(
                    "UPDATE system_job_receipts SET last_finished_at = NOW(), elapsed_ms = ?, last_error = 'Job failed. Check the server job log.'
                      WHERE job = ? AND source = ?",
                    [(int)((hrtime(true) - $start) / 1000000), $job, $source]
                );
                throw $e;
            }
            Database::execute(
                'UPDATE system_job_receipts SET last_finished_at = NOW(), last_success_at = NOW(), elapsed_ms = ?, summary = ?
                  WHERE job = ? AND source = ?',
                [(int)((hrtime(true) - $start) / 1000000), json_encode($summary, JSON_THROW_ON_ERROR), $job, $source]
            );
            return $summary;
        } finally {
            Database::value('SELECT RELEASE_LOCK(?)', [$lock]);
        }
    }

    private static function queueHealth(): array
    {
        $row = Database::fetch(
            "SELECT COUNT(*) AS pending, TIMESTAMPDIFF(SECOND, MIN(created_at), NOW()) AS oldest_seconds
               FROM message_outbox WHERE status IN ('queued','sending') OR (status = 'failed' AND attempts < ?)",
            [Messenger::MAX_ATTEMPTS]
        );
        return ['pending' => (int)$row['pending'], 'oldest_seconds' => $row['oldest_seconds'] === null ? null : (int)$row['oldest_seconds']];
    }
}
