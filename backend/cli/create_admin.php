<?php
declare(strict_types=1);

/**
 * Create the first admin login. There is no default login.
 *
 *   php backend/cli/create_admin.php "Name" email@example.com 9876543210
 *
 * The password is read from the VV_ADMIN_PASSWORD environment variable, or asked for, so it is never
 * written in a command history. It needs at least 10 characters.
 */
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }

[, $name, $email, $phone] = array_pad($argv, 4, '');
if ($name === '' || !filter_var($email, FILTER_VALIDATE_EMAIL) || !preg_match('/^\d{10}$/', $phone)) {
    fwrite(STDERR, "usage: php create_admin.php \"Name\" email phone(10 digits)\n");
    exit(1);
}
$password = (string) getenv('VV_ADMIN_PASSWORD');
if ($password === '') {
    fwrite(STDOUT, 'Password (at least 10 characters): ');
    $password = rtrim((string) fgets(STDIN), "\r\n");
}
if (strlen($password) < 10) {
    fwrite(STDERR, "The password needs at least 10 characters.\n");
    exit(1);
}

require __DIR__ . '/../config/database.php';
$pdo = new PDO('mysql:host=' . DB_HOST . ';port=' . DB_PORT . ';dbname=' . DB_NAME . ';charset=' . DB_CHARSET, DB_USER, DB_PASS,
    [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$found = $pdo->prepare('SELECT user_id FROM users WHERE email = ? OR phone = ? LIMIT 1');
$found->execute([$email, $phone]);
if ($found->fetch()) {
    fwrite(STDERR, "A login with this email or phone already exists.\n");
    exit(1);
}
$pdo->prepare("INSERT INTO users (name, email, phone, password_hash, user_type, tenant_id) VALUES (?, ?, ?, ?, 'admin', 1)")
    ->execute([$name, $email, $phone, password_hash($password, PASSWORD_BCRYPT, ['cost' => 12])]);
echo "Admin created.\n";
