<?php
declare(strict_types=1);

/**
 * A save is done once, however many times it is sent (checklist 3.3 and 3.4,
 * migration 206).
 *
 * The app puts a fresh `Idempotency-Key` on every save and sends the SAME key
 * again when it retries after a dropped connection or a "busy, try again".
 * The first request with a key claims it and runs; its answer is kept for a
 * day. A later request with that key gets the kept answer back without running
 * again, so a retry after "the save worked but the answer was lost" does not
 * book the payment twice. A copy that arrives while the first is still running
 * is told to wait (503 + Retry-After), and by its retry the answer is there.
 *
 * Answers of 500 and above are not kept: nothing was saved (the transaction
 * rolled back), so a retry must really run again. Neither are 401 and 429,
 * which depend on the moment rather than on the request.
 *
 * Keys are per login (the token's `sub`) and are checked against the method
 * and path, so a key can only ever replay the answer to its own request.
 */
final class RequestKeys
{
    private const METHODS     = ['POST', 'PUT', 'PATCH', 'DELETE'];
    private const NOT_KEPT    = [401, 408, 429];
    private const KEEP_HOURS  = 24;

    private static ?int $claimedId = null;

    public static function begin(string $method, string $path, ?string $bearer): void
    {
        $key = trim((string) ($_SERVER['HTTP_IDEMPOTENCY_KEY'] ?? ''));
        if ($key === '' || !in_array($method, self::METHODS, true) || str_starts_with($path, '/auth/')) {
            return;
        }
        if (!preg_match('/^[A-Za-z0-9-]{16,64}$/', $key)) {
            Response::error('Idempotency-Key must be 16 to 64 letters, digits or dashes.', 400);
        }

        $payload = $bearer !== null ? JWT::decode($bearer) : null;
        $userId  = (int) ($payload['sub'] ?? 0);
        $path    = mb_substr($path, 0, 255);

        try {
            $claimed = Database::execute(
                'INSERT IGNORE INTO request_keys (user_id, request_key, method, path, created_at)
                 VALUES (?, ?, ?, ?, NOW())',
                [$userId, $key, $method, $path]
            ) === 1;
        } catch (\PDOException $e) {
            // Migration 206 not applied yet: behave as before rather than fail.
            if (($e->errorInfo[1] ?? 0) === 1146) {
                return;
            }
            throw $e;
        }

        if ($claimed) {
            self::$claimedId = (int) Database::getInstance()->lastInsertId();
            ApiOutput::onFinish([self::class, 'keep']);
            if (random_int(1, 200) === 1) {
                Database::execute(
                    'DELETE FROM request_keys WHERE created_at < NOW() - INTERVAL ' . self::KEEP_HOURS . ' HOUR LIMIT 2000'
                );
            }
            return;
        }

        $row = Database::fetch(
            'SELECT id, method, path, status_code, response_body,
                    created_at < NOW() - INTERVAL 2 MINUTE AS abandoned
               FROM request_keys WHERE user_id = ? AND request_key = ? LIMIT 1',
            [$userId, $key]
        );
        // A claim whose request died without an answer (process killed, time
        // limit) would otherwise hold the key for a day. Release it; the
        // nothing-saved case is the one a killed request leaves behind, because
        // its transaction never committed.
        if ($row !== null && $row['status_code'] === null && (int) $row['abandoned'] === 1) {
            Database::execute('DELETE FROM request_keys WHERE id = ? AND status_code IS NULL', [(int) $row['id']]);
            $row = null;
        }
        if ($row === null) {
            // Claimed and released (it failed) between our insert and this read.
            header('Retry-After: 1');
            Response::error('The system is busy. Please try again in a moment.', 503);
        }
        if ($row['method'] !== $method || $row['path'] !== $path) {
            Response::error('This request key was already used for a different request.', 422);
        }
        if ($row['status_code'] === null) {
            header('Retry-After: 2');
            Response::error('This save is still being processed. Please wait a moment.', 503);
        }

        // This runs before the router's own checks. A replay hands back a kept
        // answer, so the sign-in it is sent with must still be good: a token
        // from a device that has since signed out gets 401, not the answer.
        if ($userId !== 0) {
            AuthMiddleware::handle(new Request());
        }

        header('Idempotent-Replayed: true');
        http_response_code((int) $row['status_code']);
        echo (string) $row['response_body'];
        exit;
    }

    /** ApiOutput finisher: keep the answer, or release the key so a retry runs. */
    public static function keep(string $body, int $status): void
    {
        if (self::$claimedId === null) {
            return;
        }
        // The request is over. A transaction still open here (an error answered
        // from inside one) is rolled back when the connection closes anyway,
        // and would take this bookkeeping write down with it.
        $pdo = Database::getInstance();
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        if ($status >= 500 || in_array($status, self::NOT_KEPT, true)) {
            Database::execute('DELETE FROM request_keys WHERE id = ?', [self::$claimedId]);
            return;
        }
        Database::execute(
            'UPDATE request_keys SET status_code = ?, response_body = ? WHERE id = ?',
            [$status, $body, self::$claimedId]
        );
    }
}
