<?php
declare(strict_types=1);

/**
 * Tests of the server, from outside: a new empty database, the real API, and real requests as each role.
 *
 *   php backend/tests/run.php            all
 *   php backend/tests/run.php money      only the files with "money" in their name
 *
 * It makes a database of its own (vv_test_...) with the login of .env and drops it at the end, so the login must be
 * allowed to create databases. It never touches the database named in .env. Everything in it is made up.
 * Another server: VV_TEST_DB_PORT, VV_TEST_DB_USER, VV_TEST_DB_PASS.
 */
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
date_default_timezone_set('Asia/Kolkata');
$started = microtime(true);
$dbName = 'vv_test_' . getmypid();
putenv("VV_TEST_DB=$dbName");
define('ROOT', dirname(__DIR__, 2));
define('ROOT_PATH', dirname(__DIR__));
$env = [];
require ROOT . '/backend/config/database.php';
$pdo = new PDO('mysql:host=' . DB_HOST . ';port=' . DB_PORT . ';charset=utf8mb4', DB_USER, DB_PASS, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC, PDO::MYSQL_ATTR_MULTI_STATEMENTS => true]);
$pdo->exec("CREATE DATABASE `$dbName` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
$pdo->exec("USE `$dbName`");
$pdo->exec("SET time_zone = '+05:30'");   // as the app does it: NOW() is Indian time
$server = null;
register_shutdown_function(static function () use (&$server, $pdo, $dbName): void {
    if (is_resource($server)) { proc_terminate($server); proc_close($server); }
    $pdo->exec("DROP DATABASE IF EXISTS `$dbName`");
});
$load = $pdo->query((string)file_get_contents(ROOT . '/database/install.sql'));
while ($load->nextRowset()) { /* to the end, so that a mistake in any statement is seen */ }
$load->closeCursor();
echo 'install.sql loads into an empty database (' . $pdo->query('SELECT VERSION()')->fetchColumn() . ")\n";

// The classes, for rules that are tested without the API.
require ROOT_PATH . '/tests/lib.php';
spl_autoload_register(static function (string $c): void { foreach (['core', 'helpers'] as $d) if (is_file(ROOT_PATH . "/$d/$c.php")) { require_once ROOT_PATH . "/$d/$c.php"; return; } });

$port = 18000 + getmypid() % 900;
$log = sys_get_temp_dir() . "/$dbName.log";
$server = proc_open([PHP_BINARY, '-d', 'upload_max_filesize=20M', '-d', 'post_max_size=25M', '-S', "127.0.0.1:$port", ROOT . '/scripts/dev-api-router.php'], [['file', '/dev/null', 'r'], ['file', $log, 'w'], ['file', $log, 'a']], $pipes);
T::$base = "http://127.0.0.1:$port/api"; T::$pdo = $pdo;
for ($i = 0; $i < 50 && @file_get_contents(T::$base . '/health', false, stream_context_create(['http' => ['ignore_errors' => true]])) === false; $i++) usleep(100000);

T::people();
foreach (glob(ROOT_PATH . '/tests/*.test.php') as $file) {
    if (isset($argv[1]) && !str_contains(basename($file), $argv[1])) continue;
    echo "\n" . basename($file, '.test.php') . "\n";
    try { (static function (string $path): void { require $path; })($file); } catch (Throwable $e) { T::$bad[] = basename($file) . ' stopped: ' . $e->getMessage() . ' at ' . basename($e->getFile()) . ':' . $e->getLine(); echo '  STOPPED ' . $e->getMessage() . "\n"; }
}
$errors = array_filter(explode("\n", (string)@file_get_contents($log)), static fn(string $l): bool => str_contains($l, 'Unhandled') || str_contains($l, 'PHP Warning') || str_contains($l, 'PHP Fatal'));
foreach (array_unique($errors) as $l) echo "SERVER ERROR $l\n";
@unlink($log);
printf("\n%d checks, %d failed, %d server errors, %.1f s\n", T::$count, count(T::$bad), count($errors), microtime(true) - $started);
foreach (T::$bad as $b) echo "  FAILED $b\n";
exit(T::$bad || $errors ? 1 : 0);
