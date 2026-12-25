<?php
declare(strict_types=1);

/**
 * Standards-based Web Push delivery without a Composer dependency.
 *
 * Subscriptions are created by the technician's installed PWA. When an office
 * user assigns a job, this service encrypts the small payload according to
 * RFC 8291 / RFC 8188 and sends it to the browser's push endpoint. The push
 * service never sees the job text; only the technician's service worker can
 * decrypt it.
 */
class WebPush
{
    private const P256_PUBLIC_KEY_BYTES = 65;
    private const PUSH_RECORD_SIZE = 4096;
    private const DEFAULT_TTL_SECONDS = 86400;

    /**
     * Whole-fan-out wall-clock budget, in seconds.
     *
     * Delivery runs inline in whichever request assigned or escalated the
     * ticket. A technician with three registered handsets behind an unreachable
     * push service would otherwise hold that request open for the sum of every
     * per-request timeout below. The ticket write has already been committed by
     * the time we get here, so cutting the fan-out short costs a notification,
     * never data.
     */
    private const TOTAL_DELIVERY_BUDGET_SECONDS = 12.0;

    /**
     * Host suffixes of the browser push services we actually deliver to. The
     * subscription endpoint is supplied by an authenticated user's browser and
     * stored verbatim, so delivery must refuse anything that is not a real push
     * provider — otherwise a crafted endpoint turns this into a blind SSRF
     * against internal hosts or the cloud metadata service.
     */
    private const ALLOWED_PUSH_HOST_SUFFIXES = [
        '.googleapis.com',
        '.push.services.mozilla.com',
        '.notify.windows.com',
        '.push.apple.com',
        '.wns.windows.com',
    ];

    public static function isConfigured(): bool
    {
        return defined('VAPID_PUBLIC_KEY') && defined('VAPID_PRIVATE_KEY')
            && self::isP256PublicKey((string)VAPID_PUBLIC_KEY)
            && trim((string)VAPID_PRIVATE_KEY) !== '';
    }

    public static function publicKey(): ?string
    {
        return self::isConfigured() ? (string)VAPID_PUBLIC_KEY : null;
    }

    /**
     * Assignment must not fail merely because a handset is offline. Delivery is
     * therefore best-effort and errors are logged for support, while the ticket
     * update remains the durable source of truth. Returns the number of handsets
     * that accepted it, for callers that want to log the outcome.
     */
    public static function sendJobAssigned(
        int $tenantId,
        int $employeeId,
        int $ticketId,
        string $ticketNumber,
        string $title,
        ?string $hubName = null,
    ): int {
        if (!self::isConfigured() || $employeeId <= 0) return 0;

        $body = trim($ticketNumber . ' ' . $title . ($hubName ? ' · ' . $hubName : ''));
        return self::sendToEmployee($tenantId, $employeeId, [
            'title' => 'New job assigned',
            'body'  => $body,
            'url'   => ($ticketNumber === 'Job' ? '/tech/jobs/' : '/tech/tickets/') . $ticketId,
            'tag'   => 'ticket-' . $ticketId,
        ]);
    }

    /**
     * The other moment a technician has to be told about without opening the app.
     *
     * An escalation is the system saying out loud that this job is late. It is
     * raised by a sweep the technician is not present for — a cron run, or an
     * office user pressing "Check escalations" — so unless something pushes, the
     * only person who does not find out is the one holding the job.
     *
     * Deliberately a DIFFERENT notification tag from the assignment. Reusing
     * "ticket-N" would have the escalation silently replace the assignment
     * notice in the tray, which is how a technician ends up believing they were
     * never told about the job in the first place.
     */
    public static function sendTicketEscalated(
        int $tenantId,
        int $employeeId,
        int $ticketId,
        string $ticketNumber,
        int $level,
        string $reason = '',
    ): int {
        if (!self::isConfigured() || $employeeId <= 0 || $ticketId <= 0) return 0;

        $reason = trim($reason);
        return self::sendToEmployee($tenantId, $employeeId, [
            'title' => 'Job escalated — level ' . $level,
            'body'  => $reason !== ''
                ? $reason
                : $ticketNumber . ' has passed its deadline and has been escalated.',
            'url'   => ($ticketNumber === 'Job' ? '/tech/jobs/' : '/tech/tickets/') . $ticketId,
            'tag'   => 'ticket-' . $ticketId . '-esc' . $level,
        ]);
    }

    /**
     * A notification whose only job is to prove the chain works.
     *
     * Returns the number of the employee's registered handsets that the push
     * service accepted it for — which is as far as this server can ever see.
     * Whether it then reached the phone is between the push service and the
     * handset, and the technician seeing it is the only real confirmation.
     */
    public static function sendTestNotification(int $tenantId, int $employeeId): int
    {
        if (!self::isConfigured() || $employeeId <= 0) return 0;

        return self::sendToEmployee($tenantId, $employeeId, [
            'title' => 'Notifications are working',
            'body'  => 'This is a test. New jobs will arrive like this, even with the app closed.',
            'url'   => '/tech',
            'tag'   => 'mptv-push-test',
        ]);
    }

    /**
     * Deliver one payload to every live handset registered to an employee.
     *
     * Returns how many endpoints accepted it, so a caller that wants to log or
     * report on delivery can. Never throws: a ticket must not fail to be
     * assigned because a phone is off, so every failure is logged and swallowed.
     */
    private static function sendToEmployee(int $tenantId, int $employeeId, array $payload): int
    {
        try {
            $subscriptions = Database::fetchAll(
                'SELECT id, endpoint, p256dh, auth_secret, server_key
                   FROM web_push_subscriptions
                  WHERE tenant_id = ? AND employee_id = ?',
                [$tenantId, $employeeId]
            );
        } catch (Throwable $e) {
            // The migration may be waiting to run during a rolling deployment.
            // 154 adds server_key, so fall back to the pre-154 column list
            // rather than losing every notification until it is applied.
            try {
                $subscriptions = Database::fetchAll(
                    'SELECT id, endpoint, p256dh, auth_secret
                       FROM web_push_subscriptions
                      WHERE tenant_id = ? AND employee_id = ?',
                    [$tenantId, $employeeId]
                );
            } catch (Throwable $inner) {
                error_log('[WebPush] subscription lookup failed: ' . $inner->getMessage());
                return 0;
            }
        }

        $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($json === false) return 0;

        $currentKey = (string)VAPID_PUBLIC_KEY;
        $delivered = 0;
        // Assignment happens inside a user's request on shared hosting, so the
        // whole fan-out is bounded: one unreachable push service must not hold
        // the office's Assign button for a minute while every handset times out.
        $deadline = microtime(true) + self::TOTAL_DELIVERY_BUDGET_SECONDS;

        foreach ($subscriptions as $subscription) {
            if (microtime(true) >= $deadline) {
                error_log('[WebPush] delivery budget exhausted; ' . count($subscriptions) . ' endpoint(s) queued');
                break;
            }

            // A subscription is bound to the application server key it was
            // created with. One minted against a previous VAPID key can never
            // be delivered to again, so delete it instead of spending a request
            // to be told 403 on every future assignment. NULL means the row
            // predates migration 154 — we do not know, so we still try.
            $boundKey = trim((string)($subscription['server_key'] ?? ''));
            if ($boundKey !== '' && !hash_equals($currentKey, $boundKey)) {
                self::forget($tenantId, (int)$subscription['id']);
                error_log('[WebPush] dropped a subscription bound to a previous VAPID key');
                continue;
            }

            try {
                $status = self::sendSubscription($subscription, $json);
                // Endpoint subscriptions are intentionally disposable. 410 is
                // how a browser says the app was uninstalled or permission was
                // revoked; keeping the row would make every future assignment
                // try a known-dead endpoint.
                if ($status === 404 || $status === 410) {
                    self::forget($tenantId, (int)$subscription['id']);
                } elseif ($status === 401 || $status === 403) {
                    // The push service refused the SENDER, not the endpoint —
                    // a wrong or unset VAPID pair. Deleting here would wipe every
                    // technician's handset over a config mistake, so say so loudly
                    // and keep the row.
                    error_log(
                        '[WebPush] push service rejected our VAPID credentials (HTTP ' . $status . '). '
                        . 'Check VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT in the deployment .env.'
                    );
                } elseif ($status < 200 || $status >= 300) {
                    error_log('[WebPush] push endpoint returned HTTP ' . $status);
                } else {
                    $delivered++;
                }
            } catch (Throwable $e) {
                error_log('[WebPush] delivery failed: ' . $e->getMessage());
            }
        }

        return $delivered;
    }

    private static function forget(int $tenantId, int $id): void
    {
        try {
            Database::execute(
                'DELETE FROM web_push_subscriptions WHERE id = ? AND tenant_id = ?',
                [$id, $tenantId]
            );
        } catch (Throwable $e) {
            error_log('[WebPush] could not prune subscription ' . $id . ': ' . $e->getMessage());
        }
    }

    private static function sendSubscription(array $subscription, string $payload): int
    {
        if (!function_exists('curl_init')) {
            throw new RuntimeException('PHP cURL is required for Web Push delivery');
        }

        $endpoint = trim((string)($subscription['endpoint'] ?? ''));
        $parts = parse_url($endpoint);
        if (!is_array($parts) || ($parts['scheme'] ?? '') !== 'https' || empty($parts['host'])) {
            throw new RuntimeException('Stored push endpoint is invalid');
        }

        // The endpoint host is attacker-controllable, so guard against SSRF
        // (internal hosts, cloud metadata) before any request leaves the server.
        self::assertPushHostAllowed((string)$parts['host']);

        $encrypted = self::encryptPayload(
            $payload,
            (string)($subscription['p256dh'] ?? ''),
            (string)($subscription['auth_secret'] ?? ''),
        );
        $audience = 'https://' . $parts['host'] . (isset($parts['port']) ? ':' . (int)$parts['port'] : '');
        $token = self::vapidToken($audience);

        $curl = curl_init($endpoint);
        if ($curl === false) throw new RuntimeException('Could not initialise push request');
        curl_setopt_array($curl, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $encrypted,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HEADER         => false,
            // Short on purpose: this runs inline in the request that assigned
            // the ticket, and TOTAL_DELIVERY_BUDGET_SECONDS caps the fan-out.
            CURLOPT_CONNECTTIMEOUT => 4,
            CURLOPT_TIMEOUT        => 8,
            CURLOPT_HTTPHEADER     => [
                'Content-Type: application/octet-stream',
                'Content-Encoding: aes128gcm',
                'TTL: ' . self::DEFAULT_TTL_SECONDS,
                'Urgency: high',
                'Authorization: vapid t=' . $token . ', k=' . VAPID_PUBLIC_KEY,
            ],
        ]);
        curl_exec($curl);
        $status = (int)curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        $error = curl_error($curl);
        curl_close($curl);
        if ($status === 0) throw new RuntimeException($error !== '' ? $error : 'Push endpoint did not respond');

        return $status;
    }

    /**
     * Refuse a push endpoint whose host is not a known provider or resolves to a
     * private/reserved address. Throws — never fatals — so sendToEmployee()
     * handles a rejection exactly as it does any other delivery failure.
     */
    private static function assertPushHostAllowed(string $host): void
    {
        $host = strtolower(rtrim($host, '.'));

        // Cheap allowlist first — the host must belong to a real push provider
        // before we spend a DNS lookup confirming where it points.
        $allowed = false;
        foreach (self::ALLOWED_PUSH_HOST_SUFFIXES as $suffix) {
            if (str_ends_with($host, $suffix)) {
                $allowed = true;
                break;
            }
        }
        if (!$allowed) {
            throw new RuntimeException('Push endpoint host is not on the allowlist');
        }

        // Resolve the host and reject if it has no public IP, or if any resolved
        // address is private/reserved/loopback/link-local (cloud metadata lives
        // at a link-local address).
        $ips = [];
        $ipv4 = gethostbyname($host);
        // gethostbyname() returns its input unchanged when resolution fails.
        if ($ipv4 !== $host && filter_var($ipv4, FILTER_VALIDATE_IP)) {
            $ips[] = $ipv4;
        }
        if (function_exists('dns_get_record')) {
            $records = @dns_get_record($host, DNS_A + DNS_AAAA);
            if (is_array($records)) {
                foreach ($records as $record) {
                    if (!empty($record['ip']))   $ips[] = (string)$record['ip'];
                    if (!empty($record['ipv6'])) $ips[] = (string)$record['ipv6'];
                }
            }
        }

        if ($ips === []) {
            throw new RuntimeException('Push endpoint host is not permitted');
        }
        foreach ($ips as $ip) {
            if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
                throw new RuntimeException('Push endpoint host is not permitted');
            }
        }
    }

    private static function encryptPayload(string $payload, string $subscriberKey, string $authSecret): string
    {
        $userPublic = self::base64UrlDecode($subscriberKey);
        $auth = self::base64UrlDecode($authSecret);
        if (strlen($userPublic) !== self::P256_PUBLIC_KEY_BYTES || $userPublic[0] !== "\x04" || strlen($auth) < 16) {
            throw new RuntimeException('Stored subscription keys are invalid');
        }
        if (!function_exists('openssl_pkey_new') || !function_exists('openssl_pkey_derive')) {
            throw new RuntimeException('OpenSSL EC support is required for Web Push delivery');
        }

        $subscriber = self::publicKeyResource($userPublic);
        $server = openssl_pkey_new([
            'private_key_type' => OPENSSL_KEYTYPE_EC,
            'curve_name'       => 'prime256v1',
        ]);
        if ($subscriber === false || $server === false) {
            throw new RuntimeException('Could not prepare Web Push encryption keys');
        }
        $details = openssl_pkey_get_details($server);
        $x = $details['ec']['x'] ?? null;
        $y = $details['ec']['y'] ?? null;
        // OpenSSL hands back each coordinate as a big-endian integer with its
        // leading zero bytes dropped, so about one key in 128 has an X or a Y of
        // 31 bytes or fewer. Demanding exactly 32 threw "Could not read the Web
        // Push server key" for those and the notification was lost — a technician
        // simply never heard about that job. The uncompressed point is fixed
        // width (0x04 | X | Y, 65 bytes), so a short coordinate is left-padded
        // with zeros, as cli/generate_vapid_keys.php already does.
        if (!is_string($x) || !is_string($y) || strlen($x) > 32 || strlen($y) > 32) {
            throw new RuntimeException('Could not read the Web Push server key');
        }
        $x = str_pad($x, 32, "\x00", STR_PAD_LEFT);
        $y = str_pad($y, 32, "\x00", STR_PAD_LEFT);
        $serverPublic = "\x04" . $x . $y;

        $sharedSecret = openssl_pkey_derive($subscriber, $server, 32);
        if ($sharedSecret === false || strlen($sharedSecret) !== 32) {
            throw new RuntimeException('Could not derive the Web Push shared secret');
        }

        // RFC 8291: bind the ECDH secret to the browser's auth secret and both
        // public keys, then RFC 8188 derives an AES-GCM key for this payload.
        $prk = self::hkdfExtract($auth, $sharedSecret);
        $ikm = self::hkdfExpand(
            $prk,
            "WebPush: info\0" . $userPublic . $serverPublic,
            32,
        );
        $salt = random_bytes(16);
        $contentPrk = self::hkdfExtract($salt, $ikm);
        $cek = self::hkdfExpand($contentPrk, "Content-Encoding: aes128gcm\0", 16);
        $nonce = self::hkdfExpand($contentPrk, "Content-Encoding: nonce\0", 12);

        $tag = '';
        $ciphertext = openssl_encrypt($payload . "\x02", 'aes-128-gcm', $cek, OPENSSL_RAW_DATA, $nonce, $tag);
        if ($ciphertext === false || strlen($tag) !== 16) {
            throw new RuntimeException('Could not encrypt Web Push payload');
        }

        return $salt
            . pack('N', self::PUSH_RECORD_SIZE)
            . chr(self::P256_PUBLIC_KEY_BYTES)
            . $serverPublic
            . $ciphertext
            . $tag;
    }

    private static function vapidToken(string $audience): string
    {
        $privatePem = self::base64UrlDecode((string)VAPID_PRIVATE_KEY);
        $private = openssl_pkey_get_private($privatePem);
        if ($private === false) throw new RuntimeException('VAPID private key is invalid');

        $header = self::base64UrlEncode(json_encode(['typ' => 'JWT', 'alg' => 'ES256'], JSON_THROW_ON_ERROR));
        $claims = self::base64UrlEncode(json_encode([
            'aud' => $audience,
            'exp' => time() + (12 * 60 * 60),
            'sub' => defined('VAPID_SUBJECT') && trim((string)VAPID_SUBJECT) !== ''
                ? (string)VAPID_SUBJECT
                : 'mailto:support@kynetropo.com',
        ], JSON_THROW_ON_ERROR));
        $signed = $header . '.' . $claims;
        if (!openssl_sign($signed, $derSignature, $private, OPENSSL_ALGO_SHA256)) {
            throw new RuntimeException('Could not sign VAPID token');
        }

        return $signed . '.' . self::base64UrlEncode(self::derEcdsaToJose($derSignature));
    }

    private static function publicKeyResource(string $raw)
    {
        // ASN.1 SubjectPublicKeyInfo prefix for a P-256 uncompressed key.
        $der = hex2bin('3059301306072A8648CE3D020106082A8648CE3D030107034200') . $raw;
        $pem = "-----BEGIN PUBLIC KEY-----\n"
            . chunk_split(base64_encode($der), 64, "\n")
            . "-----END PUBLIC KEY-----\n";
        return openssl_pkey_get_public($pem);
    }

    private static function hkdfExtract(string $salt, string $ikm): string
    {
        return hash_hmac('sha256', $ikm, $salt, true);
    }

    private static function hkdfExpand(string $prk, string $info, int $length): string
    {
        $output = '';
        $previous = '';
        for ($counter = 1; strlen($output) < $length; $counter++) {
            $previous = hash_hmac('sha256', $previous . $info . chr($counter), $prk, true);
            $output .= $previous;
        }
        return substr($output, 0, $length);
    }

    private static function derEcdsaToJose(string $der): string
    {
        $offset = 0;
        if (($der[$offset++] ?? '') !== "\x30") throw new RuntimeException('Invalid ECDSA signature');
        self::readDerLength($der, $offset);
        if (($der[$offset++] ?? '') !== "\x02") throw new RuntimeException('Invalid ECDSA signature');
        $rLength = self::readDerLength($der, $offset);
        $r = substr($der, $offset, $rLength);
        $offset += $rLength;
        if (($der[$offset++] ?? '') !== "\x02") throw new RuntimeException('Invalid ECDSA signature');
        $sLength = self::readDerLength($der, $offset);
        $s = substr($der, $offset, $sLength);

        $r = ltrim($r, "\x00");
        $s = ltrim($s, "\x00");
        if (strlen($r) > 32 || strlen($s) > 32) throw new RuntimeException('Invalid ECDSA signature length');
        return str_pad($r, 32, "\x00", STR_PAD_LEFT) . str_pad($s, 32, "\x00", STR_PAD_LEFT);
    }

    private static function readDerLength(string $data, int &$offset): int
    {
        $first = ord($data[$offset++] ?? "\0");
        if (($first & 0x80) === 0) return $first;
        $bytes = $first & 0x7f;
        if ($bytes < 1 || $bytes > 4 || strlen($data) < $offset + $bytes) {
            throw new RuntimeException('Invalid DER length');
        }
        $length = 0;
        for ($i = 0; $i < $bytes; $i++) {
            $length = ($length << 8) | ord($data[$offset++]);
        }
        return $length;
    }

    private static function isP256PublicKey(string $encoded): bool
    {
        try {
            $raw = self::base64UrlDecode($encoded);
            return strlen($raw) === self::P256_PUBLIC_KEY_BYTES && $raw[0] === "\x04";
        } catch (Throwable) {
            return false;
        }
    }

    private static function base64UrlEncode(string $value): string
    {
        return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
    }

    private static function base64UrlDecode(string $value): string
    {
        $value = trim($value);
        if ($value === '' || preg_match('/[^A-Za-z0-9_-]/', $value)) {
            throw new RuntimeException('Invalid base64url value');
        }
        $decoded = base64_decode(strtr($value, '-_', '+/') . str_repeat('=', (4 - strlen($value) % 4) % 4), true);
        if ($decoded === false) throw new RuntimeException('Invalid base64url value');
        return $decoded;
    }
}
