<?php
declare(strict_types=1);

/**
 * PDO access for a single-shop deployment
 * (Raymond is a single-shop deployment).
 *
 * Kept exactly: real prepared statements (EMULATE_PREPARES off), the
 * identifier guard on the insert/update helpers, IST session time zone.
 * Added: transaction(), which every multi-row business operation uses.
 */
class Database
{
    private static ?PDO $pdo = null;

    private function __construct() {}
    private function __clone() {}

    public static function getInstance(): PDO
    {
        if (self::$pdo === null) {
            $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=%s', DB_HOST, DB_PORT, DB_NAME, DB_CHARSET);
            // Shared hosting throttles how fast NEW database connections may be opened (Hostinger
            // allows a burst of about 20, then refuses with 2002 "Operation not permitted"). The
            // web server keeps its PHP workers alive, so each worker keeps one connection open and
            // reuses it: PDO pings a reused connection and replaces a dead one, and rolls back any
            // transaction left open at the end of a request. DB_PERSISTENT=0 turns this off.
            $persistent = env_value('DB_PERSISTENT', '1') !== '0';
            // PHP 8.4 moved the MySQL options to Pdo\Mysql and 8.5 deprecates the old PDO::MYSQL_*
            // names (live runs 8.5, local 8.3): use whichever this PHP has.
            $initCommand = class_exists(\Pdo\Mysql::class) ? \Pdo\Mysql::ATTR_INIT_COMMAND : PDO::MYSQL_ATTR_INIT_COMMAND;
            // A busy moment (every connection taken, the server restarting) passes in well under a
            // second: wait and try again twice before telling the browser to retry.
            for ($attempt = 1; ; $attempt++) {
                try {
                    self::$pdo = new PDO($dsn, DB_USER, DB_PASS, [
                        PDO::ATTR_PERSISTENT         => $persistent,
                        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                        PDO::ATTR_EMULATE_PREPARES   => false,
                        PDO::ATTR_STRINGIFY_FETCHES  => false,
                        PDO::ATTR_TIMEOUT            => 5,
                        // One SQL mode everywhere: the live MariaDB's own default, so tests on a
                        // stricter local MySQL behave as live does (after-dev check 5.6).
                        $initCommand                 => "SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci, time_zone = '+05:30', "
                            . "sql_mode = 'STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'",
                    ]);
                    break;
                } catch (PDOException $e) {
                    if ($attempt < 3 && self::isBusy($e)) {
                        usleep(random_int(150, 350) * 1000 * $attempt);
                        continue;
                    }
                    error_log('[DB] Connection failed: ' . $e->getMessage());
                    self::busy();
                }
            }
        }
        return self::$pdo;
    }

    public static function query(string $sql, array $params = []): PDOStatement
    {
        $stmt = self::getInstance()->prepare($sql);
        $stmt->execute(array_values($params) === $params ? $params : $params);
        return $stmt;
    }

    public static function fetch(string $sql, array $params = []): ?array
    {
        $row = self::query($sql, $params)->fetch();
        return $row ?: null;
    }

    public static function fetchAll(string $sql, array $params = []): array
    {
        return self::query($sql, $params)->fetchAll();
    }

    /** First column of every row. */
    public static function fetchColumn(string $sql, array $params = []): array
    {
        return self::query($sql, $params)->fetchAll(PDO::FETCH_COLUMN);
    }

    public static function value(string $sql, array $params = []): mixed
    {
        $v = self::query($sql, $params)->fetchColumn();
        return $v === false ? null : $v;
    }

    /** insert('table', ['col' => value]) — column names must be code-controlled. */
    public static function insert(string $table, array $data): int
    {
        $cols = array_keys($data);
        self::assertIdentifiers($table, $cols);
        $place   = implode(', ', array_fill(0, count($cols), '?'));
        $colList = '`' . implode('`, `', $cols) . '`';
        self::query("INSERT INTO `$table` ($colList) VALUES ($place)", array_values($data));
        return (int)self::getInstance()->lastInsertId();
    }

    /** update('table', ['col' => v], ['id' => 1]) → affected rows. */
    public static function update(string $table, array $data, array $where): int
    {
        if (empty($data) || empty($where)) return 0;
        self::assertIdentifiers($table, array_merge(array_keys($data), array_keys($where)));
        $set  = implode(', ', array_map(fn($c) => "`$c` = ?", array_keys($data)));
        $cond = implode(' AND ', array_map(fn($c) => "`$c` = ?", array_keys($where)));
        return self::query("UPDATE `$table` SET $set WHERE $cond", array_merge(array_values($data), array_values($where)))->rowCount();
    }

    public static function execute(string $sql, array $params = []): int
    {
        return self::query($sql, $params)->rowCount();
    }

    /** For RateLimitMiddleware: SELECT COUNT(*) AS cnt … */
    public static function count(string $sql, array $params = []): int
    {
        $row = self::fetch($sql, $params);
        return (int)($row['cnt'] ?? 0);
    }

    public static function lastInsertId(): int
    {
        return (int)self::getInstance()->lastInsertId();
    }

    /** "?, ?, ?" for an IN (...) list. Never empty — callers must guard. */
    public static function placeholders(array $values): string
    {
        if (!$values) {
            throw new AppException('Empty IN list', 500, 'server_error');
        }
        return implode(', ', array_fill(0, count($values), '?'));
    }

    /** @var array<string,callable> work to do once, at the end of the running transaction, by key */
    private static array $beforeCommit = [];

    /** Run $fn once just before the running transaction commits (it is part of it). The same key replaces the earlier one. */
    public static function beforeCommit(string $key, callable $fn): void
    {
        self::$beforeCommit[$key] = $fn;
    }

    /**
     * Run $fn atomically. Commits on return, rolls back on ANY throwable and
     * rethrows it. A nested call joins the outer transaction, so a service can
     * be called on its own or from inside a bigger operation.
     */
    public static function transaction(callable $fn): mixed
    {
        $pdo = self::getInstance();
        if ($pdo->inTransaction()) {
            return $fn();
        }
        // Two saves touching the same rows at once can deadlock; MySQL then rolls one back. The
        // whole unit is undone, so run it again (up to three times) instead of failing the user.
        // Safe because $fn only does database work — files are stored before the transaction.
        for ($attempt = 1; ; $attempt++) {
            self::$beforeCommit = [];
            $pdo->beginTransaction();
            try {
                $result = $fn();
                while (self::$beforeCommit) (array_shift(self::$beforeCommit))();
                $pdo->commit();
                return $result;
            } catch (Throwable $e) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                if ($attempt < 3 && self::isContention($e)) {
                    usleep(random_int(40, 120) * 1000 * $attempt);
                    continue;
                }
                throw $e;
            }
        }
    }

    /**
     * A deadlock, a lock-wait timeout, or 1020 "Record has changed since last read": live MariaDB
     * 11.8 (snapshot isolation, on by default) refuses to change a row another save changed after
     * this transaction first read. The work was undone and may simply be run again; the next run
     * reads the other save's result (found by the after-dev check 5.6 on the VPS, ADR-86).
     */
    public static function isContention(Throwable $e): bool
    {
        return $e instanceof PDOException && in_array((int)($e->errorInfo[1] ?? 0), [1213, 1205, 1020], true);
    }

    /** The database is momentarily unavailable: too many connections, restarting, or the link dropped. */
    public static function isBusy(Throwable $e): bool
    {
        if (!$e instanceof PDOException) return false;
        $code = (int)($e->errorInfo[1] ?? 0) ?: (int)$e->getCode();
        return in_array($code, [1040, 1203, 1226, 2002, 2006, 2013], true);
    }

    /** Answer "busy, try again" (503 + Retry-After) — the browser retries a read on its own. */
    public static function busy(): never
    {
        header('Retry-After: 2');
        Response::error('The server is busy right now. Please try again in a moment.', 503, null, 'busy');
    }

    /**
     * Table and column names cannot be bound, so the helpers above quote them in
     * backticks. A backtick or NUL is the only way out of that quoting and is
     * refused outright.
     */
    private static function assertIdentifiers(string $table, array $columns): void
    {
        foreach ([$table, ...$columns] as $name) {
            $name = (string)$name;
            if ($name === '' || str_contains($name, '`') || str_contains($name, "\0")) {
                error_log('[DB] Refused unsafe SQL identifier: ' . str_replace("\0", '\0', $name));
                Response::error('Invalid query', 500);
            }
        }
    }
}
