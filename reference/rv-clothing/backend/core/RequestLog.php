<?php
declare(strict_types=1);

/**
 * Per-request correlation id and structured (one JSON object per line) log
 * events — Standards §15.2, §15.4, §15.5.
 *
 *   X-Request-Id    returned on every response; a 500 message quotes it, so
 *                   staff can report "ref 3f9c…" and the log line is findable.
 *   api.error       unhandled exception: class, message, file:line.
 *   api.slow        any request slower than SLOW_REQUEST_MS (default 1000).
 *   api.5xx         any response with status >= 500.
 *
 * Deliberately logged: method, path WITHOUT the query string (searches carry
 * mobile numbers), status, duration, user id. Never logged: tokens, request
 * bodies, passwords, customer data.
 */
final class RequestLog
{
    private static ?string $id = null;
    private static float $start = 0.0;
    public static ?int $userId = null;

    public static function begin(): void
    {
        self::$start = microtime(true);
        $incoming = (string)($_SERVER['HTTP_X_REQUEST_ID'] ?? '');
        // Accept a proxy-supplied id only if it is short and plain; otherwise mint one.
        self::$id = preg_match('/^[A-Za-z0-9._-]{8,64}$/', $incoming) ? $incoming : bin2hex(random_bytes(8));
        header('X-Request-Id: ' . self::$id);
        register_shutdown_function([self::class, 'finish']);
    }

    public static function id(): string
    {
        return self::$id ?? '-';
    }

    public static function event(string $event, array $fields = []): void
    {
        $line = ['ts' => date('c'), 'event' => $event, 'request_id' => self::id(),
                 'method' => $_SERVER['REQUEST_METHOD'] ?? 'CLI',
                 'path' => strtok((string)($_SERVER['REQUEST_URI'] ?? ''), '?') ?: '',
                 'user_id' => self::$userId] + $fields;
        error_log(json_encode($line, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PARTIAL_OUTPUT_ON_ERROR));
    }

    public static function finish(): void
    {
        $status = http_response_code() ?: 200;
        $ms = (int)round((microtime(true) - self::$start) * 1000);
        $slow = (int)(env_value('SLOW_REQUEST_MS', '1000') ?? 1000);
        if ($status >= 500) {
            self::event('api.5xx', ['status' => $status, 'duration_ms' => $ms]);
        } elseif ($slow > 0 && $ms >= $slow) {
            self::event('api.slow', ['status' => $status, 'duration_ms' => $ms]);
        }
    }
}
