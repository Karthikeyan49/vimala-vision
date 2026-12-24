<?php
declare(strict_types=1);

/**
 * Duplicate-submit protection for finalize operations (§28): confirm booking,
 * confirm outward/inward, record payment, generate bill, confirm delivery,
 * goods receipt.
 *
 * The browser sends an `Idempotency-Key` header (one fresh UUID per confirm
 * action, reused on retry). The first request with a key runs; a repeat of the
 * SAME request gets the first response replayed; a repeat while the first is
 * still running gets 409; the same key with a DIFFERENT body is refused.
 *
 * The business work and the "completed" marker commit in ONE transaction, so a
 * crash can never leave a completed marker without the work, or the reverse.
 * Without a header the operation simply runs — row locks and state checks in
 * the operation itself still stop a garment moving twice.
 */
final class Idempotency
{
    /**
     * @param callable():array{0:mixed,1?:string,2?:int} $work returns [data, message, httpStatus]
     */
    public static function run(Request $request, string $endpoint, callable $work, bool $required = false): never
    {
        $key    = trim((string)($request->header('Idempotency-Key') ?? ''));
        $userId = (int)($request->user['user_id'] ?? 0);

        // Operations with no natural unique key (an auto-numbered booking, a
        // payment) MUST carry one — a double submit would otherwise write twice.
        if ($required && $key === '') {
            Response::error('Missing Idempotency-Key header', 400, null, 'bad_request');
        }

        if ($key === '' || $userId === 0) {
            [$data, $message, $status] = self::normalize(Database::transaction($work));
            Response::success($data, $message, $status);
        }

        if (!preg_match('/^[A-Za-z0-9_\-]{8,64}$/', $key)) {
            Response::error('Invalid Idempotency-Key header', 400);
        }

        $hash = hash('sha256', $endpoint . '|' . json_encode($request->body()) . '|' . json_encode($request->params));

        if (random_int(1, 200) === 1) {
            Database::execute('DELETE FROM idempotency_keys WHERE created_at < DATE_SUB(NOW(), INTERVAL 2 DAY)');
        }
        // A request that died after claiming (fatal error, killed worker) must
        // not lock its key for two days: a 'processing' claim older than two
        // minutes is abandoned and may be taken over.
        Database::execute(
            "DELETE FROM idempotency_keys WHERE user_id = ? AND idem_key = ? AND status = 'processing'
               AND created_at < DATE_SUB(NOW(), INTERVAL 2 MINUTE)",
            [$userId, $key]
        );

        // Claim the key OUTSIDE the business transaction so a concurrent
        // duplicate sees it immediately.
        $claimed = Database::execute(
            'INSERT IGNORE INTO idempotency_keys (user_id, idem_key, endpoint, request_hash, status) VALUES (?, ?, ?, ?, ?)',
            [$userId, $key, $endpoint, $hash, 'processing']
        ) === 1;

        if (!$claimed) {
            $row = Database::fetch(
                'SELECT request_hash, status, response_code, response_body FROM idempotency_keys WHERE user_id = ? AND idem_key = ?',
                [$userId, $key]
            );
            if (!$row) {
                Response::error('Please retry the request', 409, null, 'conflict');
            }
            if (!hash_equals((string)$row['request_hash'], $hash)) {
                Response::error('This request key was already used for a different request', 422, null, 'idempotency_key_reused');
            }
            if ($row['status'] !== 'completed') {
                Response::error('This request is already being processed', 409, null, 'request_in_progress');
            }
            http_response_code((int)$row['response_code']);
            header('Idempotent-Replayed: true');
            echo $row['response_body'];
            exit;
        }

        try {
            $body = Database::transaction(function () use ($work, $userId, $key) {
                [$data, $message, $status] = self::normalize($work());
                $json = json_encode(['success' => true, 'message' => $message, 'data' => $data], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                Database::execute(
                    'UPDATE idempotency_keys SET status = ?, response_code = ?, response_body = ? WHERE user_id = ? AND idem_key = ?',
                    ['completed', $status, $json, $userId, $key]
                );
                return [$status, $json];
            });
        } catch (Throwable $e) {
            // Release the key so the user can correct the problem and retry.
            Database::execute('DELETE FROM idempotency_keys WHERE user_id = ? AND idem_key = ? AND status = ?', [$userId, $key, 'processing']);
            throw $e;
        }

        http_response_code($body[0]);
        echo $body[1];
        exit;
    }

    private static function normalize(mixed $result): array
    {
        $result = is_array($result) ? $result : [$result];
        return [$result[0] ?? null, (string)($result[1] ?? 'Success'), (int)($result[2] ?? 200)];
    }
}
