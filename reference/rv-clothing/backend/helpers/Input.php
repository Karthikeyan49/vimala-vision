<?php
declare(strict_types=1);

/**
 * Small, strict input readers so every controller validates the same way.
 * Each returns a clean value or records a field error on the collector; call
 * $in->done() to throw one 422 listing every problem at once.
 *
 *   $in = new Input($request->body());
 *   $name  = $in->str('name', required: true, max: 120);
 *   $date  = $in->date('order_date', required: true);
 *   $ids   = $in->ids('item_ids', required: true);
 *   $in->done();
 *
 * Text is stored as typed (UTF-8). It is never rendered as HTML — React escapes
 * on output and no page uses dangerouslySetInnerHTML — so there is no
 * entity-encoding on save (which would double-encode on every edit).
 */
final class Input
{
    private array $errors = [];

    public function __construct(private readonly array $data) {}

    public function has(string $key): bool
    {
        return array_key_exists($key, $this->data);
    }

    public function raw(string $key): mixed
    {
        return $this->data[$key] ?? null;
    }

    public function str(string $key, bool $required = false, int $max = 255, ?string $label = null): ?string
    {
        $v = $this->data[$key] ?? null;
        if (is_int($v) || is_float($v)) $v = (string)$v;
        if ($v !== null && !is_string($v)) { $this->fail($key, ($label ?? $key) . ' must be text'); return null; }
        $v = $v === null ? null : trim(str_replace("\0", '', $v));
        if ($v === null || $v === '') {
            if ($required) $this->fail($key, ($label ?? self::label($key)) . ' is required');
            return null;
        }
        if (mb_strlen($v) > $max) { $this->fail($key, ($label ?? self::label($key)) . " must be at most $max characters"); return null; }
        return $v;
    }

    public function int(string $key, bool $required = false, int $min = PHP_INT_MIN, int $max = PHP_INT_MAX, ?string $label = null): ?int
    {
        $v = $this->data[$key] ?? null;
        if ($v === null || $v === '') {
            if ($required) $this->fail($key, ($label ?? self::label($key)) . ' is required');
            return null;
        }
        if (is_bool($v) || filter_var($v, FILTER_VALIDATE_INT) === false) { $this->fail($key, ($label ?? self::label($key)) . ' must be a whole number'); return null; }
        $v = (int)$v;
        if ($v < $min || $v > $max) { $this->fail($key, ($label ?? self::label($key)) . " must be between $min and $max"); return null; }
        return $v;
    }

    /** Positive money with at most 2 decimals, returned as a float rounded to paise. */
    public function money(string $key, bool $required = false, bool $allowZero = false, float $max = 9999999.99, ?string $label = null): ?float
    {
        $v = $this->data[$key] ?? null;
        if ($v === null || $v === '') {
            if ($required) $this->fail($key, ($label ?? self::label($key)) . ' is required');
            return null;
        }
        if (is_bool($v) || !is_numeric($v) || !preg_match('/^\d+(\.\d{1,2})?$/', (string)$v)) {
            $this->fail($key, ($label ?? self::label($key)) . ' must be an amount like 250 or 250.50');
            return null;
        }
        $f = round((float)$v, 2);
        if ($f < 0 || (!$allowZero && $f == 0.0) || $f > $max) { $this->fail($key, ($label ?? self::label($key)) . ' is out of range'); return null; }
        return $f;
    }

    /** Stock quantity, up to 3 decimals, > 0 unless allowNegative (adjustments). */
    public function qty(string $key, bool $required = false, bool $allowNegative = false, ?string $label = null): ?float
    {
        $v = $this->data[$key] ?? null;
        if ($v === null || $v === '') {
            if ($required) $this->fail($key, ($label ?? self::label($key)) . ' is required');
            return null;
        }
        if (is_bool($v) || !is_numeric($v) || !preg_match('/^-?\d+(\.\d{1,3})?$/', (string)$v)) {
            $this->fail($key, ($label ?? self::label($key)) . ' must be a number (max 3 decimals)');
            return null;
        }
        $f = round((float)$v, 3);
        if ($f == 0.0 || (!$allowNegative && $f < 0) || abs($f) > 99999999) { $this->fail($key, ($label ?? self::label($key)) . ' is out of range'); return null; }
        return $f;
    }

    /** A number ≥ $min with at most 3 decimals; zero allowed (rejected 0, returned 0). */
    public function num(string $key, bool $required = false, float $min = 0, float $max = 99999999, ?string $label = null): ?float
    {
        $v = $this->data[$key] ?? null;
        if ($v === null || $v === '') {
            if ($required) $this->fail($key, ($label ?? self::label($key)) . ' is required');
            return null;
        }
        if (is_bool($v) || !is_numeric($v) || !preg_match('/^-?\d+(\.\d{1,3})?$/', (string)$v)) {
            $this->fail($key, ($label ?? self::label($key)) . ' must be a number (max 3 decimals)');
            return null;
        }
        $f = round((float)$v, 3);
        if ($f < $min || $f > $max) { $this->fail($key, ($label ?? self::label($key)) . ' is out of range'); return null; }
        return $f;
    }

    /** A list of row objects for a line grid; each is validated by the caller with its own Input. */
    public function rows(string $key, bool $required = false, int $maxCount = 500, ?string $label = null): array
    {
        $v = $this->data[$key] ?? null;
        if ($v === null || $v === []) {
            if ($required) $this->fail($key, 'Add at least one ' . ($label ?? 'line'));
            return [];
        }
        if (!is_array($v) || !array_is_list($v)) { $this->fail($key, ($label ?? self::label($key)) . ' must be a list'); return []; }
        if (count($v) > $maxCount) { $this->fail($key, "At most $maxCount lines at a time"); return []; }
        foreach ($v as $row) {
            if (!is_array($row)) { $this->fail($key, 'Each ' . ($label ?? 'line') . ' must be an object'); return []; }
        }
        return $v;
    }

    /** Merge a nested Input's errors under "key.index.field". */
    public function absorb(Input $inner, string $prefix): void
    {
        foreach ($inner->errors() as $k => $m) {
            $this->fail("$prefix.$k", $m);
        }
    }

    /** A real calendar date, Y-m-d. */
    public function date(string $key, bool $required = false, ?string $label = null, int $minYear = 2000): ?string
    {
        $v = $this->data[$key] ?? null;
        if ($v === null || $v === '') {
            if ($required) $this->fail($key, ($label ?? self::label($key)) . ' is required');
            return null;
        }
        $d = is_string($v) ? DateTimeImmutable::createFromFormat('!Y-m-d', $v) : false;
        if (!$d || $d->format('Y-m-d') !== $v || (int)$d->format('Y') < $minYear || (int)$d->format('Y') > 2100) {
            $this->fail($key, ($label ?? self::label($key)) . ' must be a valid date (YYYY-MM-DD)');
            return null;
        }
        return $v;
    }

    /** Y-m-d H:i:s or Y-m-d\TH:i; null → caller uses NOW(). Future beyond 1 day refused unless $allowFuture (an expected return). */
    public function datetime(string $key, bool $required = false, ?string $label = null, bool $allowFuture = false): ?string
    {
        $v = $this->data[$key] ?? null;
        if ($v === null || $v === '') {
            if ($required) $this->fail($key, ($label ?? self::label($key)) . ' is required');
            return null;
        }
        $v = is_string($v) ? str_replace('T', ' ', $v) : '';
        foreach (['!Y-m-d H:i:s', '!Y-m-d H:i', '!Y-m-d'] as $fmt) {
            $d = DateTimeImmutable::createFromFormat($fmt, $v);
            if ($d && $d->format(substr($fmt, 1)) === $v) {
                if (!$allowFuture && $d->getTimestamp() > time() + 86400) { $this->fail($key, ($label ?? self::label($key)) . ' cannot be in the future'); return null; }
                return $d->format('Y-m-d H:i:s');
            }
        }
        $this->fail($key, ($label ?? self::label($key)) . ' must be a valid date and time');
        return null;
    }

    public function bool(string $key, bool $default = false): bool
    {
        $v = $this->data[$key] ?? null;
        if ($v === null || $v === '') return $default;
        if (is_bool($v)) return $v;
        return in_array(strtolower((string)$v), ['1', 'true', 'yes', 'on'], true);
    }

    public function enum(string $key, array $allowed, bool $required = false, ?string $default = null, ?string $label = null): ?string
    {
        $v = $this->data[$key] ?? null;
        if ($v === null || $v === '') {
            if ($required) $this->fail($key, ($label ?? self::label($key)) . ' is required');
            return $default;
        }
        if (!is_string($v) || !in_array($v, $allowed, true)) { $this->fail($key, ($label ?? self::label($key)) . ' is not a valid choice'); return null; }
        return $v;
    }

    /** A list of positive integer ids, de-duplicated, capped. */
    public function ids(string $key, bool $required = false, int $maxCount = 500, ?string $label = null): array
    {
        $v = $this->data[$key] ?? null;
        if ($v === null || $v === '' || $v === []) {
            if ($required) $this->fail($key, 'Select at least one ' . ($label ?? 'item'));
            return [];
        }
        if (!is_array($v)) { $this->fail($key, ($label ?? self::label($key)) . ' must be a list'); return []; }
        $out = [];
        foreach ($v as $id) {
            if (is_bool($id) || filter_var($id, FILTER_VALIDATE_INT) === false || (int)$id <= 0) { $this->fail($key, 'Invalid id in ' . ($label ?? $key)); return []; }
            $out[(int)$id] = (int)$id;
        }
        if (count($out) > $maxCount) { $this->fail($key, "At most $maxCount at a time"); return []; }
        return array_values($out);
    }

    /** Indian mobile, normalised to 10 digits. */
    public function phone(string $key, bool $required = false, ?string $label = null): ?string
    {
        $v = $this->data[$key] ?? null;
        $v = is_string($v) || is_int($v) ? trim((string)$v) : '';
        if ($v === '') {
            if ($required) $this->fail($key, ($label ?? self::label($key)) . ' is required');
            return null;
        }
        if (!Phone::isValid($v)) { $this->fail($key, ($label ?? self::label($key)) . ' must be a 10-digit mobile number starting 6-9'); return null; }
        return Phone::normalise($v);
    }

    public function fail(string $key, string $message): void
    {
        $this->errors[$key] ??= $message;
    }

    public function errors(): array
    {
        return $this->errors;
    }

    /** Throw one 422 with every collected field error. */
    public function done(): void
    {
        if ($this->errors) {
            throw AppException::validation($this->errors);
        }
    }

    private static function label(string $key): string
    {
        return ucfirst(str_replace('_', ' ', $key));
    }
}
