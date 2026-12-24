<?php
declare(strict_types=1);

/**
 * Validates the Bearer token and attaches $request->user.
 *
 * Checks (signature, expiry, access-type token, revocation,
 * user still active) — done in ONE query instead of two, because this runs on
 * every authenticated request.
 */
class AuthMiddleware
{
    public static function handle(Request $request): void
    {
        $token = $request->bearerToken();
        if ($token === null) {
            Response::error('Authorization token required', 401);
        }

        $payload = JWT::decode($token);
        if ($payload === null) {
            Response::error('Token is invalid or has expired', 401);
        }
        if (($payload['type'] ?? '') !== 'access') {
            Response::error('Invalid token type — use an access token', 401);
        }

        $user = Database::fetch(
            'SELECT u.user_id, u.name, u.email, u.phone, u.role, u.all_locations, u.pos_allowed, u.approver_level, u.is_active,
                    EXISTS(SELECT 1 FROM revoked_tokens rt WHERE rt.token_hash = ?) AS revoked,
                    (ft.id IS NOT NULL AND ft.expires_at > NOW() AND ft.revoked_at IS NULL) AS session_active,
                    ft.revoked_reason AS session_revoked_reason,
                    (ft.last_used_at IS NULL OR ft.last_used_at < NOW() - INTERVAL 5 MINUTE) AS session_seen_stale
               FROM users u
               LEFT JOIN refresh_tokens ft ON ft.id = ? AND ft.user_id = u.user_id
              WHERE u.user_id = ?
              LIMIT 1',
            [hash('sha256', $token), (int)($payload['session_id'] ?? 0), (int)($payload['sub'] ?? 0)]
        );

        if (!$user || (int)$user['revoked'] === 1) {
            Response::error('Session has ended. Please sign in again.', 401);
        }
        if (!(bool)$user['is_active']) {
            Response::error('Account is disabled. Please contact the administrator.', 403);
        }
        // Password resets, account changes and logout delete the backing session; a device
        // signed out to make room for another one is told so (ADR-84).
        if (!(bool)$user['session_active']) {
            if ($user['session_revoked_reason'] === Devices::REPLACED) AuthController::signedOutElsewhere();
            Response::error('Session has ended. Please sign in again.', 401);
        }
        // "Last active" for the device list at sign-in: written at most every 5 minutes.
        if ((bool)$user['session_seen_stale']) {
            Database::execute('UPDATE refresh_tokens SET last_used_at = NOW() WHERE id = ?', [(int)($payload['session_id'] ?? 0)]);
        }
        unset($user['revoked'], $user['session_active'], $user['session_revoked_reason'], $user['session_seen_stale']);
        RequestLog::$userId = (int)$user['user_id'];

        $request->user = $user;
    }
}
