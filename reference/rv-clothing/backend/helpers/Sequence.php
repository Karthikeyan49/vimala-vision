<?php
declare(strict_types=1);

/**
 * Running document numbers — orders, bills, POs, GRNs, movement batches.
 *
 * next() MUST be called inside a transaction: the row is locked FOR UPDATE, so
 * two counters booking at the same moment can never draw the same number, and
 * a rolled-back booking gives its number back.
 *
 * Order numbers may also be typed by hand (the client's measurement books are
 * pre-numbered). claimManual() keeps the running counter ahead of any number
 * typed, so the next automatic one never collides.
 *
 * Financial-year numbering (ST-e): a prefix may contain the token {FY}, e.g. `INV/{FY}/`. It is
 * written as the financial year, `INV/26-27/00001`, taken from the `fy_start_month` setting
 * (April by default). `document_sequences.fy` remembers the year the counter belongs to; the first
 * number drawn in a new year restarts at 1. A prefix without {FY} behaves exactly as it always did.
 */
final class Sequence
{
    public const FY_TOKEN = '{FY}';

    public static function next(string $docType): string
    {
        self::assertInTransaction();
        $row = Database::fetch(
            'SELECT prefix, next_value, padding, fy FROM document_sequences WHERE doc_type = ? FOR UPDATE',
            [$docType]
        );
        if (!$row) {
            throw new AppException("Document sequence $docType is not configured", 500, 'server_error');
        }
        $n = (int)$row['next_value'];
        if (self::usesFy((string)$row['prefix'])) {
            $fy = self::fyLabel();
            // A counter never stamped with a year (a prefix switched to {FY} by hand) continues; one
            // stamped with another year starts the new year at 1.
            if ($row['fy'] !== null && $row['fy'] !== $fy) $n = 1;
            $row['fy'] = $fy;
            Database::execute('UPDATE document_sequences SET next_value = ?, fy = ? WHERE doc_type = ?', [$n + 1, $fy, $docType]);
        } else {
            Database::execute('UPDATE document_sequences SET next_value = next_value + 1 WHERE doc_type = ?', [$docType]);
        }
        return self::format($row, $n);
    }

    /** Allocate the next code while skipping past any manually assigned codes already in $table.$column. */
    public static function nextUnique(string $docType, string $table, string $column): string
    {
        self::assertInTransaction();
        if (!preg_match('/^[a-z_]+$/', $table) || !preg_match('/^[a-z_]+$/', $column)) {
            throw new AppException('Invalid sequence target', 500, 'server_error');
        }
        for ($i = 0; $i < 1000; $i++) {
            $code = self::next($docType);
            if (!Database::value("SELECT 1 FROM `$table` WHERE `$column` = ? LIMIT 1", [$code])) {
                return $code;
            }
        }
        throw new AppException("Could not allocate unique $docType code", 500, 'server_error');
    }

    /** What next() would return, without consuming it (for form previews only). */
    public static function peek(string $docType): string
    {
        $row = Database::fetch('SELECT prefix, next_value, padding, fy FROM document_sequences WHERE doc_type = ?', [$docType]);
        return $row ? self::format(self::effective($row), (int)self::effective($row)['next_value']) : '';
    }

    /** A hand-typed number: if it is a plain number at/after the counter, move the counter past it. */
    public static function claimManual(string $docType, string $value): void
    {
        self::assertInTransaction();
        $row = Database::fetch('SELECT prefix, next_value, fy FROM document_sequences WHERE doc_type = ? FOR UPDATE', [$docType]);
        if (!$row) return;
        $row = self::effective($row + ['padding' => 0]);
        $prefix = self::expandPrefix((string)$row['prefix'], $row['fy']);
        $numeric = $prefix !== '' && str_starts_with($value, $prefix) ? substr($value, strlen($prefix)) : $value;
        if (ctype_digit($numeric) && (int)$numeric >= (int)$row['next_value']) {
            Database::execute('UPDATE document_sequences SET next_value = ?, fy = ? WHERE doc_type = ?',
                [(int)$numeric + 1, self::usesFy((string)$row['prefix']) ? $row['fy'] : null, $docType]);
        }
    }

    /** Owner sets the next number (e.g. continue from the paper book's 1666). */
    public static function setNext(string $docType, int $next, ?string $prefix = null): void
    {
        if ($next < 1) throw AppException::validation(['next_value' => 'Must be 1 or more']);
        $current = $prefix ?? (string)Database::value('SELECT prefix FROM document_sequences WHERE doc_type = ?', [$docType]);
        // The counter now belongs to the current financial year (or to none, for a plain prefix).
        $fy = self::usesFy($current) ? self::fyLabel() : null;
        $sql = 'UPDATE document_sequences SET next_value = ?, fy = ?' . ($prefix !== null ? ', prefix = ?' : '') . ' WHERE doc_type = ?';
        $params = $prefix !== null ? [$next, $fy, $prefix, $docType] : [$next, $fy, $docType];
        Database::execute($sql, $params);
    }

    // ── Financial year ────────────────────────────────────────────────────────

    public static function usesFy(string $prefix): bool
    {
        return str_contains($prefix, self::FY_TOKEN);
    }

    /** The first month of the financial year (1–12), April unless the business chose another. */
    public static function fyStartMonth(): int
    {
        $m = (int)Settings::get('fy_start_month', '4');
        return $m >= 1 && $m <= 12 ? $m : 4;
    }

    /**
     * The financial year of a date as it is written on documents: `26-27` for April 2026 – March 2027.
     * A year starting in January is just the calendar year (`26`).
     */
    public static function fyLabel(?DateTimeInterface $on = null, ?int $startMonth = null): string
    {
        $on ??= new DateTimeImmutable('now');
        $start = $startMonth ?? self::fyStartMonth();
        $year = (int)$on->format('Y');
        $month = (int)$on->format('n');
        $first = $month >= $start ? $year : $year - 1;
        if ($start === 1) return sprintf('%02d', $first % 100);
        return sprintf('%02d-%02d', $first % 100, ($first + 1) % 100);
    }

    /** `INV/{FY}/` → `INV/26-27/`. A prefix without the token is returned as it is. */
    public static function expandPrefix(string $prefix, ?string $fy = null): string
    {
        return self::usesFy($prefix) ? str_replace(self::FY_TOKEN, $fy ?? self::fyLabel(), $prefix) : $prefix;
    }

    /** The number a counter would produce, for the numbering editor's live preview. */
    public static function preview(string $prefix, int $next, int $padding, ?string $fy = null): string
    {
        return self::expandPrefix($prefix, $fy) . str_pad((string)$next, $padding, '0', STR_PAD_LEFT);
    }

    /** A sequence row as it stands today: a counter from an earlier year is back at 1. */
    public static function effective(array $row): array
    {
        if (self::usesFy((string)$row['prefix'])) {
            $fy = self::fyLabel();
            if (($row['fy'] ?? null) !== null && $row['fy'] !== $fy) $row['next_value'] = 1;
            $row['fy'] = $fy;
        }
        return $row;
    }

    private static function format(array $row, int $n): string
    {
        return self::expandPrefix((string)$row['prefix'], $row['fy'] ?? null) . str_pad((string)$n, (int)$row['padding'], '0', STR_PAD_LEFT);
    }

    private static function assertInTransaction(): void
    {
        if (!Database::getInstance()->inTransaction()) {
            throw new AppException('Sequence::next() called outside a transaction', 500, 'server_error');
        }
    }
}
