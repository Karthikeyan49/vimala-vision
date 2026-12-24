<?php
declare(strict_types=1);

/**
 * The audit trail (§41). Written INSIDE the caller's transaction wherever the
 * change itself is, so a rolled-back change leaves no audit row and a committed
 * one always has one.
 */
final class Audit
{
    public const REDACTED = '[REDACTED]';

    /** Key patterns whose values must never appear in audit trails (D-37 / D-43). */
    private const SECRET_KEY_RE = '/(password|passphrase|secret|token|api_?key|access_?key|private_?key|encrypted|credential|authorization|auth_?header|bearer|webhook_?key|cookie)/i';

    public static function log(?Request $request, string $action, ?string $entity = null, ?int $entityId = null, mixed $old = null, mixed $new = null, ?int $actorUserId = null): void
    {
        $uid = $actorUserId ?? (isset($request?->user['user_id']) ? (int)$request->user['user_id'] : null);
        $safeOld = $old === null ? null : self::redact($old);
        $safeNew = $new === null ? null : self::redact($new);
        Database::execute(
            'INSERT INTO audit_log (user_id, action, entity, entity_id, old_value, new_value, ip_address, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NOW())',
            [
                $uid,
                $action,
                $entity,
                $entityId,
                $safeOld === null ? null : self::encode($safeOld),
                $safeNew === null ? null : self::encode($safeNew),
                $request?->ip(),
            ]
        );
    }

    /** Record an audit entry attributed to an explicit authenticated actor (e.g. login after password verification). */
    public static function logForUser(?Request $request, int $actorUserId, string $action, ?string $entity = null, ?int $entityId = null, mixed $old = null, mixed $new = null): void
    {
        self::log($request, $action, $entity, $entityId, $old, $new, $actorUserId > 0 ? $actorUserId : null);
    }

    /** Shared redaction contract for all audit writers and readers (D-37, D-43). */
    public static function redact(mixed $value): mixed
    {
        if (is_array($value)) {
            $out = [];
            foreach ($value as $k => $v) {
                if (is_string($k) && self::isSensitiveKey($k)) {
                    if ($v === null || $v === '') {
                        $out[$k] = $v;
                    } elseif ($k === 'password' && $v === 'reset') {
                        $out[$k] = 'reset';
                    } else {
                        $out[$k] = self::REDACTED;
                    }
                } else {
                    $out[$k] = self::redact($v);
                }
            }
            return $out;
        }
        return $value;
    }

    /** Redact a stored JSON string on read so legacy rows never leak secrets either. */
    public static function redactJsonString(?string $raw): ?string
    {
        if ($raw === null || $raw === '') return $raw;
        $decoded = json_decode($raw, true);
        if (json_last_error() !== JSON_ERROR_NONE || !is_array($decoded)) return $raw;
        return self::encode(self::redact($decoded));
    }

    /** Structured field-level diff [{field, from, to}] from redacted old/new JSON blobs for audit reads. */
    public static function structuredDiff(?string $oldRaw, ?string $newRaw): array
    {
        $old = ($oldRaw !== null && $oldRaw !== '') ? json_decode($oldRaw, true) : null;
        $new = ($newRaw !== null && $newRaw !== '') ? json_decode($newRaw, true) : null;
        if (!is_array($old) && !is_array($new)) return [];
        $oldArr = is_array($old) ? self::redact($old) : [];
        $newArr = is_array($new) ? self::redact($new) : [];
        $keys = array_values(array_unique(array_merge(array_keys($oldArr), array_keys($newArr))));
        $out = [];
        foreach ($keys as $k) {
            $from = array_key_exists($k, $oldArr) ? $oldArr[$k] : null;
            $to = array_key_exists($k, $newArr) ? $newArr[$k] : null;
            $out[] = ['field' => (string)$k, 'from' => $from, 'to' => $to];
        }
        return $out;
    }

    public static function isSensitiveKey(string $key): bool
    {
        return (bool)preg_match(self::SECRET_KEY_RE, $key);
    }

    /** Permission refusals. Never allowed to break the response it is logging. */
    public static function denied(Request $request, string $needed): void
    {
        try {
            self::log($request, 'permission_denied', 'auth', null, null, [
                'needed' => $needed,
                'path'   => $request->path(),
                'method' => $request->method(),
            ]);
        } catch (Throwable $e) {
            error_log('[Audit] denial log failed: ' . $e->getMessage());
        }
    }

    /**
     * Only the fields that changed, for an edit — so the log says what moved
     * instead of dumping two whole rows.
     *
     * @return array{0:array,1:array} [old subset, new subset]
     */
    public static function diff(array $before, array $after): array
    {
        $old = [];
        $new = [];
        foreach ($after as $k => $v) {
            $prev = $before[$k] ?? null;
            if ((string)$prev !== (string)$v) {
                $old[$k] = $prev;
                $new[$k] = $v;
            }
        }
        return [$old, $new];
    }

    private static function encode(mixed $value): string
    {
        return is_string($value) ? $value : (string)json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    }
}
