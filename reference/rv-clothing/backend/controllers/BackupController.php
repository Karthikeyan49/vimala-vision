<?php
declare(strict_types=1);

/**
 * ST-06 Backup — a full dump of the database as a gzipped SQL file, produced in PHP (no mysqldump on shared
 * hosting): SHOW CREATE TABLE for each table and the rows as chunked INSERTs. Sign-in tokens, rate-limit counters
 * and idempotency keys are structure only — they are worthless after a restore.
 *
 *   GET /backup/download   data.backup (the owner by default). Streams the file. At most one every 10 minutes.
 *   GET /backup/log        the last backups
 *
 * The dump is read on its own connection inside a consistent snapshot, so it is a single moment in time even
 * while the shop keeps billing. Every download is audited and logged in backup_log.
 */
class BackupController
{
    public const MIN_GAP_MINUTES = 10;
    private const CHUNK_ROWS = 200;
    /** Tables whose rows are not saved. */
    private const STRUCTURE_ONLY = ['refresh_tokens', 'revoked_tokens', 'rate_limits', 'idempotency_keys'];

    // GET /backup/log
    public function log(Request $request): void
    {
        $rows = Database::fetchAll('SELECT b.*, u.name AS user_name FROM backup_log b LEFT JOIN users u ON u.user_id = b.created_by ORDER BY b.id DESC LIMIT 20');
        $uploads = Database::fetch('SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS bytes FROM files WHERE deleted_at IS NULL');
        Response::success([
            'backups' => Cast::rows($rows, [], [], ['id', 'size_bytes', 'table_count', 'row_count']),
            'min_gap_minutes' => self::MIN_GAP_MINUTES,
            'scope' => [
                'format' => 'sql.gz',
                'database_only' => true,
                'includes' => [
                    'All database tables and business records (structure + rows)',
                ],
                'excludes_rows' => self::STRUCTURE_ONLY,
                'not_included' => [
                    'Uploaded attachments and photos stored on disk (backend/storage/uploads/)',
                    'Business branding logo file (backend/storage/uploads/branding/)',
                    'Server encryption configuration (APP_KEY / JWT_SECRET) needed to decrypt saved AI, messaging and connector keys',
                ],
                'uploads_count' => (int)($uploads['n'] ?? 0),
                'uploads_bytes' => (int)($uploads['bytes'] ?? 0),
                'has_logo' => (int)Settings::get('business_logo_file_id', '0') > 0,
                'encrypted_secrets_present' => self::hasEncryptedSecrets(),
                'retention_days_recommended' => 30,
            ],
        ]);
    }

    /** True when the database holds encrypted provider credentials that need the server key to decrypt on restore. */
    private static function hasEncryptedSecrets(): bool
    {
        foreach ([
            "SELECT 1 FROM ai_providers WHERE api_key_enc IS NOT NULL AND api_key_enc <> '' LIMIT 1",
            "SELECT 1 FROM message_settings WHERE setting_value IS NOT NULL AND setting_value <> '' AND (setting_key LIKE '%key%' OR setting_key LIKE '%token%' OR setting_key LIKE '%secret%') LIMIT 1",
            "SELECT 1 FROM website_connectors WHERE api_secret_hash IS NOT NULL AND api_secret_hash <> '' LIMIT 1",
        ] as $sql) {
            try {
                if (Database::value($sql)) return true;
            } catch (Throwable) {
                // Table may not exist in minimal schemas; ignore safely.
            }
        }
        return false;
    }

    // GET /backup/download
    public function download(Request $request): void
    {
        // One backup at a time, and not more than one every ten minutes: a dump reads the whole database.
        $refusal = null;
        $logId = 0;
        $fileName = '';
        if ((int)Database::value("SELECT GET_LOCK('rv_erp_backup', 0)") !== 1) {
            $refusal = 'A backup is being made right now. Wait for it to finish.';
        } else {
            try {
                $last = Database::fetch(
                    "SELECT b.created_at, u.name, TIMESTAMPDIFF(SECOND, b.created_at, NOW()) AS age FROM backup_log b LEFT JOIN users u ON u.user_id = b.created_by
                      WHERE b.status IN ('running','done') AND b.created_at > DATE_SUB(NOW(), INTERVAL " . self::MIN_GAP_MINUTES . " MINUTE) ORDER BY b.id DESC LIMIT 1");
                if ($last) {
                    $wait = max(1, (int)ceil((self::MIN_GAP_MINUTES * 60 - (int)$last['age']) / 60));
                    $refusal = 'A backup was made ' . max(0, (int)floor((int)$last['age'] / 60)) . ' minutes ago' . ($last['name'] ? ' by ' . $last['name'] : '') . '. Try again in ' . $wait . ' minute' . ($wait === 1 ? '' : 's') . '.';
                } else {
                    $fileName = 'rv-erp-backup-' . date('Ymd-His') . '.sql.gz';
                    $logId = Database::insert('backup_log', ['file_name' => $fileName, 'status' => 'running', 'created_by' => (int)$request->user['user_id']]);
                    Audit::log($request, 'backup_downloaded', 'backup_log', $logId, null, ['file' => $fileName]);
                }
            } finally {
                Database::execute("DO RELEASE_LOCK('rv_erp_backup')");
            }
        }
        if ($refusal !== null) Response::error($refusal, 429, null, 'rate_limited');

        $done = false;
        register_shutdown_function(function () use (&$done, $logId) {
            if (!$done) {
                try { Database::execute("UPDATE backup_log SET status = 'failed', finished_at = NOW() WHERE id = ? AND status = 'running'", [$logId]); } catch (Throwable $e) { /* nothing to add */ }
            }
        });
        ignore_user_abort(true);
        set_time_limit(0);
        while (ob_get_level() > 0) ob_end_clean();
        header_remove('Content-Type');
        header('Content-Type: application/gzip');
        header('Content-Disposition: attachment; filename="' . $fileName . '"');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        header('X-Accel-Buffering: no');

        $gz = deflate_init(ZLIB_ENCODING_GZIP, ['level' => 6]);
        $bytes = 0;
        $emit = function (string $text, bool $finish = false) use ($gz, &$bytes): void {
            $out = deflate_add($gz, $text, $finish ? ZLIB_FINISH : ZLIB_NO_FLUSH);
            if ($out !== '' && $out !== false) { $bytes += strlen($out); echo $out; flush(); }
        };

        $tables = 0;
        $rows = 0;
        $pdo = $this->dumpConnection();
        $pdo->exec('START TRANSACTION WITH CONSISTENT SNAPSHOT');
        $emit("-- RV Clothing ERP backup\n-- Database: " . DB_NAME . "\n-- Made: " . date('Y-m-d H:i:s') . " (IST) by user " . (int)$request->user['user_id']
            . "\n-- Scope: database tables and rows only (excludes storage/uploads, branding logo files, and server encryption keys)\n\n"
            . "SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\nSET UNIQUE_CHECKS = 0;\nSET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';\n\n");
        foreach ($pdo->query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'")->fetchAll(PDO::FETCH_NUM) as [$table]) {
            $tables++;
            $create = $pdo->query('SHOW CREATE TABLE ' . $this->ident($table))->fetchAll(PDO::FETCH_NUM)[0];
            $emit("-- Table $table\nDROP TABLE IF EXISTS " . $this->ident($table) . ";\n" . $create[1] . ";\n\n");
            if (in_array($table, self::STRUCTURE_ONLY, true)) continue;
            $rows += $this->dumpRows($pdo, $table, $emit);
        }
        $emit("SET UNIQUE_CHECKS = 1;\nSET FOREIGN_KEY_CHECKS = 1;\n-- End of backup\n", true);
        $pdo->exec('ROLLBACK');
        $done = true;
        Database::execute("UPDATE backup_log SET status = 'done', size_bytes = ?, table_count = ?, row_count = ?, finished_at = NOW() WHERE id = ?", [$bytes, $tables, $rows, $logId]);
        exit;
    }

    /** Rows of one table as INSERT statements of CHUNK_ROWS rows each. Returns the row count. */
    private function dumpRows(PDO $pdo, string $table, callable $emit): int
    {
        // Generated (computed) columns are left out: the database works them out again on restore, and giving them a
        // value is an error ("the value specified for generated column … is not allowed").
        $types = [];
        foreach ($pdo->query('SHOW COLUMNS FROM ' . $this->ident($table))->fetchAll(PDO::FETCH_ASSOC) as $c) {
            if (preg_match('/GENERATED/i', (string)($c['Extra'] ?? ''))) continue;
            $types[$c['Field']] = (bool)preg_match('/blob|binary|bit/i', $c['Type']);
        }
        if (!$types) return 0;
        $cols = implode(', ', array_map(fn($c) => $this->ident($c), array_keys($types)));
        $stmt = $pdo->query('SELECT ' . $cols . ' FROM ' . $this->ident($table));
        $buf = [];
        $n = 0;
        $flush = function () use (&$buf, $table, $cols, $emit): void {
            if ($buf) { $emit('INSERT INTO ' . $this->ident($table) . " ($cols) VALUES\n" . implode(",\n", $buf) . ";\n"); $buf = []; }
        };
        while (($row = $stmt->fetch(PDO::FETCH_NUM)) !== false) {
            $vals = [];
            $i = 0;
            foreach ($types as $isBinary) {
                $v = $row[$i++];
                if ($v === null) $vals[] = 'NULL';
                elseif ($isBinary) $vals[] = $v === '' ? "''" : '0x' . bin2hex((string)$v);
                elseif (is_int($v) || is_float($v)) $vals[] = (string)$v;
                else $vals[] = $pdo->quote((string)$v);
            }
            $buf[] = '(' . implode(', ', $vals) . ')';
            $n++;
            if (count($buf) >= self::CHUNK_ROWS) $flush();
        }
        $flush();
        if ($n > 0) $emit("\n");
        return $n;
    }

    private function ident(string $name): string
    {
        return '`' . str_replace('`', '``', $name) . '`';
    }

    /** A connection of its own that streams rows instead of loading a table into memory. */
    private function dumpConnection(): PDO
    {
        $unbuffered = class_exists(\Pdo\Mysql::class) ? \Pdo\Mysql::ATTR_USE_BUFFERED_QUERY : PDO::MYSQL_ATTR_USE_BUFFERED_QUERY;
        $pdo = new PDO(sprintf('mysql:host=%s;port=%d;dbname=%s;charset=%s', DB_HOST, DB_PORT, DB_NAME, DB_CHARSET), DB_USER, DB_PASS, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_EMULATE_PREPARES => true,
            PDO::ATTR_STRINGIFY_FETCHES => false,
            $unbuffered => false,
        ]);
        $pdo->exec("SET NAMES utf8mb4");
        return $pdo;
    }
}
