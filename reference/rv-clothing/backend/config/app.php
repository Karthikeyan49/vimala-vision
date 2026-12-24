<?php
declare(strict_types=1);

// Application constants, all secrets
// read from the deployment-root .env (one level above api/), never from source.

date_default_timezone_set('Asia/Kolkata');

/**
 * Read one value from the environment, then from the project-root .env.
 * Parsed once per request. Quoted values keep '#' and '$' intact.
 */
function env_value(string $key, ?string $default = null): ?string
{
    static $env = null;
    if ($env === null) {
        $env  = [];
        $path = dirname(__DIR__, 2) . '/.env';
        if (is_file($path)) {
            foreach (file($path, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $line) {
                $line = trim($line);
                if ($line === '' || $line[0] === '#' || !str_contains($line, '=')) continue;
                [$k, $v] = array_map('trim', explode('=', $line, 2));
                if (strlen($v) >= 2 && ($v[0] === '"' || $v[0] === "'") && $v[-1] === $v[0]) {
                    $v = substr($v, 1, -1);
                } else {
                    $v = trim(explode(' #', $v)[0]);
                }
                $env[$k] = $v;
            }
        }
    }
    $fromProcess = getenv($key);
    if ($fromProcess !== false && $fromProcess !== '') {
        return $fromProcess;
    }
    return $env[$key] ?? $default;
}

define('APP_NAME', 'RV Clothing ERP API');

// AI assistant: backend/ai/*.json knowledge base, plus an optional Groq LLM. Without a key the
// assistant answers from the knowledge base and live figures (rule-based). Always read-only.
define('GROQ_API_KEY', (string)env_value('GROQ_API_KEY', ''));
define('AI_MODEL',     (string)env_value('AI_MODEL', 'llama-3.3-70b-versatile'));
define('APP_ENV', strtolower((string)env_value('APP_ENV', 'production')) === 'local' ? 'local' : 'production');

// ── Auth ─────────────────────────────────────────────────────────────────────
define('JWT_SECRET', (string)env_value('JWT_SECRET', ''));
// A counter shift, not a month: shop and stall machines are shared. The browser renews
// silently with the refresh token (rotated on every use, revoked on logout).
define('JWT_ACCESS_EXPIRY',  60 * 60 * 12);
define('JWT_REFRESH_EXPIRY', 60 * 60 * 24 * 7);
define('BCRYPT_COST', 12);

// ── Rate limiting (RateLimitMiddleware) ─────────────
// Login attempts are lifted only when APP_ENV=local.
define('RATE_LIMIT_REQUESTS',        120);
define('RATE_LIMIT_WINDOW',          60);
define('RATE_LIMIT_LOGIN_MAX',       APP_ENV === 'local' ? PHP_INT_MAX : 10);
define('RATE_LIMIT_LOGIN_WINDOW',    60 * 15);

// ── HTTP ─────────────────────────────────────────────────────────────────────
define('CORS_ORIGIN',     (string)env_value('CORS_ORIGIN', ''));
define('TRUSTED_PROXIES', (string)env_value('TRUSTED_PROXIES', ''));

// ── Storage ──────────────────────────────────────────────────────────────────
// Outside the web-served tree (api/.htaccess also denies storage/). Files are
// only ever streamed by FilesController after a permission check.
define('STORAGE_PATH', ROOT_PATH . '/storage/uploads');
