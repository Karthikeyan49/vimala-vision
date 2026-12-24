<?php
declare(strict_types=1);

/**
 * Sign-in, token refresh, sign-out, profile, change password.
 *
 * Generic "Invalid credentials"
 * (no account enumeration), same login rate limit, same rotating refresh
 * tokens stored as SHA-256 hashes, same access-token revocation on logout.
 * Carried over from chennis-raymondshop: logins are created by the owner on
 * Users & Access (ST-01); no self-registration, OTP or email flows.
 */
class AuthController
{
    private const DUMMY_PASSWORD_HASH = '$2y$12$GR1j.RmrO1vwRjg/Qx6oAOq6YRZkFHQHBzGomacAAQqf3P1Af6oE6';

    // POST /auth/login  { email | phone, password }
    public function login(Request $request): void
    {
        RateLimitMiddleware::loginLimit();

        $email    = trim((string)$request->input('email', ''));
        $phone    = trim((string)$request->input('phone', ''));
        $password = (string)$request->input('password', '');

        if ($password === '' || ($email === '' && $phone === '')) {
            Response::error('Email or phone and password are required', 400);
        }

        $user = User::findForLogin($email !== '' ? $email : null, $phone !== '' ? $phone : null);
        $validPassword = User::verifyPassword($password, (string)($user['password_hash'] ?? self::DUMMY_PASSWORD_HASH));
        if (!$user || !$validPassword) {
            Response::error('Invalid credentials', 401);
        }
        if (!(bool)$user['is_active']) {
            Response::error('Account is disabled. Please contact the administrator.', 403);
        }

        if (password_needs_rehash((string)$user['password_hash'], PASSWORD_BCRYPT, ['cost' => BCRYPT_COST])) {
            User::updatePassword((int)$user['user_id'], $password);
        }

        // At most Devices::limit() devices per login (ADR-84). Past it, the person picks a
        // device to sign out (`sign_out_device`) and signs in again with it; until then no
        // token is issued. One sign-in at a time per login, so two new devices cannot both
        // squeeze past the limit.
        $userId = (int)$user['user_id'];
        $signOut = trim((string)$request->input('sign_out_device', ''));
        $limit = Devices::limit();
        $tokens = Database::transaction(function () use ($request, $userId, $signOut, $limit) {
            Database::fetch('SELECT user_id FROM users WHERE user_id = ? FOR UPDATE', [$userId]);
            $active = Devices::active($userId);
            if (count($active) >= $limit && $signOut !== '' && Devices::signOut($userId, $signOut, Devices::REPLACED)) {
                Audit::logForUser($request, $userId, 'device_signed_out', 'users', $userId, ['device_id' => $signOut], ['reason' => 'signed in on another device']);
                $active = Devices::active($userId);
            }
            if (count($active) >= $limit) return ['devices' => Devices::forDisplay($active)];
            return self::issueTokens($userId, self::newDevice($request));
        });
        if (isset($tokens['devices'])) {
            Response::error(
                "This login is already signed in on $limit devices. Sign out one of them to sign in here.",
                409, ['devices' => $tokens['devices'], 'limit' => $limit], 'device_limit'
            );
        }
        [$access, $refresh] = $tokens;
        Database::execute('UPDATE users SET last_login_at = NOW() WHERE user_id = ?', [$userId]);
        Audit::logForUser($request, $userId, 'login', 'users', $userId);

        Response::success([
            'token'         => $access,
            'refresh_token' => $refresh,
            'user'          => User::profile(User::findById((int)$user['user_id'])),
        ], 'Login successful');
    }

    // POST /auth/refresh  { refresh_token }
    public function refresh(Request $request): void
    {
        RateLimitMiddleware::handle();
        $raw = (string)$request->input('refresh_token', '');
        $payload = $raw !== '' ? JWT::decode($raw) : null;
        if (!$payload || ($payload['type'] ?? '') !== 'refresh') {
            Response::error('Refresh token is invalid or expired', 401);
        }

        $result = Database::transaction(function () use ($raw, $payload) {
            $stored = Database::fetch(
                'SELECT id, user_id, device_id, user_agent, ip, signed_in_at, last_used_at, revoked_reason
                   FROM refresh_tokens WHERE token_hash = ? AND expires_at > NOW() LIMIT 1 FOR UPDATE',
                [hash('sha256', $raw)]
            );
            if (!$stored) {
                // A genuine, unexpired refresh token that is no longer on file was already used
                // (rotation) or logged out. Seeing it again means a copy is in someone else's hands,
                // so every session of that login ends and they must sign in again (reuse detection).
                Database::execute('DELETE FROM refresh_tokens WHERE user_id = ?', [(int)($payload['sub'] ?? 0)]);
                return null;
            }
            // This device was signed out to make room for another one: it is told so, and
            // nothing else ends (a known, signed-out token is not a stolen one).
            if ($stored['revoked_reason'] !== null) {
                return ['revoked' => (string)$stored['revoked_reason']];
            }
            $user = User::findById((int)$stored['user_id']);
            if (!$user || !(bool)$user['is_active']) {
                return null;
            }
            // Rotate: the presented token dies, a new pair is issued for the same device.
            Database::execute('DELETE FROM refresh_tokens WHERE id = ? AND user_id = ?', [(int)$stored['id'], (int)$stored['user_id']]);
            [$access, $refresh] = self::issueTokens((int)$stored['user_id'], [
                'device_id'    => $stored['device_id'] ?: bin2hex(random_bytes(16)),
                'user_agent'   => $stored['user_agent'],
                'ip'           => $stored['ip'],
                'signed_in_at' => $stored['signed_in_at'],
                'last_used_at' => $stored['last_used_at'],
            ]);
            return ['token' => $access, 'refresh_token' => $refresh, 'user' => User::profile($user)];
        });

        if ($result === null) {
            Response::error('Refresh token not found or expired', 401);
        }
        if (isset($result['revoked'])) {
            self::signedOutElsewhere();
        }
        Response::success($result, 'Token refreshed');
    }

    // POST /auth/logout  { refresh_token? }  (auth)
    // POST /auth/logout  { refresh_token }  — no auth guard: it only revokes the tokens it is
    // handed, so it still works when the access token's session has already ended (ADR-75).
    public function logout(Request $request): void
    {
        $token = $request->bearerToken();
        $payload = $token ? JWT::decode($token) : null;
        if ($payload && ($payload['type'] ?? '') === 'access') {
            Database::execute(
                'INSERT IGNORE INTO revoked_tokens (token_hash, expired_at) VALUES (?, DATE_ADD(NOW(), INTERVAL ? SECOND))',
                [hash('sha256', $token), JWT_ACCESS_EXPIRY]
            );
            Database::execute('DELETE FROM refresh_tokens WHERE id = ? AND user_id = ?', [(int)($payload['session_id'] ?? 0), (int)($payload['sub'] ?? 0)]);
        }
        // Holding the refresh token is proof enough: whoever has it could use it.
        $refresh = (string)$request->input('refresh_token', '');
        if ($refresh !== '') {
            Database::execute('DELETE FROM refresh_tokens WHERE token_hash = ?', [hash('sha256', $refresh)]);
        }
        if (random_int(1, 50) === 1) {
            Database::execute('DELETE FROM revoked_tokens WHERE expired_at < NOW()');
            Database::execute('DELETE FROM refresh_tokens WHERE expires_at < NOW()');
        }
        Response::success(null, 'Logged out');
    }

    // GET /auth/me  (auth)
    public function me(Request $request): void
    {
        Response::success(User::profile($request->user));
    }

    // POST /auth/change-password  { current_password, new_password }  (auth)
    public function changePassword(Request $request): void
    {
        $current = (string)$request->input('current_password', '');
        $next    = (string)$request->input('new_password', '');
        $row = Database::fetch('SELECT password_hash FROM users WHERE user_id = ?', [(int)$request->user['user_id']]);
        if (!$row || !User::verifyPassword($current, (string)$row['password_hash'])) {
            throw AppException::validation(['current_password' => 'Current password is incorrect']);
        }
        if ($problem = User::passwordProblem($next)) {
            throw AppException::validation(['new_password' => $problem]);
        }
        Database::transaction(function () use ($request, $next) {
            User::updatePassword((int)$request->user['user_id'], $next);
            // Every other session of this user ends: their refresh tokens go.
            Database::execute('DELETE FROM refresh_tokens WHERE user_id = ?', [(int)$request->user['user_id']]);
            Audit::log($request, 'password_changed', 'users', (int)$request->user['user_id']);
        });
        Response::success(null, 'Password changed. Other devices have been signed out.');
    }

    /** 401 for a device that was signed out because the login signed in on another one. */
    public static function signedOutElsewhere(): never
    {
        Response::error('This login was signed in on another device, so this device was signed out.', 401, null, 'signed_out_elsewhere');
    }

    /** A device signing in now. */
    private static function newDevice(Request $request): array
    {
        return [
            'device_id'    => bin2hex(random_bytes(16)),
            'user_agent'   => mb_substr((string)$request->header('User-Agent'), 0, 255) ?: null,
            'ip'           => $request->ip(),
            'signed_in_at' => date('Y-m-d H:i:s'),
            'last_used_at' => date('Y-m-d H:i:s'),
        ];
    }

    /**
     * @param array{device_id:string,user_agent:?string,ip:?string,signed_in_at:?string,last_used_at:?string} $device
     * @return array{0:string,1:string} [access, refresh] — refresh stored hashed.
     */
    private static function issueTokens(int $userId, array $device): array
    {
        $refresh = JWT::encode(['sub' => $userId, 'type' => 'refresh'], JWT_REFRESH_EXPIRY);
        Database::execute(
            'INSERT INTO refresh_tokens (user_id, device_id, token_hash, user_agent, ip, signed_in_at, last_used_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))',
            [$userId, $device['device_id'], hash('sha256', $refresh), $device['user_agent'], $device['ip'], $device['signed_in_at'], $device['last_used_at'], JWT_REFRESH_EXPIRY]
        );
        $access = JWT::encode(['sub' => $userId, 'type' => 'access', 'session_id' => Database::lastInsertId()], JWT_ACCESS_EXPIRY);
        return [$access, $refresh];
    }
}
