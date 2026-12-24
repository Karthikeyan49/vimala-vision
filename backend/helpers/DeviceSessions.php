<?php
declare(strict_types=1);

/**
 * Signed-in devices: at most MAX_DEVICES_PER_LOGIN per login (checklist 2.5,
 * migration 205).
 *
 * Every sign-in opens a row in `user_sessions`, and the tokens it is given
 * carry that row's id as `sid`. AuthMiddleware refuses a token whose row has
 * been ended, with the reason, so a device that was signed out from somewhere
 * else is told why on its next click instead of just landing on the login page.
 *
 * The limit is enforced under a lock on the user's row: two devices signing in
 * to the same login at the same instant queue on that lock, so the second one
 * counts the first and both cannot slip in under the limit.
 *
 * Tokens issued before this existed have no `sid`. They are let through until
 * they expire (one day for the web), and a refresh token without a session is
 * given one when it is next used, so nobody is signed out by the deploy.
 */
final class DeviceSessions
{
    /** Why a device's session ended, as shown to that device. */
    private const ENDED = [
        'logout'           => 'You signed out on this device. Sign in again to continue.',
        'other_device'     => 'This login was signed in on another device, and that device signed this one out. Sign in again to continue.',
        'password_changed' => 'The password for this login was changed, so this device was signed out. Sign in with the new password.',
        'expired'          => 'Your session has expired. Please sign in again.',
    ];

    /** Skip writing last_active_at more often than this, in seconds. */
    private const TOUCH_EVERY = 60;

    private static ?bool $available = null;

    /**
     * False until migration 205 is applied. Login, refresh and logout then
     * behave exactly as before, so the code may reach the server first.
     */
    public static function available(): bool
    {
        if (self::$available === null) {
            try {
                self::$available = Database::fetch(
                    "SELECT 1 AS ok FROM information_schema.COLUMNS
                      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'refresh_tokens' AND COLUMN_NAME = 'session_id'
                      LIMIT 1"
                ) !== null;
            } catch (\Throwable $e) {
                self::$available = false;
            }
        }
        return self::$available;
    }

    /**
     * Open a session for a device that has just given the right password.
     *
     * $signOutId is a device the person chose to sign out to make room; it is
     * honoured only if it is one of this login's own open sessions.
     *
     * @return array{ok: true, id: int}|array{ok: false, devices: list<array<string, mixed>>}
     */
    public static function open(int $userId, ?int $signOutId, Request $request, int $ttl): array
    {
        $pdo = Database::getInstance();
        $pdo->beginTransaction();
        try {
            // One sign-in per login at a time; see the class comment.
            Database::fetch('SELECT user_id FROM users WHERE user_id = ? FOR UPDATE', [$userId]);

            $open = self::openFor($userId);
            $signedOut = false;
            if ($signOutId !== null && in_array($signOutId, array_column($open, 'id'), true)) {
                self::end($signOutId, $userId, 'other_device');
                $open = array_values(array_filter($open, fn(array $s) => $s['id'] !== $signOutId));
                $signedOut = true;
            }

            if (count($open) >= MAX_DEVICES_PER_LOGIN) {
                // Still full. A device the person chose to sign out stays signed
                // out: a login can be over the limit (sessions from before it
                // existed are adopted without it), and rolling the choice back
                // would leave them picking a device forever without making room.
                $signedOut ? $pdo->commit() : $pdo->rollBack();
                return ['ok' => false, 'devices' => $open];
            }

            $id = self::insert($userId, $request, $ttl);
            $pdo->commit();
            return ['ok' => true, 'id' => $id];
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }

    /**
     * Give a refresh token from before migration 205 a session of its own. Not
     * held to the limit: the device was already signed in, and refusing it
     * here would sign people out because of the deploy rather than because of
     * anything they did. New sign-ins still count it.
     */
    public static function adopt(int $userId, Request $request, int $ttl): int
    {
        return self::insert($userId, $request, $ttl);
    }

    /**
     * Null while the session may be used, otherwise the reason it ended. Marks
     * it active, at most once a minute so a busy screen is not a write per call.
     */
    public static function check(int $sessionId, int $userId): ?string
    {
        $row = Database::fetch(
            'SELECT ended_at, end_reason, expires_at < NOW() AS lapsed,
                    last_active_at < NOW() - INTERVAL ' . self::TOUCH_EVERY . ' SECOND AS stale
               FROM user_sessions WHERE id = ? AND user_id = ? LIMIT 1',
            [$sessionId, $userId]
        );
        if ($row === null) {
            return 'expired';
        }
        if ($row['ended_at'] !== null) {
            return (string) ($row['end_reason'] ?: 'expired');
        }
        if ((int) $row['lapsed'] === 1) {
            return 'expired';
        }
        if ((int) $row['stale'] === 1) {
            Database::execute('UPDATE user_sessions SET last_active_at = NOW() WHERE id = ?', [$sessionId]);
        }
        return null;
    }

    /** A refresh moves the session's expiry forward with the new refresh token. */
    public static function extend(int $sessionId, int $ttl): void
    {
        Database::execute(
            'UPDATE user_sessions SET expires_at = DATE_ADD(NOW(), INTERVAL ? SECOND), last_active_at = NOW() WHERE id = ?',
            [$ttl, $sessionId]
        );
    }

    /** End one session and delete the refresh token it would come back with. */
    public static function end(int $sessionId, int $userId, string $reason): bool
    {
        $ended = Database::execute(
            'UPDATE user_sessions SET ended_at = NOW(), end_reason = ?
              WHERE id = ? AND user_id = ? AND ended_at IS NULL',
            [$reason, $sessionId, $userId]
        ) > 0;
        Database::execute('DELETE FROM refresh_tokens WHERE session_id = ? AND user_id = ?', [$sessionId, $userId]);
        return $ended;
    }

    /** End every session of a login, except $keepId (the device asking). */
    public static function endAll(int $userId, string $reason, ?int $keepId = null): void
    {
        if (!self::available()) {
            return;
        }
        Database::execute(
            'UPDATE user_sessions SET ended_at = NOW(), end_reason = ?
              WHERE user_id = ? AND ended_at IS NULL AND id <> ?',
            [$reason, $userId, $keepId ?? 0]
        );
        Database::execute(
            'DELETE FROM refresh_tokens WHERE user_id = ? AND (session_id IS NULL OR session_id <> ?)',
            [$userId, $keepId ?? 0]
        );
    }

    /**
     * The open sessions of a login, most recently used first.
     *
     * @return list<array{id: int, device: string, ip_address: ?string, signed_in_at: string, last_active_at: string}>
     */
    public static function openFor(int $userId): array
    {
        $rows = Database::fetchAll(
            'SELECT id, device_label, ip_address, created_at, last_active_at
               FROM user_sessions
              WHERE user_id = ? AND ended_at IS NULL AND expires_at > NOW()
              ORDER BY last_active_at DESC, id DESC',
            [$userId]
        );
        return array_map(fn(array $r) => [
            'id'             => (int) $r['id'],
            'device'         => (string) $r['device_label'],
            'ip_address'     => $r['ip_address'],
            'signed_in_at'   => (string) $r['created_at'],
            'last_active_at' => (string) $r['last_active_at'],
        ], $rows);
    }

    /** The session id a token carries, or null for a token from before 205. */
    public static function idFromToken(?string $token): ?int
    {
        if ($token === null) {
            return null;
        }
        $payload = JWT::decode($token);
        return isset($payload['sid']) ? (int) $payload['sid'] : null;
    }

    /** Refuse the request, telling the device why it was signed out. */
    public static function refuse(string $reason): never
    {
        Response::error(
            self::ENDED[$reason] ?? self::ENDED['expired'],
            401,
            // An object, not a string: the app shows the first string in
            // `errors` as the message, and this must not replace it.
            ['session' => ['code' => 'session_ended', 'reason' => $reason]]
        );
    }

    /** "Chrome on Android", from the browser's own description of itself. */
    public static function deviceLabel(string $userAgent): string
    {
        $os = match (true) {
            str_contains($userAgent, 'Android')                                          => 'Android',
            str_contains($userAgent, 'iPhone')                                           => 'iPhone',
            str_contains($userAgent, 'iPad')                                             => 'iPad',
            str_contains($userAgent, 'Windows')                                          => 'Windows',
            str_contains($userAgent, 'Mac OS X') || str_contains($userAgent, 'Macintosh') => 'Mac',
            str_contains($userAgent, 'CrOS')                                             => 'Chromebook',
            str_contains($userAgent, 'Linux')                                            => 'Linux',
            default                                                                      => '',
        };
        // Order matters: Edge and Opera also say "Chrome", Chrome also says "Safari".
        $browser = match (true) {
            str_contains($userAgent, 'Edg/')                                     => 'Edge',
            str_contains($userAgent, 'OPR/')                                     => 'Opera',
            str_contains($userAgent, 'SamsungBrowser/')                          => 'Samsung Internet',
            str_contains($userAgent, 'Firefox/') || str_contains($userAgent, 'FxiOS/') => 'Firefox',
            str_contains($userAgent, 'Chrome/') || str_contains($userAgent, 'CriOS/') => 'Chrome',
            str_contains($userAgent, 'Safari/')                                  => 'Safari',
            default                                                              => '',
        };
        if ($browser !== '' && $os !== '') {
            return "$browser on $os";
        }
        return $browser ?: ($os ?: 'Unknown device');
    }

    private static function insert(int $userId, Request $request, int $ttl): int
    {
        $userAgent = (string) ($_SERVER['HTTP_USER_AGENT'] ?? '');
        return Database::insert(
            'INSERT INTO user_sessions (user_id, device_label, user_agent, ip_address, created_at, last_active_at, expires_at)
             VALUES (?, ?, ?, ?, NOW(), NOW(), DATE_ADD(NOW(), INTERVAL ? SECOND))',
            [$userId, self::deviceLabel($userAgent), mb_substr($userAgent, 0, 255), Request::resolveClientIp(), $ttl]
        );
    }
}
