<?php
declare(strict_types=1);

class RateLimitMiddleware
{
    private const CLEANUP_PROBABILITY = 100; // probabilistic global cleanup 1/100 requests
    private const OTP_MAX = 5;
    private const OTP_WINDOW = 900;

    /**
     * General rate limiter: 100 req / 60 s per IP.
     */
    public static function handle(): void
    {
        self::check(
            self::clientIp(),
            'general',
            RATE_LIMIT_REQUESTS,
            RATE_LIMIT_WINDOW
        );
    }

    /**
     * Strict limiter for auth/login: RATE_LIMIT_LOGIN_MAX FAILED attempts per
     * window per IP.
     *
     * Only failures count (see loginFailed()). Counting every attempt blocked
     * an office, not an attacker: the whole staff signs in from one shared
     * connection each morning, so the eleventh colleague to sign in within
     * fifteen minutes was told "Too many requests" with the right password.
     */
    public static function loginLimit(): void
    {
        self::check(
            self::clientIp(),
            'login',
            RATE_LIMIT_LOGIN_MAX,
            RATE_LIMIT_LOGIN_WINDOW,
            false
        );
    }

    /** Count one failed sign-in against this IP. */
    public static function loginFailed(): void
    {
        Database::execute(
            'INSERT INTO rate_limits (ip, bucket, created_at) VALUES (?, ?, NOW())',
            [self::clientIp(), 'login']
        );
    }

    /**
     * OTP limiter: 5 attempts / 15 min per IP and per submitted identifier.
     *
     * The identifier is normalized and hashed before storage so rotating IPs
     * cannot bypass the account-level limit without putting email addresses or
     * phone numbers into the rate-limit table.
     */
    public static function otpLimit(Request $request): void
    {
        self::check(self::clientIp(), 'otp', self::OTP_MAX, self::OTP_WINDOW);

        if ($request->input('identifier') !== null) {
            $identifier = strtolower(trim((string) $request->input('identifier')));
        } elseif ($request->input('phone') !== null) {
            // Match forgotPassword's canonical form so spaces cannot create new keys.
            $identifier = preg_replace('/\D/', '', (string) $request->input('phone')) ?? '';
        } else {
            $identifier = strtolower(trim((string) $request->input('email', '')));
        }

        if ($identifier !== '') {
            // Fits the existing VARCHAR(45) key column while keeping raw PII out.
            $identifierKey = 'id:' . substr(hash('sha256', $identifier), 0, 40);
            self::check($identifierKey, 'otp', self::OTP_MAX, self::OTP_WINDOW);
        }
    }

    /** `$record` false: only refuse when over the limit, the caller decides what counts. */
    private static function check(string $ip, string $bucket, int $max, int $window, bool $record = true): void
    {
        // rate_limits.created_at is DATETIME, so bind a DATETIME rather than a
        // Unix integer; strict MySQL otherwise rejects the limiter's own writes.
        $windowStart = date('Y-m-d H:i:s', time() - $window);

        // Probabilistic global cleanup — no cron needed on shared hosting
        if (random_int(1, self::CLEANUP_PROBABILITY) === 1) {
            Database::execute('DELETE FROM rate_limits WHERE created_at < ?', [$windowStart]);
        }

        // Clean this IP + bucket
        Database::execute(
            'DELETE FROM rate_limits WHERE ip = ? AND bucket = ? AND created_at < ?',
            [$ip, $bucket, $windowStart]
        );

        $count = Database::count(
            'SELECT COUNT(*) AS cnt FROM rate_limits WHERE ip = ? AND bucket = ? AND created_at >= ?',
            [$ip, $bucket, $windowStart]
        );

        if ($count >= $max) {
            header('Retry-After: ' . $window);
            header('X-RateLimit-Limit: ' . $max);
            header('X-RateLimit-Remaining: 0');
            header('X-RateLimit-Reset: ' . (time() + $window));
            Response::error('Too many requests. Please slow down.', 429);
        }

        if (!$record) return;

        Database::execute(
            'INSERT INTO rate_limits (ip, bucket, created_at) VALUES (?, ?, NOW())',
            [$ip, $bucket]
        );

        $remaining = $max - $count - 1;
        header('X-RateLimit-Limit: ' . $max);
        header('X-RateLimit-Remaining: ' . max(0, $remaining));
        header('X-RateLimit-Reset: ' . (time() + $window));
    }

    private static function clientIp(): string
    {
        return Request::resolveClientIp();
    }
}
