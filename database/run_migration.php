<?php
declare(strict_types=1);

/**
 * Apply one numbered .sql file on this host.
 *
 * It includes the API's own config, which parses the same `.env` the live
 * site uses — so the credentials are correct by construction rather than by
 * being copied somewhere a second time.
 *
 *   php database/run_migration.php 209_example_change.sql
 *   php database/run_migration.php 209_example_change.sql --dry-run
 *
 * Statements are split on a semicolon at end of line. That is enough for the
 * plain ALTER and INSERT files this project adds, as long as no quoted SQL string contains one — it
 * is NOT a general SQL parser, so check any new file before trusting it here.
 */

$file = $argv[1] ?? '';
$dry  = in_array('--dry-run', $argv, true);

if ($file === '') {
    fwrite(STDERR, "usage: php run_migration.php <file.sql> [--dry-run]\n");
    exit(1);
}

$path = __DIR__ . '/' . basename($file);
if (!is_file($path)) {
    fwrite(STDERR, "not found: $path\n");
    exit(1);
}

// The API is api/ on the server and backend/ in the repository.
require_once (is_dir(dirname(__DIR__) . '/api') ? dirname(__DIR__) . '/api' : dirname(__DIR__) . '/backend') . '/config/database.php';

$dsn = 'mysql:host=' . DB_HOST . ';port=' . DB_PORT . ';dbname=' . DB_NAME . ';charset=' . DB_CHARSET;
try {
    $pdo = new PDO($dsn, DB_USER, DB_PASS, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    ]);
} catch (PDOException $e) {
    fwrite(STDERR, 'connect failed: ' . $e->getMessage() . "\n");
    exit(1);
}

echo 'db: ' . DB_NAME . ' · file: ' . basename($path) . ($dry ? " · DRY RUN\n" : "\n");

$sql = file_get_contents($path);
// Drop full-line comments so they cannot be mistaken for statements.
$sql = preg_replace('/^\s*--.*$/m', '', $sql);

$statements = array_values(array_filter(
    array_map('trim', preg_split('/;\s*\n/', $sql)),
    static fn(string $s): bool => $s !== ''
));

echo count($statements) . " statement(s)\n";

$ok = 0;
foreach ($statements as $i => $stmt) {
    $label = substr(preg_replace('/\s+/', ' ', $stmt), 0, 70);
    if ($dry) {
        echo sprintf("  [%2d] would run: %s\n", $i + 1, $label);
        continue;
    }
    try {
        $pdo->exec($stmt);
        $ok++;
        echo sprintf("  [%2d] ok   %s\n", $i + 1, $label);
    } catch (PDOException $e) {
        echo sprintf("  [%2d] FAIL %s\n       → %s\n", $i + 1, $label, $e->getMessage());
        fwrite(STDERR, "aborted at statement " . ($i + 1) . "\n");
        exit(1);
    }
}

echo $dry ? "dry run complete — nothing was changed\n" : "applied $ok statement(s)\n";
