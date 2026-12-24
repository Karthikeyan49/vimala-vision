<?php
declare(strict_types=1);

class Request
{
    private array  $body    = [];
    private array  $query   = [];
    private array  $headers = [];
    private string $method  = '';
    private string $path    = '';

    public array  $params = [];   // {param} captures from router
    public ?array $user   = null; // set by AuthMiddleware after token validation
    public ?array $platformAdmin = null; // set by PlatformAuthMiddleware

    private const MAX_BODY_BYTES   = 8 * 1024 * 1024;   // 8 MB — JSON / form bodies
    private const MAX_UPLOAD_BYTES  = 250 * 1024 * 1024; // 250 MB — multipart file uploads
    // (per-file/type limits are still enforced by FileStore::CATEGORY_CONFIG)

    public function __construct()
    {
        $this->method  = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
        $this->path    = $this->parsePath();
        $this->query   = $_GET;
        $this->headers = $this->parseHeaders();
        $this->body    = $this->parseBody();
    }

    private function parsePath(): string
    {
        $uri  = $_SERVER['REQUEST_URI'] ?? '/';
        $path = parse_url($uri, PHP_URL_PATH) ?? '/';
        $path = preg_replace('#^/api#', '', $path) ?? $path;
        return rtrim($path, '/') ?: '/';
    }

    private function parseHeaders(): array
    {
        $headers = [];
        foreach ($_SERVER as $key => $value) {
            if (str_starts_with($key, 'HTTP_')) {
                $headers[substr($key, 5)] = $value;
            }
        }
        // PHP exposes these without the HTTP_ prefix
        foreach (['CONTENT_TYPE', 'CONTENT_LENGTH'] as $k) {
            if (isset($_SERVER[$k])) {
                $headers[$k] = $_SERVER[$k];
            }
        }
        return $headers;
    }

    private function parseBody(): array
    {
        if (!in_array($this->method, ['POST', 'PUT', 'PATCH', 'DELETE'], true)) {
            return [];
        }

        $contentType = $this->header('CONTENT_TYPE') ?? '';

        // Multipart bodies are file uploads — allow a higher ceiling; everything
        // else (JSON/form) keeps the tight 8 MB guard. FileStore still enforces
        // per-file/type limits, so uploads are not unbounded.
        $isMultipart = str_contains($contentType, 'multipart/form-data');
        $bodyLimit   = $isMultipart ? self::MAX_UPLOAD_BYTES : self::MAX_BODY_BYTES;

        $contentLength = (int)($this->headers['CONTENT_LENGTH'] ?? 0);
        if ($contentLength > $bodyLimit) {
            Response::error('Payload too large', 413);
        }

        if (str_contains($contentType, 'application/json')) {
            $raw = file_get_contents('php://input');
            if ($raw === false || $raw === '') {
                return [];
            }
            if (strlen($raw) > self::MAX_BODY_BYTES) {
                Response::error('Payload too large', 413);
            }
            $data = json_decode($raw, true);
            if ($data === null && json_last_error() !== JSON_ERROR_NONE) {
                Response::error('Invalid JSON: ' . json_last_error_msg(), 400);
            }
            return is_array($data) ? $data : [];
        }

        return $_POST ?? [];
    }

    public function method(): string { return $this->method; }
    public function path(): string   { return $this->path;   }

    // Accepts dashes or underscores, case-insensitive
    public function header(string $name): ?string
    {
        $key = strtoupper(str_replace('-', '_', $name));
        return $this->headers[$key] ?? null;
    }

    public function bearerToken(): ?string
    {
        // 1. Check Authorization header (preferred)
        $auth = $this->header('AUTHORIZATION') ?? '';
        if (preg_match('/^Bearer\s+(.+)$/i', $auth, $m)) {
            return trim($m[1]);
        }
        // 2. Fallback: ?token= query param (for <img> tags that can't send headers).
        //    Only honored on GET requests, where <img>/<iframe> previews originate.
        if ($this->method === 'GET') {
            $queryToken = $this->query('token');
            if ($queryToken !== null && is_string($queryToken) && $queryToken !== '') {
                return trim($queryToken);
            }
        }
        return null;
    }

    public function input(string $key, mixed $default = null): mixed
    {
        return $this->body[$key] ?? $default;
    }

    /** Returns the full parsed request body as an array. */
    public function body(): array
    {
        return $this->body;
    }

    public function only(array $keys): array
    {
        return array_intersect_key($this->body, array_flip($keys));
    }

    public function query(string $key, mixed $default = null): mixed
    {
        return $this->query[$key] ?? $default;
    }

    public function param(string $key, mixed $default = null): mixed
    {
        return $this->params[$key] ?? $default;
    }

    public function ip(): string
    {
        return self::resolveClientIp();
    }

    /**
     * Resolves the real client IP under a trusted-proxy model.
     *
     * X-Forwarded-For is only honored when the immediate peer (REMOTE_ADDR) is a
     * configured trusted proxy; otherwise the header is ignored so a client
     * cannot spoof/rotate it to bypass rate limiting. Shared by Request::ip()
     * and RateLimitMiddleware::clientIp().
     */
    public static function resolveClientIp(): string
    {
        $remote = $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';

        // Parse the configured trusted proxies (comma-separated IPs) into a set.
        $trusted = [];
        if (defined('TRUSTED_PROXIES') && TRUSTED_PROXIES !== '') {
            foreach (explode(',', TRUSTED_PROXIES) as $proxy) {
                $proxy = trim($proxy);
                if ($proxy !== '') {
                    $trusted[] = $proxy;
                }
            }
        }

        // If the immediate peer is not a trusted proxy (or none are configured),
        // ignore X-Forwarded-For entirely — this closes the spoofing hole.
        if (empty($trusted) || !in_array($remote, $trusted, true)) {
            return $remote;
        }

        // Peer is trusted: walk X-Forwarded-For right-to-left and return the first
        // valid IP that is not itself a trusted proxy.
        $forwarded = $_SERVER['HTTP_X_FORWARDED_FOR'] ?? '';
        if ($forwarded !== '') {
            foreach (array_reverse(explode(',', $forwarded)) as $entry) {
                $ip = trim($entry);
                if (filter_var($ip, FILTER_VALIDATE_IP) && !in_array($ip, $trusted, true)) {
                    return $ip;
                }
            }
        }

        return $remote;
    }

    public static function sanitize(string $value): string
    {
        return trim(htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'));
    }
}
