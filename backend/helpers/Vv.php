<?php
declare(strict_types=1);

/**
 * Small shared pieces for Vimala Vision's own screens: reading and checking what a form sends, dates, money,
 * the service filter, and one way to run a save inside a transaction.
 */
final class Vv
{
    /** The four providers. The header's service button and every connection use these words. */
    public const SERVICES = ['RailWire', 'BSNL', 'TIC', 'TCCL'];

    // ── Who is asking ─────────────────────────────────────────────────────────

    public static function tenant(): int { return Database::tenantId(); }

    public static function userId(Request $r): ?int { return ((int)($r->user['user_id'] ?? 0)) ?: null; }

    /** Name of the signed-in person, for history lines. */
    public static function userName(Request $r): string { return Mptv::actorName($r); }

    public static function isOwner(Request $r): bool { return ($r->user['user_type'] ?? '') === 'admin'; }

    /** May this login use this module (`edit` = change things)? The owner may use everything. */
    public static function may(Request $r, string $module, string $level = 'view'): bool
    {
        if (self::isOwner($r)) return true;
        $role = AdminMiddleware::mptvRole($r);
        if ($role === null) return false;
        $have = StaffAccess::levelForUser((int)self::userId($r), $role, $module);
        return $have === 'edit' || ($level === 'view' && $have === 'view');
    }

    public static function mayAny(Request $r, array $modules, string $level = 'view'): bool
    {
        foreach ($modules as $m) if (self::may($r, $m, $level)) return true;
        return false;
    }

    /** The staff record behind this login. The owner's login may have none. */
    public static function employeeId(Request $r): ?int
    {
        static $cache = [];
        $uid = (int)self::userId($r);
        if (!$uid) return null;
        if (!array_key_exists($uid, $cache)) {
            $row = Database::fetch("SELECT id FROM employees WHERE user_id = ? AND tenant_id = ? AND status = 'active' LIMIT 1", [$uid, self::tenant()]);
            $cache[$uid] = $row ? (int)$row['id'] : null;
        }
        return $cache[$uid];
    }

    // ── What the form sent. Each reader stops with a clear message on the field itself. ─────────────────────

    public static function fail(string $field, string $message): never
    {
        Response::error($message, 422, [$field => $message]);
    }

    public static function text(array $b, string $key, string $label, int $max = 255, bool $required = false): string
    {
        $v = $b[$key] ?? '';
        if (is_array($v) || is_bool($v)) self::fail($key, "$label is not valid");
        $v = trim((string)$v);
        if ($v === '' && $required) self::fail($key, "$label is needed");
        if (mb_strlen($v) > $max) self::fail($key, "$label can have at most $max letters");
        return $v;
    }

    /** @return int|null null when left empty */
    public static function id(array $b, string $key, string $label, bool $required = false): ?int
    {
        $v = $b[$key] ?? null;
        if ($v === null || $v === '' || $v === 0 || $v === '0') {
            if ($required) self::fail($key, "Choose $label");
            return null;
        }
        if (filter_var($v, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]) === false) self::fail($key, "Choose $label");
        return (int)$v;
    }

    /** Rupees, two decimals at most, never negative. */
    public static function money(array $b, string $key, string $label, bool $required = false, float $min = 0.0): float
    {
        $v = $b[$key] ?? '';
        if ($v === '' || $v === null) {
            if ($required) self::fail($key, "$label is needed");
            return 0.0;
        }
        if (is_array($v) || !preg_match('/^\d{1,10}(\.\d{1,2})?$/', trim((string)$v))) self::fail($key, "$label must be an amount like 450 or 450.50");
        $n = (float)$v;
        if ($n < $min || ($required && $n <= 0)) self::fail($key, "$label must be more than " . ($min > 0 ? $min : 0));
        return round($n, 2);
    }

    public static function number(array $b, string $key, string $label, float $min = 0, float $max = 999999, bool $required = true): ?float
    {
        $v = $b[$key] ?? '';
        if ($v === '' || $v === null) {
            if ($required) self::fail($key, "$label is needed");
            return null;
        }
        if (!is_numeric($v) || !is_finite((float)$v) || (float)$v < $min || (float)$v > $max) self::fail($key, "$label must be from $min to $max");
        return (float)$v;
    }

    /** A date as YYYY-MM-DD, or null when left empty. */
    public static function date(array $b, string $key, string $label, bool $required = false): ?string
    {
        $v = trim((string)(is_scalar($b[$key] ?? '') ? ($b[$key] ?? '') : ''));
        if ($v === '') {
            if ($required) self::fail($key, "$label is needed");
            return null;
        }
        if (!self::isDate($v)) self::fail($key, "$label is not a date");
        return $v;
    }

    /** A date on which something already happened. */
    public static function pastDate(array $b, string $key, string $label): string
    {
        $d = self::date($b, $key, $label) ?? date('Y-m-d');
        if ($d > date('Y-m-d')) self::fail($key, "$label cannot be after today");
        return $d;
    }

    public static function oneOf(array $b, string $key, string $label, array $allowed, ?string $default = null): string
    {
        $v = (string)(is_scalar($b[$key] ?? '') ? ($b[$key] ?? '') : '');
        if ($v === '' && $default !== null) return $default;
        if (!in_array($v, $allowed, true)) self::fail($key, "Choose $label");
        return $v;
    }

    public static function flag(array $b, string $key): bool { return !empty($b[$key]) && $b[$key] !== 'false' && $b[$key] !== '0'; }

    public static function phone(array $b, string $key, string $label, bool $required = false): string
    {
        $raw = self::text($b, $key, $label, 30, $required);
        if ($raw === '') return '';
        $n = Phone::normalise($raw);
        if (!Phone::isValid($n)) self::fail($key, "$label must have 10 digits");
        return $n;
    }

    /** @return array{0:?float,1:?float} */
    public static function latLng(array $b): array
    {
        $lat = $b['latitude'] ?? null; $lng = $b['longitude'] ?? null;
        if (($lat === null || $lat === '') && ($lng === null || $lng === '')) return [null, null];
        if (!is_numeric($lat) || !is_numeric($lng) || abs((float)$lat) > 90 || abs((float)$lng) > 180) self::fail('latitude', 'The map location is not valid');
        if (abs((float)$lat) < 0.0001 && abs((float)$lng) < 0.0001) return [null, null];
        return [round((float)$lat, 7), round((float)$lng, 7)];
    }

    // ── Dates ─────────────────────────────────────────────────────────────────

    public static function isDate(string $v): bool
    {
        $d = DateTimeImmutable::createFromFormat('!Y-m-d', $v);
        return $d !== false && $d->format('Y-m-d') === $v && $v >= '1950-01-01' && $v <= '2099-12-31';
    }

    /** One month after 31 January is 28 (or 29) February, not 3 March. */
    public static function addMonths(string $date, int $months): string
    {
        $d = new DateTimeImmutable($date);
        $first = $d->modify('first day of this month')->modify(($months >= 0 ? '+' : '') . $months . ' months');
        return $first->setDate((int)$first->format('Y'), (int)$first->format('n'), min((int)$d->format('j'), (int)$first->format('t')))->format('Y-m-d');
    }

    public static function addDays(string $date, int $days): string
    {
        return (new DateTimeImmutable($date))->modify(($days >= 0 ? '+' : '') . $days . ' days')->format('Y-m-d');
    }

    public static function days(string $from, string $to): int
    {
        return (int)(new DateTimeImmutable($from))->diff(new DateTimeImmutable($to))->format('%r%a');
    }

    /** DD-MM-YYYY, as dates are written everywhere. */
    public static function show(?string $date): string { return $date ? date('d-m-Y', strtotime($date)) : ''; }

    /**
     * From and To of a report or a list filter. Left empty: this month so far.
     * @return array{0:string,1:string}
     */
    public static function range(Request $r, ?string $from = null, ?string $to = null): array
    {
        $f = (string)$r->query('from', ''); $t = (string)$r->query('to', '');
        $f = self::isDate($f) ? $f : ($from ?? date('Y-m-01'));
        $t = self::isDate($t) ? $t : ($to ?? date('Y-m-d'));
        return $f <= $t ? [$f, $t] : [$t, $f];
    }

    /** ₹1,23,456.00 for messages. Screens format for themselves. */
    public static function inr(float $n): string
    {
        $s = number_format(abs($n), 2, '.', ''); [$i, $d] = explode('.', $s);
        $last = substr($i, -3); $rest = substr($i, 0, -3);
        if ($rest !== '') $rest = preg_replace('/\B(?=(\d{2})+(?!\d))/', ',', $rest) . ',';
        return ($n < 0 ? '-' : '') . '₹' . $rest . $last . '.' . $d;
    }

    // ── Service filter ────────────────────────────────────────────────────────

    /** The service chosen in the header, or null for all. A made-up name is refused rather than shown as everything. */
    public static function service(Request $r): ?string
    {
        $v = trim((string)$r->query('service', ''));
        if ($v === '' || $v === 'all') return null;
        foreach (self::SERVICES as $s) if (strcasecmp($s, $v) === 0) return $s;
        Response::error('Unknown service', 422);
    }

    /** Adds " AND <column> = ?" when a service is chosen. */
    public static function byService(Request $r, string $column, string &$where, array &$params): void
    {
        if ($s = self::service($r)) { $where .= " AND $column = ?"; $params[] = $s; }
    }

    // ── Saving ────────────────────────────────────────────────────────────────

    /** Everything in $work is saved together, or nothing is. */
    public static function save(callable $work): mixed
    {
        $pdo = Database::getInstance();
        if ($pdo->inTransaction()) return $work();
        $pdo->beginTransaction();
        try {
            $out = $work();
            $pdo->commit();
            return $out;
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            throw $e;
        }
    }

    /** Reads one row and holds it until the save ends, so two people cannot change it at once. */
    public static function lock(string $table, int $id, string $what): array
    {
        $row = Database::fetch("SELECT * FROM `$table` WHERE id = ? AND tenant_id = ? FOR UPDATE", [$id, self::tenant()]);
        if (!$row) Response::error("$what not found", 404);
        return $row;
    }

    public static function find(string $table, int $id, string $what): array
    {
        $row = Database::fetch("SELECT * FROM `$table` WHERE id = ? AND tenant_id = ?", [$id, self::tenant()]);
        if (!$row) Response::error("$what not found", 404);
        return $row;
    }

    /** Who changed what, for money, stock and customer records. */
    public static function audit(Request $r, string $action, string $table, ?int $id, mixed $old = null, mixed $new = null): void
    {
        $json = static fn(mixed $v): ?string => $v === null ? null : (is_string($v) ? $v : json_encode($v, JSON_UNESCAPED_UNICODE));
        Database::execute(
            'INSERT INTO audit_log (user_id, action, table_name, record_id, old_value, new_value, ip_address, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())',
            [self::userId($r), $action, $table, $id, $json($old), $json($new), $r->ip()]
        );
    }

    /**
     * Something the person should look at once more before it is saved. The screen shows it with "Continue anyway",
     * which sends the same form with `confirm`.
     */
    public static function warn(array $b, string $message): void
    {
        if (!self::flag($b, 'confirm')) Response::warning($message);
    }

    // ── Settings ──────────────────────────────────────────────────────────────

    public static function setting(string $key, string $default = ''): string
    {
        $row = Database::fetch('SELECT setting_value FROM settings WHERE tenant_id = ? AND setting_key = ? LIMIT 1', [self::tenant(), $key]);
        $v = trim((string)($row['setting_value'] ?? ''));
        return $v === '' ? $default : $v;
    }

    public static function setSetting(string $key, string $value): void
    {
        Database::execute(
            'INSERT INTO settings (tenant_id, setting_key, setting_value) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)',
            [self::tenant(), $key, $value]
        );
    }

    /** Numbers of the tabs over a list: ['active' => 12, ...]. */
    public static function counts(array $rows, string $key = 'k', string $n = 'n'): array
    {
        $out = [];
        foreach ($rows as $r) $out[(string)$r[$key]] = (int)$r[$n];
        return $out;
    }

    public static function like(string $term): string
    {
        return '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $term) . '%';
    }
}
