<?php
declare(strict_types=1);

/**
 * The devices a login is signed in on (ADR-84). One refresh-token row is one
 * device; its `device_id` survives every renewal. A login may be signed in on
 * `devices_per_login` devices at once (2 when the setting is unset) — a further
 * device signs in only after the person picks one of those to sign out.
 */
final class Devices
{
    /** Why a device was signed out to make room for another one. */
    public const REPLACED = 'new_device';

    public static function limit(): int
    {
        return max(1, (int)Settings::get('devices_per_login', '2'));
    }

    /** The devices signed in now, oldest activity first. */
    public static function active(int $userId): array
    {
        return Database::fetchAll(
            'SELECT device_id, user_agent, signed_in_at, last_used_at
               FROM refresh_tokens
              WHERE user_id = ? AND revoked_at IS NULL AND expires_at > NOW()
              ORDER BY COALESCE(last_used_at, created_at), id',
            [$userId]
        );
    }

    /** What the sign-in screen shows: no tokens, no IPs. */
    public static function forDisplay(array $rows): array
    {
        return array_map(fn(array $r) => [
            'device_id'      => (string)$r['device_id'],
            'label'          => self::label($r['user_agent'] ?? null),
            'signed_in_at'   => $r['signed_in_at'],
            'last_active_at' => $r['last_used_at'] ?? $r['signed_in_at'],
        ], $rows);
    }

    /** Marks one device signed out (its next request is told why). True when it was signed in. */
    public static function signOut(int $userId, string $deviceId, string $reason): bool
    {
        return Database::execute(
            'UPDATE refresh_tokens SET revoked_at = NOW(), revoked_reason = ?
              WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL AND expires_at > NOW()',
            [$reason, $userId, $deviceId]
        ) > 0;
    }

    /** "Chrome on Windows", "Safari on iPhone" … from the browser's User-Agent. */
    public static function label(?string $ua): string
    {
        $ua = (string)$ua;
        $browser = match (true) {
            str_contains($ua, 'Edg/')            => 'Edge',
            str_contains($ua, 'OPR/')            => 'Opera',
            str_contains($ua, 'SamsungBrowser/') => 'Samsung Internet',
            str_contains($ua, 'Firefox/'), str_contains($ua, 'FxiOS/') => 'Firefox',
            str_contains($ua, 'CriOS/'), str_contains($ua, 'Chrome/') => 'Chrome',
            str_contains($ua, 'Safari/')         => 'Safari',
            default                              => '',
        };
        $os = match (true) {
            str_contains($ua, 'iPhone')    => 'iPhone',
            str_contains($ua, 'iPad')      => 'iPad',
            str_contains($ua, 'Android')   => 'Android phone',
            str_contains($ua, 'Windows')   => 'Windows',
            str_contains($ua, 'Macintosh') => 'Mac',
            str_contains($ua, 'CrOS')      => 'Chromebook',
            str_contains($ua, 'Linux')     => 'Linux',
            default                        => '',
        };
        if ($browser !== '' && $os !== '') return "$browser on $os";
        return $browser !== '' ? $browser : ($os !== '' ? $os : 'Unknown device');
    }
}
