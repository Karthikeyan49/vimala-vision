<?php
declare(strict_types=1);

class AuthController
{
    // ─── POST /auth/login ────────────────────────────────────────────────────

    public function login(Request $request): void
    {
        RateLimitMiddleware::loginLimit();

        try {
            $phone = $request->input('phone');
            $email = $request->input('email');
            $password = $request->input('password');
    
            if (!$password) {
                Response::error('Password is required', 400);
            }
    
            if (!$phone && !$email) {
                Response::error('Phone or Email and password are required', 400);
            }
    
            $user = null;
            if (!empty($phone)) {
                $user = User::findByPhone($phone);
            } else if (!empty($email)) {
                $user = User::findByEmail($email);
            }
    
            // Generic message prevents enumeration
            if (!$user || !User::verifyPassword((string) $password, $user['password_hash'] ?? '')) {
                RateLimitMiddleware::loginFailed();
                Response::error('Invalid credentials', 401);
            }
    
            // ✅ NEW: Check approval status BEFORE is_active check
            if (isset($user['approval_status'])) {
                if ($user['approval_status'] === 'pending') {
                    Response::error(
                        'Your account is pending admin approval. You will receive an email once approved.',
                        403
                    );
                }
                
                if ($user['approval_status'] === 'rejected') {
                    $reason = $user['rejection_reason'] ?? 'No reason provided';
                    Response::error(
                        "Your registration was not approved. Reason: {$reason}",
                        403
                    );
                }
            }
    
            // the business has staff logins only. Customer and dealer accounts were the
            // template's portals, which this app does not have.
            if (!in_array((string)($user['user_type'] ?? ''), ['admin', 'employee'], true)) {
                Response::error('This account cannot sign in here.', 403);
            }

            if (!(bool) $user['is_active']) {
                Response::error('Account is inactive. Please contact support.', 403);
            }
    
            // Rehash if bcrypt cost changed
            if (password_needs_rehash($user['password_hash'], PASSWORD_BCRYPT, ['cost' => BCRYPT_COST])) {
                User::updatePassword((int) $user['user_id'], (string) $password);
            }

            // Multi-tenancy: block login if the user's tenant is suspended /
            // cancelled / trial-expired (assertActive emits HTTP 402 with reason).
            if (defined('TENANCY_ENABLED') && TENANCY_ENABLED) {
                TenantContext::boot(self::resolveTenantId((int) $user['user_id']));
                TenantContext::assertActive();
            }

            // Devices per login (checklist 2.5). Only after the password is
            // known to be right, so a wrong password can never sign anyone out.
            $userId     = (int) $user['user_id'];
            $clientType = self::clientType($request);
            $sessionId  = null;
            if (DeviceSessions::available()) {
                $signOutId = (int) ($request->input('sign_out_session_id') ?? 0);
                $opened = DeviceSessions::open($userId, $signOutId > 0 ? $signOutId : null, $request, self::refreshExpiryFor($clientType));
                if (!$opened['ok']) {
                    Response::error(
                        'This login is already signed in on ' . MAX_DEVICES_PER_LOGIN . ' devices. Sign one of them out to continue.',
                        409,
                        ['device_limit' => ['limit' => MAX_DEVICES_PER_LOGIN, 'devices' => $opened['devices']]]
                    );
                }
                $sessionId = $opened['id'];
            }

            [$access, $refresh, $refreshExpiry] = $this->issueTokenPairForClient($userId, $clientType, $sessionId);
            self::storeRefreshToken($userId, $refresh, $refreshExpiry, $sessionId);

            Response::success([
                'token' => $access,
                'refresh_token' => $refresh,
                'user' => User::sanitizeForResponse($user),
            ], 'Login successful');
    
        } catch (\Throwable $e) {
            error_log('[Login] ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine());
            Response::error('Internal server error', 500);
        }
    }


    // ─── POST /auth/logout ───────────────────────────────────────────────────

    public function logout(Request $request): void
    {
        // Revoke the access token so it can't be replayed
        $token = $request->bearerToken();
        if ($token) {
            Database::execute(
                'INSERT IGNORE INTO revoked_tokens (token_hash, expired_at, created_at)
                 VALUES (?, DATE_ADD(NOW(), INTERVAL ? SECOND), NOW())',
                [hash('sha256', $token), JWT_ACCESS_EXPIRY]
            );
        }

        // Free this device's slot, and delete its refresh token with it.
        $sessionId = DeviceSessions::idFromToken($token);
        if ($sessionId !== null) {
            DeviceSessions::end($sessionId, (int) $request->user['user_id'], 'logout');
        }

        // Revoke refresh token if provided.
        // Constrained by user_id (from the authenticated access token) as well as
        // token_hash so a caller can never delete a refresh token belonging to
        // another user/tenant by guessing/replaying a token_hash value.
        $refreshToken = $request->input('refresh_token');
        if ($refreshToken) {
            Database::execute(
                'DELETE FROM refresh_tokens WHERE token_hash = ? AND user_id = ?',
                [hash('sha256', $refreshToken), (int) $request->user['user_id']]
            );
        }

        Response::success(null, 'Logged out successfully');
    }

    // ─── GET /auth/me ────────────────────────────────────────────────────────

    public function me(Request $request): void
    {
        Response::success(User::sanitizeForResponse($request->user));
    }

    // ─── GET /auth/sessions ──────────────────────────────────────────────────
    // The devices this login is signed in on, this one marked `current`.

    public function sessions(Request $request): void
    {
        if (!DeviceSessions::available()) {
            Response::success(['limit' => MAX_DEVICES_PER_LOGIN, 'devices' => []]);
        }
        $current = DeviceSessions::idFromToken($request->bearerToken());
        $devices = array_map(
            fn(array $d) => $d + ['current' => $d['id'] === $current],
            DeviceSessions::openFor((int) $request->user['user_id'])
        );
        Response::success(['limit' => MAX_DEVICES_PER_LOGIN, 'devices' => $devices]);
    }

    // ─── DELETE /auth/sessions/{id} ──────────────────────────────────────────
    // Sign out one of this login's other devices. Only this login's own: the
    // user_id in the WHERE comes from the verified token, never the request.

    public function endSession(Request $request): void
    {
        $id = (int) $request->param('id');
        if ($id <= 0 || !DeviceSessions::available()) {
            Response::error('Device not found', 404);
        }
        if ($id === DeviceSessions::idFromToken($request->bearerToken())) {
            Response::error('That is this device. Use Sign out instead.', 422);
        }
        if (!DeviceSessions::end($id, (int) $request->user['user_id'], 'other_device')) {
            Response::error('Device not found or already signed out', 404);
        }
        Response::success(null, 'Device signed out');
    }

    // ─── POST /auth/refresh ──────────────────────────────────────────────────

    public function refresh(Request $request): void
    {
        try {
            Validator::make($request->only(['refresh_token']), [
                'refresh_token' => 'required|string',
            ])->validate();

            $rawToken = $request->input('refresh_token');
            $payload = JWT::decode($rawToken);

            if (!$payload || ($payload['type'] ?? '') !== 'refresh') {
                Response::error('Refresh token is invalid or expired', 401);
            }

            $tokenHash = hash('sha256', $rawToken);
            $sessions  = DeviceSessions::available();
            $stored = Database::fetch(
                'SELECT id, user_id' . ($sessions ? ', session_id' : '') . '
                   FROM refresh_tokens WHERE token_hash = ? AND expires_at > NOW() LIMIT 1',
                [$tokenHash]
            );

            if (!$stored) {
                // Signing a device out deletes its refresh token, so say why
                // rather than "expired" when the token names an ended session.
                $sid = isset($payload['sid']) ? (int) $payload['sid'] : null;
                if ($sessions && $sid !== null) {
                    $reason = DeviceSessions::check($sid, (int) ($payload['sub'] ?? 0));
                    if ($reason !== null) {
                        DeviceSessions::refuse($reason);
                    }
                }
                Response::error('Refresh token not found or expired', 401);
            }

            $user = User::findById((int) $stored['user_id']);
            if (!$user || !(bool) $user['is_active']) {
                Response::error('User not found or inactive', 401);
            }

            $userId    = (int) $stored['user_id'];
            $sessionId = $sessions && $stored['session_id'] !== null ? (int) $stored['session_id'] : null;
            if ($sessions && $sessionId !== null) {
                $reason = DeviceSessions::check($sessionId, $userId);
                if ($reason !== null) {
                    DeviceSessions::refuse($reason);
                }
            }

            // Rotate: delete old, issue new pair.
            // IMPORTANT: Use the client type embedded in the refresh token payload,
            // NOT the current request header. This ensures mobile app users always
            // get long-lived tokens (30 days) even if X-Client-Type is missing
            // from the refresh request — preventing false "session expired" errors.
            $originalClientType = $payload['client'] ?? 'web';
            // Constrain by user_id too (not just id) so this DELETE can never touch
            // a refresh token belonging to a different user/tenant, even if `id`
            // were ever influenced by something other than the verified token hash.
            Database::execute(
                'DELETE FROM refresh_tokens WHERE id = ? AND user_id = ?',
                [(int) $stored['id'], $userId]
            );

            // A refresh token from before migration 205 gets its device row now;
            // one that has a row moves that row's expiry forward with it.
            $ttl = self::refreshExpiryFor($originalClientType);
            if ($sessions) {
                if ($sessionId === null) {
                    $sessionId = DeviceSessions::adopt($userId, $request, $ttl);
                } else {
                    DeviceSessions::extend($sessionId, $ttl);
                }
            }

            [$access, $refresh, $refreshExpiry] = $this->issueTokenPairForClient(
                $userId,
                $originalClientType,
                $sessionId
            );
            self::storeRefreshToken($userId, $refresh, $refreshExpiry, $sessionId);

            Response::success([
                'token' => $access,
                'refresh_token' => $refresh,
            ], 'Token refreshed');
        } catch (\Throwable $e) {
            error_log('[Refresh] ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine());
            Response::error('Internal server error', 500);
        }
    }

    // ─── POST /auth/forgot-password ──────────────────────────────────────────
    public function forgotPassword(Request $request): void
    {
        RateLimitMiddleware::otpLimit($request);

        $phone = $request->input('phone');
        $email = $request->input('email');

        if (!$phone && !$email) {
            Response::error('Phone or email is required', 400);
        }

        $user = null;
        $identifier = '';
        $type = '';

        if ($phone) {
            // Validate format before hitting DB
            // Normalised first: this used to demand exactly ten digits from the
            // raw input, so someone typing their own number as "+91 …" — the way
            // it appears on their phone — was told it was invalid.
            $digits = Phone::normalise((string) $phone);
            if (strlen($digits) !== 10) {
                Response::error('Invalid phone number. Must be a 10-digit number.', 400);
            }
            $identifier = $digits;
            $type = 'phone';
            $user = User::findByPhone($identifier);
        } else {
            // Validate format before hitting DB
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                Response::error('Invalid email address format.', 400);
            }
            $identifier = strtolower(trim((string) $email));
            $type = 'email';
            $user = User::findByEmail($identifier);
        }

        // Unknown and inactive accounts get the same response as eligible ones.
        // This prevents account discovery while avoiding OTP delivery to them.
        if (!$user || !(bool) $user['is_active']) {
            Response::success([
                'identifier' => $identifier,
                'identifier_type' => $type,
                'otp_expires_at' => date('Y-m-d\TH:i:s.000\Z', time() + 600),
                'retry_after_seconds' => 60,
            ], 'If an account exists, a code has been sent');
        }

        // Generate 6-digit OTP
        try {
            $otp = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
        } catch (\Exception $e) {
            // A predictable fallback would turn an RNG outage into takeover.
            Response::error('Unable to generate verification code. Please try again later.', 503);
        }

        // Delete old unused OTPs for this user
        Database::execute(
            'DELETE FROM otp_verifications WHERE user_id = ? AND purpose = ?',
            [(int) $user['user_id'], 'password_reset']
        );

        Database::execute(
            "INSERT INTO otp_verifications (user_id, identifier, identifier_type, otp_code, purpose, expires_at)
             VALUES (?, ?, ?, ?, 'password_reset', DATE_ADD(NOW(), INTERVAL 10 MINUTE))",
            [(int) $user['user_id'], $identifier, $type, hash('sha256', $otp)]
        );

        // Send OTP
        if ($type === 'email') {
            Mailer::send($identifier, 'Your password reset code', Mailer::layout('Password reset', "<p>Your one-time code is:</p><p style=\"font-size:24px;font-weight:bold;letter-spacing:3px\">$otp</p><p>It expires in 10 minutes. If you didn't request this, ignore this email.</p>"));
        } elseif ($type === 'phone') {
            $apiKey = trim(@file_get_contents(ROOT_PATH . '/../fast25sms.txt'), ". \n\r");
            if ($apiKey) {
                $curl = curl_init();
                curl_setopt_array($curl, [
                    CURLOPT_URL => "https://www.fast2sms.com/dev/bulkV2",
                    CURLOPT_RETURNTRANSFER => true,
                    CURLOPT_ENCODING => "",
                    CURLOPT_MAXREDIRS => 10,
                    CURLOPT_TIMEOUT => 30,
                    CURLOPT_HTTP_VERSION => CURL_HTTP_VERSION_1_1,
                    CURLOPT_CUSTOMREQUEST => "POST",
                    CURLOPT_POSTFIELDS => json_encode([
                        "variables_values" => $otp,
                        "route" => "otp",
                        "numbers" => $identifier,
                    ]),
                    CURLOPT_HTTPHEADER => [
                        "authorization: " . $apiKey,
                        "accept: */*",
                        "cache-control: no-cache",
                        "content-type: application/json",
                    ],
                ]);
                @curl_exec($curl);
                @curl_close($curl);
            }
        }

        Response::success([
            'identifier' => $identifier,
            'identifier_type' => $type,
            'otp_expires_at' => date('Y-m-d\TH:i:s.000\Z', time() + 600),
            'retry_after_seconds' => 60,
        ], 'If an account exists, a code has been sent');
    }


    // ─── POST /auth/send-otp ──────────────────────────────────────────────
    // Called BEFORE signup — user does NOT need to exist in the database yet.
    // Sends an OTP to the given email/phone for pre-registration verification.
    public function sendOtp(Request $request): void
    {
        RateLimitMiddleware::otpLimit($request);

        $phone = $request->input('phone');
        $email = $request->input('email');

        if (!$phone && !$email) {
            Response::error('Phone or email is required', 400);
        }

        $identifier = '';
        $type = '';

        if ($phone) {
            // Basic phone validation: must be 10 digits
            if (!preg_match('/^\d{10}$/', (string) $phone)) {
                Response::error('Invalid phone number. Must be 10 digits.', 400);
            }
            $identifier = (string) $phone;
            $type = 'phone';
        } else {
            // Basic email validation
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                Response::error('Invalid email address.', 400);
            }
            $identifier = strtolower(trim((string) $email));
            $type = 'email';
        }

        // Generate 6-digit OTP
        try {
            $otp = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
        } catch (\Exception $e) {
            // A predictable fallback would turn an RNG outage into takeover.
            Response::error('Unable to generate verification code. Please try again later.', 503);
        }

        // Delete any previous unused OTPs for this identifier + purpose
        $purpose = $type . '_verification';
        Database::execute(
            'DELETE FROM otp_verifications WHERE identifier = ? AND purpose = ?',
            [$identifier, $purpose]
        );

        // Store OTP — user_id is NULL because the user may not exist yet
        Database::execute(
            "INSERT INTO otp_verifications (user_id, identifier, identifier_type, otp_code, purpose, expires_at)
             VALUES (NULL, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 10 MINUTE))",
            [$identifier, $type, hash('sha256', $otp), $purpose]
        );

        // Send OTP
        if ($type === 'email') {
            Mailer::send(
                $identifier,
                'Your verification code',
                Mailer::layout('Verify your email', "<p>Your one-time code is:</p><p style=\"font-size:24px;font-weight:bold;letter-spacing:3px\">$otp</p><p>It expires in 10 minutes.</p>")
            );
        } elseif ($type === 'phone') {
            $apiKey = trim(@file_get_contents(ROOT_PATH . '/../fast25sms.txt'), ". \n\r");
            if ($apiKey) {
                $curl = curl_init();
                curl_setopt_array($curl, [
                    CURLOPT_URL => "https://www.fast2sms.com/dev/bulkV2",
                    CURLOPT_RETURNTRANSFER => true,
                    CURLOPT_ENCODING => "",
                    CURLOPT_MAXREDIRS => 10,
                    CURLOPT_TIMEOUT => 30,
                    CURLOPT_HTTP_VERSION => CURL_HTTP_VERSION_1_1,
                    CURLOPT_CUSTOMREQUEST => "POST",
                    CURLOPT_POSTFIELDS => json_encode([
                        "variables_values" => $otp,
                        "route" => "otp",
                        "numbers" => $identifier,
                    ]),
                    CURLOPT_HTTPHEADER => [
                        "authorization: " . $apiKey,
                        "accept: */*",
                        "cache-control: no-cache",
                        "content-type: application/json",
                    ],
                ]);
                @curl_exec($curl);
                @curl_close($curl);
            }
        }

        Response::success([
            'identifier' => $identifier,
            'type' => $type,
            'purpose' => $purpose,
            'expires_in' => 600, // 10 minutes
        ], 'OTP sent successfully');
    }

    // ─── POST /auth/verify-otp ───────────────────────────────────────────────
    public function verifyOtp(Request $request): void
    {
        RateLimitMiddleware::otpLimit($request);

        $identifier = $request->input('identifier');
        $otp = $request->input('otp');
        $purpose = $request->input('purpose') ?? 'password_reset';

        if (!$identifier || !$otp) {
            Response::error('Identifier and OTP are required', 400);
        }

        if (strlen((string) $otp) < 4 || strlen((string) $otp) > 6) {
            Response::error('Invalid OTP format. Please enter 4-6 digits.', 400);
        }

        $record = Database::fetch(
            "SELECT *, (expires_at <= NOW()) AS is_expired FROM otp_verifications
             WHERE identifier = ? AND purpose = ? AND is_used = FALSE
             ORDER BY created_at DESC LIMIT 1",
            [$identifier, $purpose]
        );

        if (!$record) {
            Response::error('Invalid OTP code', 401);
        }

        if ($record['is_expired']) {
            Response::error('OTP has expired. Please request a new one.', 401);
        }

        if (!hash_equals((string) $record['otp_code'], hash('sha256', (string) $otp))) {
            // Burn the row on its fifth mismatch; the response stays generic so
            // callers cannot distinguish a wrong code from an exhausted one.
            Database::execute(
                'UPDATE otp_verifications
                 SET is_used = IF(attempts + 1 >= 5, TRUE, is_used), attempts = attempts + 1
                 WHERE otp_id = ? AND is_used = FALSE',
                [(int) $record['otp_id']]
            );
            Response::error('Invalid OTP code', 401);
        }

        // Success!
        Database::execute(
            'UPDATE otp_verifications SET is_used = TRUE, verified_at = NOW() WHERE otp_id = ?',
            [(int) $record['otp_id']]
        );

        if ($purpose === 'password_reset') {
            // Issue a special reset token for password reset
            $resetToken = JWT::encode(
                ['sub' => $record['user_id'], 'type' => 'password_reset'],
                600
            );
            Response::success([
                'reset_token' => $resetToken,
                'expires_at' => date('Y-m-d\TH:i:s.000\Z', time() + 600)
            ], 'OTP verified successfully');
        } else {
            // For general verification (email, phone)
            Response::success([
                'verified' => true,
                'purpose' => $purpose
            ], ucfirst(explode('_', $purpose)[0]) . ' verified successfully');
        }
    }

    // ─── POST /auth/reset-password ───────────────────────────────────────────
    public function resetPassword(Request $request): void
    {
        $token = $request->bearerToken();
        if (!$token) {
            Response::error('Authorization token required', 401);
        }

        $payload = JWT::decode($token);
        if (!$payload || ($payload['type'] ?? '') !== 'password_reset') {
            Response::error('Invalid or expired reset token', 401);
        }

        // Check if this reset token has already been used (revoked)
        $tokenHash = hash('sha256', $token);
        $revoked = Database::fetch(
            'SELECT id FROM revoked_tokens WHERE token_hash = ? LIMIT 1',
            [$tokenHash]
        );
        if ($revoked) {
            Response::error('Invalid or expired reset token', 401);
        }

        $newPass = $request->input('new_password');
        $confirmPass = $request->input('confirm_password');

        if (!$newPass || !$confirmPass) {
            Response::error('New password and confirm_password are required', 400);
        }

        if ($newPass !== $confirmPass) {
            Response::error('Passwords do not match', 400);
        }

        if (strlen($newPass) < 8) {
            Response::error('Password must be at least 8 characters long', 400);
        }

        $userId = (int) $payload['sub'];
        User::updatePassword($userId, $newPass);

        // A password reset must also end every existing app and browser session.
        DeviceSessions::endAll($userId, 'password_changed');
        Database::execute('DELETE FROM refresh_tokens WHERE user_id = ?', [$userId]);

        // Revoke the reset token so it cannot be reused
        Database::execute(
            'INSERT IGNORE INTO revoked_tokens (token_hash, expired_at, created_at)
             VALUES (?, DATE_ADD(NOW(), INTERVAL 600 SECOND), NOW())',
            [$tokenHash]
        );

        // Find user to return email
        $user = User::findById($userId);

        Response::success([
            'user_id' => $userId,
            'email' => $user['email'] ?? null
        ], 'Password reset successfully');
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    /**
     * Detect client type: mobile apps send X-Client-Type: app. Everything else
     * (website, admin dashboard) defaults to web short-lived tokens.
     */
    private static function clientType(Request $request): string
    {
        return strtolower(trim($request->header('X-Client-Type') ?? 'web'));
    }

    private static function refreshExpiryFor(string $clientType): int
    {
        return $clientType === 'app' ? JWT_REFRESH_EXPIRY : JWT_WEB_REFRESH_EXPIRY;
    }

    /**
     * Issue a token pair for a known client type.
     * Use this internally (e.g. from refresh) to preserve the original
     * client type without relying on the current request header.
     *
     * $sessionId is the device row (migration 205) the tokens belong to, as
     * `sid`; null only before that migration is applied.
     */
    private function issueTokenPairForClient(int $userId, string $clientType, ?int $sessionId): array
    {
        $isApp = ($clientType === 'app');

        $accessExpiry  = $isApp ? JWT_ACCESS_EXPIRY : JWT_WEB_ACCESS_EXPIRY;
        $refreshExpiry = self::refreshExpiryFor($clientType);

        // Multi-tenancy: stamp the user's tenant into the token so every later
        // request resolves the tenant from a SIGNED claim, never a client header.
        $tid = self::resolveTenantId($userId);

        $claims = ['sub' => $userId, 'client' => $clientType, 'tid' => $tid];
        if ($sessionId !== null) {
            $claims['sid'] = $sessionId;
        }
        $access  = JWT::encode(['type' => 'access']  + $claims, $accessExpiry);
        $refresh = JWT::encode(['type' => 'refresh'] + $claims, $refreshExpiry);

        return [$access, $refresh, $refreshExpiry];
    }

    /**
     * The tenant a user belongs to. Reads users.tenant_id; falls back to the
     * founding tenant when the column hasn't been migrated yet or is empty, so
     * this is safe to call before the tenant_id migration is applied.
     */
    private static function resolveTenantId(int $userId): int
    {
        $fallback = defined('FOUNDING_TENANT_ID') ? FOUNDING_TENANT_ID : 1;
        try {
            $row = Database::fetch('SELECT tenant_id FROM users WHERE user_id = ? LIMIT 1', [$userId]);
            return ($row && !empty($row['tenant_id'])) ? (int)$row['tenant_id'] : $fallback;
        } catch (\Throwable $e) {
            return $fallback; // tenant_id column not present yet
        }
    }

    private static function storeRefreshToken(int $userId, string $rawToken, int $expirySeconds, ?int $sessionId): void
    {
        if ($sessionId === null) {
            Database::execute(
                'INSERT INTO refresh_tokens (user_id, token_hash, expires_at, created_at)
                 VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND), NOW())',
                [$userId, hash('sha256', $rawToken), $expirySeconds]
            );
            return;
        }
        Database::execute(
            'INSERT INTO refresh_tokens (user_id, session_id, token_hash, expires_at, created_at)
             VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND), NOW())',
            [$userId, $sessionId, hash('sha256', $rawToken), $expirySeconds]
        );
    }

}
