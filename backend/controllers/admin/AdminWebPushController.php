<?php
declare(strict_types=1);

/** Web Push subscription endpoints for the Field Technician PWA. */
class AdminWebPushController
{
    public function publicKey(Request $request): void
    {
        $this->requireTechnician($request);
        Response::success([
            'enabled'    => WebPush::isConfigured(),
            'public_key' => WebPush::publicKey(),
        ]);
    }

    public function subscribe(Request $request): void
    {
        $employeeId = $this->requireTechnician($request);
        if (!WebPush::isConfigured()) {
            Response::error('Push notifications are not configured yet', 503);
        }

        $body = $request->body();
        $endpoint = trim((string)($body['endpoint'] ?? ''));
        $keys = is_array($body['keys'] ?? null) ? $body['keys'] : [];
        $p256dh = trim((string)($keys['p256dh'] ?? ''));
        $auth = trim((string)($keys['auth'] ?? ''));
        $parts = parse_url($endpoint);
        if (!is_array($parts) || ($parts['scheme'] ?? '') !== 'https' || empty($parts['host']) || strlen($endpoint) > 1024) {
            Response::error('Push subscription endpoint is invalid', 422);
        }

        try {
            $p256dhRaw = $this->base64UrlDecode($p256dh);
            $authRaw = $this->base64UrlDecode($auth);
        } catch (RuntimeException) {
            Response::error('Push subscription keys are invalid', 422);
        }
        if (strlen($p256dhRaw) !== 65 || $p256dhRaw[0] !== "\x04" || strlen($authRaw) < 16 || strlen($authRaw) > 64) {
            Response::error('Push subscription keys are invalid', 422);
        }

        $tenantId = Database::tenantId();
        $userAgent = substr((string)$request->header('USER_AGENT'), 0, 255) ?: null;
        $endpointHash = hash('sha256', $endpoint);

        /*
         * server_key records WHICH VAPID key this subscription was minted
         * against — migration 154.
         *
         * A push subscription is bound to one application server key for life.
         * Without this column, the day VAPID_PUBLIC_KEY is first set (or ever
         * rotated) every stored row silently becomes undeliverable: the push
         * service answers 403, which is NOT the 404/410 that gets pruned, so the
         * dead row is retried on every assignment forever and the technician is
         * never told about a job again — with nothing in the data to explain it.
         *
         * The second insert covers the window where this code is live but 154
         * has not been applied by hand yet. A subscription with no recorded key
         * is still attempted; no subscription at all is silence.
         */
        $base = [$tenantId, $employeeId, $endpointHash, $endpoint, $p256dh, $auth];

        try {
            Database::execute(
                'INSERT INTO web_push_subscriptions
                    (tenant_id, employee_id, endpoint_hash, endpoint, p256dh, auth_secret, server_key, user_agent, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
                 ON DUPLICATE KEY UPDATE
                    employee_id = VALUES(employee_id), endpoint = VALUES(endpoint),
                    p256dh = VALUES(p256dh), auth_secret = VALUES(auth_secret),
                    server_key = VALUES(server_key),
                    user_agent = VALUES(user_agent), updated_at = NOW()',
                [...$base, (string)WebPush::publicKey(), $userAgent]
            );
        } catch (Throwable $e) {
            error_log('[WebPush] stored a subscription without server_key — run migration 154: ' . $e->getMessage());
            Database::execute(
                'INSERT INTO web_push_subscriptions
                    (tenant_id, employee_id, endpoint_hash, endpoint, p256dh, auth_secret, user_agent, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
                 ON DUPLICATE KEY UPDATE
                    employee_id = VALUES(employee_id), endpoint = VALUES(endpoint),
                    p256dh = VALUES(p256dh), auth_secret = VALUES(auth_secret),
                    user_agent = VALUES(user_agent), updated_at = NOW()',
                [...$base, $userAgent]
            );
        }

        Response::success(['subscribed' => true], 'Push notifications enabled');
    }

    /**
     * Prove the whole chain on a real handset.
     *
     * POST /admin/web-push/test
     *
     * Everything about Web Push is invisible until it either arrives or does
     * not: the VAPID pair, the stored endpoint, the vendor's push service, and
     * the OS notification setting are four separate things that fail silently
     * and identically. A technician tapping this either sees a notification on
     * their phone — which proves all four at once — or gets a number back saying
     * how many of their registered handsets the push service accepted it for.
     *
     * Deliberately scoped to the caller's OWN handsets. It cannot be used to
     * send a notification to anybody else.
     */
    public function selfTest(Request $request): void
    {
        $employeeId = $this->requireTechnician($request);
        if (!WebPush::isConfigured()) {
            Response::error('Push notifications are not configured on the server yet', 503);
        }

        $tenantId = Database::tenantId();
        $registered = (int)(Database::fetch(
            'SELECT COUNT(*) AS c FROM web_push_subscriptions WHERE tenant_id = ? AND employee_id = ?',
            [$tenantId, $employeeId]
        )['c'] ?? 0);

        $accepted = WebPush::sendTestNotification($tenantId, $employeeId);

        Response::success(
            ['registered' => $registered, 'accepted' => $accepted],
            $accepted > 0
                ? 'Test notification sent — it should appear on your phone in a moment'
                : 'No handset accepted the test notification'
        );
    }

    public function unsubscribe(Request $request): void
    {
        $employeeId = $this->requireTechnician($request);
        $endpoint = trim((string)$request->input('endpoint', ''));
        if ($endpoint === '') Response::success(['subscribed' => false]);

        Database::execute(
            'DELETE FROM web_push_subscriptions
              WHERE tenant_id = ? AND employee_id = ? AND endpoint_hash = ?',
            [Database::tenantId(), $employeeId, hash('sha256', $endpoint)]
        );
        Response::success(['subscribed' => false]);
    }

    private function requireTechnician(Request $request): int
    {
        $employeeId = Mptv::scopeToOwnEmployee($request);
        if ($employeeId === null) Response::error('Only Field Technicians can register job notifications', 403);
        return $employeeId;
    }

    private function base64UrlDecode(string $value): string
    {
        if ($value === '' || preg_match('/[^A-Za-z0-9_-]/', $value)) {
            throw new RuntimeException('Invalid base64url');
        }
        $decoded = base64_decode(strtr($value, '-_', '+/') . str_repeat('=', (4 - strlen($value) % 4) % 4), true);
        if ($decoded === false) throw new RuntimeException('Invalid base64url');
        return $decoded;
    }
}
