<?php
// ─── Timezone ────────────────────────────────────────────────────────────────
date_default_timezone_set('Asia/Kolkata');

// ─── Environment ──────────────────────────────────────────────────────────────
define('APP_NAME', 'Vimala Vision API');
define('APP_VERSION', '1.0.0');
define('APP_ENV', 'production'); // set to 'development' locally for error details

// ─── JWT Secret — read from .env ─────────────────────────────────────────────
// Generate a new secret: php -r "echo bin2hex(random_bytes(32));"
// Add to .env:  JWT_SECRET=<your_64_char_hex>
// IMPORTANT: Rotate this key if the previous value was ever committed to git.
$_jwtEnvPath = dirname(__DIR__, 2) . '/.env';
$_jwtSecret  = '';
if (file_exists($_jwtEnvPath)) {
    foreach (file($_jwtEnvPath, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $_jwtLine) {
        if (str_starts_with(trim($_jwtLine), '#') || !str_contains($_jwtLine, '=')) continue;
        [$_jk, $_jv] = array_map('trim', explode('=', $_jwtLine, 2));
        if ($_jk === 'JWT_SECRET') { $_jwtSecret = trim($_jv, '"\''); break; }
    }
}
define('JWT_SECRET', $_jwtSecret);
unset($_jwtEnvPath, $_jwtSecret, $_jwtLine, $_jk, $_jv);

// ─── JWT Expiry ───────────────────────────────────────────────────────────────
// Mobile App token lifetimes (long-lived for background usage)
define('JWT_ACCESS_EXPIRY',         60 * 60 * 24 * 30);  // 30 days  (app)
define('JWT_REFRESH_EXPIRY',        60 * 60 * 24 * 180); // 180 days (app)

// Website / Admin token lifetimes (short-lived browser sessions)
define('JWT_WEB_ACCESS_EXPIRY',     60 * 60 * 24 * 1);   // 1 day
define('JWT_WEB_REFRESH_EXPIRY',    60 * 60 * 24 * 7);   // 7 days

// ─── Devices per login (checklist 2.5) ───────────────────────────────────────
// How many devices one login may be signed in on at once. A further device is
// shown the others and must sign one out first. See helpers/DeviceSessions.php.
define('MAX_DEVICES_PER_LOGIN', 2);

// ─── Rate limiting ────────────────────────────────────────────────────────────
// The two attempt limits below lock an IP out for 15 minutes / 1 hour, which is
// the point in production and a nuisance while testing: a few mistyped logins
// spend the budget, and every later attempt then fails with 429 no matter how
// correct the password is. So they are lifted when the deployment root .env says
// APP_ENV=local, and left exactly as they were everywhere else. Read from .env
// rather than the APP_ENV constant above, which is hard-coded to 'production'.
$_rlEnvPath = dirname(__DIR__, 2) . '/.env';
$_rlIsLocal = false;
if (file_exists($_rlEnvPath)) {
    foreach (file($_rlEnvPath, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $_rlLine) {
        if (str_starts_with(trim($_rlLine), '#') || !str_contains($_rlLine, '=')) continue;
        [$_rlKey, $_rlValue] = array_map('trim', explode('=', $_rlLine, 2));
        if ($_rlKey === 'APP_ENV') { $_rlIsLocal = strtolower(trim($_rlValue, '"\'')) === 'local'; break; }
    }
}

define('RATE_LIMIT_REQUESTS',       100); // general: 100 req / 60 s
define('RATE_LIMIT_WINDOW',         60);

// 10, not 5. The limit is per IP and counts every attempt, successful or not,
// and an office signs in from one public IP — so 5 locked the sixth person
// out of a normal morning. Applies to production (Hostinger) and the test
// domain (GCP) alike; both read this file and neither sets APP_ENV=local.
define('RATE_LIMIT_LOGIN_MAX',      $_rlIsLocal ? PHP_INT_MAX : 10);  // 10 login attempts
define('RATE_LIMIT_LOGIN_WINDOW',   60 * 15);                         // per 15 minutes


unset($_rlEnvPath, $_rlIsLocal, $_rlLine, $_rlKey, $_rlValue);

// ─── CORS ─────────────────────────────────────────────────────────────────────
// Set CORS_ORIGIN in .env — change it there when the admin dashboard domain changes.
// Flutter (mobile) ignores CORS; this only matters for browsers.
$_corsEnvPath = dirname(__DIR__, 2) . '/.env';
$_corsOrigin  = '';
if (file_exists($_corsEnvPath)) {
    foreach (file($_corsEnvPath, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $_corsLine) {
        if (str_starts_with(trim($_corsLine), '#') || !str_contains($_corsLine, '=')) continue;
        [$_ck, $_cv] = array_map('trim', explode('=', $_corsLine, 2));
        if ($_ck === 'CORS_ORIGIN') { $_corsOrigin = trim($_cv, '"\''); break; }
    }
}
define('CORS_ORIGIN', $_corsOrigin ?: 'https://api.kynetropo.com');
unset($_corsEnvPath, $_corsOrigin, $_corsLine, $_ck, $_cv);

// ─── Trusted proxies ───────────────────────────────────────────────────────────
// Comma-separated list of proxy IPs (in .env) that are allowed to set
// X-Forwarded-For. When empty, XFF is ignored entirely and REMOTE_ADDR is used —
// this prevents clients from spoofing the header to bypass rate limiting.
$_proxyEnvPath   = dirname(__DIR__, 2) . '/.env';
$_trustedProxies = '';
if (file_exists($_proxyEnvPath)) {
    foreach (file($_proxyEnvPath, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $_proxyLine) {
        if (str_starts_with(trim($_proxyLine), '#') || !str_contains($_proxyLine, '=')) continue;
        [$_pk, $_pv] = array_map('trim', explode('=', $_proxyLine, 2));
        if ($_pk === 'TRUSTED_PROXIES') { $_trustedProxies = trim($_pv, '"\''); break; }
    }
}
define('TRUSTED_PROXIES', $_trustedProxies);
unset($_proxyEnvPath, $_trustedProxies, $_proxyLine, $_pk, $_pv);

// ─── Web Push (VAPID) ────────────────────────────────────────────────────────
// The private key is base64url-encoded PEM so the value stays on one .env line.
// Generate a matching trio with: php api/cli/generate_vapid_keys.php
// Store it in the deployment root .env (the same file as JWT_SECRET).
$_vapidEnvPath = dirname(__DIR__, 2) . '/.env';
$_vapid = [
    'VAPID_PUBLIC_KEY'  => '',
    'VAPID_PRIVATE_KEY' => '',
    'VAPID_SUBJECT'     => 'mailto:support@kynetropo.com',
];
if (file_exists($_vapidEnvPath)) {
    foreach (file($_vapidEnvPath, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $_vapidLine) {
        if (str_starts_with(trim($_vapidLine), '#') || !str_contains($_vapidLine, '=')) continue;
        [$_vapidKey, $_vapidValue] = array_map('trim', explode('=', $_vapidLine, 2));
        if (array_key_exists($_vapidKey, $_vapid)) {
            $_vapid[$_vapidKey] = trim($_vapidValue, '"\'');
        }
    }
}
define('VAPID_PUBLIC_KEY', $_vapid['VAPID_PUBLIC_KEY']);
define('VAPID_PRIVATE_KEY', $_vapid['VAPID_PRIVATE_KEY']);
define('VAPID_SUBJECT', $_vapid['VAPID_SUBJECT']);
unset($_vapidEnvPath, $_vapid, $_vapidLine, $_vapidKey, $_vapidValue);

// ─── Security ────────────────────────────────────────────────────────────────
define('BCRYPT_COST', 12);
